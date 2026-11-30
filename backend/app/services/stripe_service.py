"""CareCliQ's own platform subscription billing via Stripe.

Distinct from backend/app/api/billing.py, which is NDIS participant funding
(revenue reports, billing periods, NDIS price catalog) and never touches
Stripe — this module is CareCliQ charging the provider organizations that
use the platform.

Trial-start timing (deliberate decision, not an oversight): the 30-day
trial (SIGNUP_TRIAL_DAYS, set via subscription_data.trial_period_days in
create_signup_checkout_session) starts the moment Checkout completes and
the card is authorised — not when the founding MD actually opens their
invite email and sets a password. A slow invite-open genuinely costs trial
days. Deliberately left as-is: changing it would mean granting the trial
via a separate Subscription update at invite-acceptance time instead of at
Checkout, a real change to how the subscription itself is created. The
webhook reconciliation pass and the resend-invite path (both below) bound
how long anyone could plausibly go without noticing the invite arrived;
revisit this only if it becomes a real support complaint.
"""

from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

import stripe

from ..core.config import settings
from .supabase_client import get_supabase_admin

logger = logging.getLogger(__name__)

stripe.api_key = settings.stripe_secret_key

# Plans with a Stripe price ("<tier>_monthly"). Enterprise is arranged with
# us and set by a super admin, so it has no self-serve price.
PLAN_TIERS = ("micro", "small", "medium", "large")
SIGNUP_TRIAL_DAYS = 30

_LOOKUP_KEY_BY_TIER = {tier: f"{tier}_monthly" for tier in PLAN_TIERS}
_TIER_BY_LOOKUP_KEY = {v: k for k, v in _LOOKUP_KEY_BY_TIER.items()}


def _price_id_for_tier(plan_tier: str) -> str:
    if plan_tier not in PLAN_TIERS:
        raise ValueError(f"Unknown plan tier: {plan_tier}")
    lookup_key = _LOOKUP_KEY_BY_TIER[plan_tier]
    prices = stripe.Price.list(lookup_keys=[lookup_key], active=True, limit=1)
    if not prices.data:
        raise ValueError(f"No active Stripe price for tier '{plan_tier}' (lookup_key={lookup_key})")
    return prices.data[0].id


_PLAN_PRICE_CACHE: dict[str, Any] = {"at": None, "plans": None}
_PLAN_PRICE_TTL = timedelta(minutes=5)


def get_plan_prices(plan_tiers: tuple[str, ...]) -> list[dict[str, Any]]:
    """What checkout will charge for each tier, read from the same Stripe
    prices (by lookup key) that create_signup_checkout_session uses, so the
    plans page can never show a different figure from Stripe's checkout.
    Cached for a few minutes because the page is public."""
    now = datetime.now(timezone.utc)
    cached_at = _PLAN_PRICE_CACHE["at"]
    if cached_at and now - cached_at < _PLAN_PRICE_TTL and _PLAN_PRICE_CACHE["plans"] is not None:
        return [p for p in _PLAN_PRICE_CACHE["plans"] if p["tier"] in plan_tiers]

    lookup_keys = [_LOOKUP_KEY_BY_TIER[t] for t in plan_tiers if t in _LOOKUP_KEY_BY_TIER]
    prices = stripe.Price.list(lookup_keys=lookup_keys, active=True, limit=len(lookup_keys) or 1)
    by_key = {p.lookup_key: p for p in prices.data}
    plans: list[dict[str, Any]] = []
    for tier in plan_tiers:
        price = by_key.get(_LOOKUP_KEY_BY_TIER.get(tier, ""))
        if price is None or price.unit_amount is None:
            continue
        recurring = price.recurring
        plans.append({
            "tier": tier,
            "amount": price.unit_amount / 100,
            "currency": (price.currency or "aud").upper(),
            # "exclusive" means GST is added on top at checkout; "inclusive"
            # means the amount already contains it.
            "tax_behavior": price.tax_behavior or "unspecified",
            "interval": recurring.interval if recurring else None,
        })
    _PLAN_PRICE_CACHE["at"] = now
    _PLAN_PRICE_CACHE["plans"] = plans
    return plans


def _tier_for_price(price_id: str) -> Optional[str]:
    # stripe-python 15.x resource objects (Price, Subscription, Session, ...)
    # are no longer dict subclasses - .get() raises on them. .to_dict()
    # converts (recursively) to plain dicts/lists so the rest of this module
    # can keep using ordinary dict access throughout.
    price = stripe.Price.retrieve(price_id).to_dict()
    lookup_key = price.get("lookup_key")
    return _TIER_BY_LOOKUP_KEY.get(lookup_key) if lookup_key else None


# ---------------------------------------------------------------------------
# New-customer signup (no organization exists yet)
# ---------------------------------------------------------------------------

def create_signup_checkout_session(
    *, plan_tier: str, org_abbrev: str, success_url: str, cancel_url: str
) -> str:
    """Public /signup flow. Collects company name via a Checkout custom field
    and email via Checkout's own built-in field — no org or user account is
    created here. handle_webhook_event() does that once checkout.session.completed
    confirms payment, so no half-signed-up org/user rows pile up from
    abandoned checkouts.

    org_abbrev is validated and checked for availability by the caller
    (platform_billing.create_signup_checkout) before this is ever called —
    it rides through as Checkout metadata (not a custom_field) since it was
    already collected and live-checked on our own /get-started page, not
    Stripe's hosted one."""
    price_id = _price_id_for_tier(plan_tier)
    # {CHECKOUT_SESSION_ID} is Stripe's own template variable, substituted
    # into the redirect URL - lets the success screen look up which email
    # Checkout collected (get_signup_session_email) without asking the
    # person to retype it, e.g. for the resend-invite action.
    if "{CHECKOUT_SESSION_ID}" not in success_url:
        separator = "&" if "?" in success_url else "?"
        success_url = f"{success_url}{separator}session_id={{CHECKOUT_SESSION_ID}}"
    session = stripe.checkout.Session.create(
        mode="subscription",
        line_items=[{"price": price_id, "quantity": 1}],
        subscription_data={
            "trial_period_days": SIGNUP_TRIAL_DAYS,
            "metadata": {"plan_tier": plan_tier, "signup": "true", "org_abbrev": org_abbrev},
        },
        custom_fields=[{
            "key": "organization_name",
            "label": {"type": "custom", "custom": "Organisation name"},
            "type": "text",
        }],
        # A tax registration alone doesn't calculate anything - Checkout only
        # applies GST/VAT when a session explicitly opts in. Requires a
        # billing address to determine jurisdiction, so Checkout collects one.
        automatic_tax={"enabled": True},
        billing_address_collection="required",
        metadata={"plan_tier": plan_tier, "signup": "true", "org_abbrev": org_abbrev},
        success_url=success_url,
        cancel_url=cancel_url,
    )
    if not session.url:
        raise RuntimeError("Stripe did not return a Checkout URL")
    return session.url


def get_signup_session_email(session_id: str) -> Optional[str]:
    """The email a signup Checkout session collected - just enough for the
    resend-invite action to know who to email, without exposing anything
    else about the session. Public-facing (the /get-started success screen
    calls this with no auth), so this deliberately returns nothing beyond
    the email string."""
    try:
        session = stripe.checkout.Session.retrieve(session_id).to_dict()
    except Exception:
        return None
    if (session.get("metadata") or {}).get("signup") != "true":
        return None
    email = ((session.get("customer_details") or {}).get("email") or "").strip().lower()
    return email or None


# ---------------------------------------------------------------------------
# Existing-org subscription management (billing settings page)
# ---------------------------------------------------------------------------

def get_or_create_customer(organization_id: str) -> str:
    supabase = get_supabase_admin()
    resp = (
        supabase.table("organizations")
        .select("organization_id, organization_name, email, stripe_customer_id")
        .eq("organization_id", organization_id)
        .limit(1)
        .execute()
    )
    rows = resp.data or []
    if not rows:
        raise ValueError("Organization not found")
    org = rows[0]
    if org.get("stripe_customer_id"):
        return org["stripe_customer_id"]

    customer = stripe.Customer.create(
        name=org.get("organization_name") or "CareCliQ organisation",
        email=org.get("email") or None,
        metadata={"organization_id": organization_id},
    )
    supabase.table("organizations").update(
        {"stripe_customer_id": customer.id}
    ).eq("organization_id", organization_id).execute()
    return customer.id


def create_checkout_session(
    *, organization_id: str, plan_tier: str, success_url: str, cancel_url: str
) -> str:
    """Existing org starting/changing a paid tier from the billing settings page."""
    customer_id = get_or_create_customer(organization_id)
    price_id = _price_id_for_tier(plan_tier)
    session = stripe.checkout.Session.create(
        mode="subscription",
        customer=customer_id,
        line_items=[{"price": price_id, "quantity": 1}],
        client_reference_id=organization_id,
        automatic_tax={"enabled": True},
        customer_update={"address": "auto"},
        metadata={"organization_id": organization_id, "plan_tier": plan_tier},
        success_url=success_url,
        cancel_url=cancel_url,
    )
    if not session.url:
        raise RuntimeError("Stripe did not return a Checkout URL")
    return session.url


_LIVE_SUBSCRIPTION_STATUSES = ("trialing", "active", "past_due", "unpaid", "incomplete")


def _live_subscription(customer_id: str) -> Optional[dict[str, Any]]:
    """The organisation's current (not cancelled) subscription, if any."""
    subs = stripe.Subscription.list(customer=customer_id, status="all", limit=10)
    for sub in subs.data:
        sub_dict = sub.to_dict()
        if sub_dict.get("status") in _LIVE_SUBSCRIPTION_STATUSES:
            return sub_dict
    return None


def change_plan(*, organization_id: str, plan_tier: str) -> bool:
    """Moves an organisation that already pays onto another plan by swapping
    the price on its existing subscription, so it's never charged for two
    subscriptions. Stripe prorates the difference on the next invoice, and a
    trial keeps running. Returns False when there's no live subscription to
    change (the caller then starts a new Checkout)."""
    supabase = get_supabase_admin()
    rows = (
        supabase.table("organizations")
        .select("stripe_customer_id")
        .eq("organization_id", organization_id)
        .limit(1)
        .execute()
    ).data or []
    customer_id = rows[0].get("stripe_customer_id") if rows else None
    if not customer_id:
        return False
    subscription = _live_subscription(customer_id)
    if not subscription:
        return False
    items = ((subscription.get("items") or {}).get("data") or [])
    if not items:
        return False
    price_id = _price_id_for_tier(plan_tier)
    if (items[0].get("price") or {}).get("id") == price_id:
        return True
    updated = stripe.Subscription.modify(
        subscription["id"],
        items=[{"id": items[0]["id"], "price": price_id}],
        proration_behavior="create_prorations",
        metadata={**(subscription.get("metadata") or {}), "plan_tier": plan_tier},
    ).to_dict()
    # The customer.subscription.updated webhook syncs this too; writing it
    # now means the billing page shows the new plan straight away.
    supabase.table("organizations").update({
        "plan_tier": plan_tier,
        "stripe_subscription_id": updated.get("id"),
        "subscription_status": updated.get("status"),
    }).eq("organization_id", organization_id).execute()
    return True


def create_quill_topup_checkout(
    *, organization_id: str, user_id: str, credits: int, price_cents: int,
    success_url: str, cancel_url: str,
) -> str:
    """A one-off payment for a pack of Quill credits (services/quill_credits.py).
    Charged to the organisation's Stripe customer; the credits go to the
    person who bought them when the webhook sees the payment."""
    customer_id = get_or_create_customer(organization_id)
    session = stripe.checkout.Session.create(
        mode="payment",
        customer=customer_id,
        line_items=[{
            "quantity": 1,
            "price_data": {
                "currency": "aud",
                "unit_amount": price_cents,
                "tax_behavior": "exclusive",
                "product_data": {
                    "name": f"Quill credits ({credits})",
                    "description": "Extra Quill answers for this month and the next 12. Used after your monthly allowance.",
                },
            },
        }],
        client_reference_id=organization_id,
        automatic_tax={"enabled": True},
        customer_update={"address": "auto"},
        metadata={
            "kind": "quill_topup",
            "organization_id": organization_id,
            "user_id": user_id,
            "credits": str(credits),
        },
        payment_intent_data={"metadata": {"kind": "quill_topup", "organization_id": organization_id, "user_id": user_id}},
        success_url=success_url,
        cancel_url=cancel_url,
    )
    if not session.url:
        raise RuntimeError("Stripe did not return a Checkout URL")
    return session.url


def create_portal_session(*, organization_id: str, return_url: str) -> str:
    customer_id = get_or_create_customer(organization_id)
    session = stripe.billing_portal.Session.create(customer=customer_id, return_url=return_url)
    return session.url


def extend_trial(subscription_id: str, trial_end: datetime) -> None:
    """Moves a trialling subscription's trial end (super admin console).
    No proration: nothing is charged or credited, the first invoice just
    moves. The customer.subscription.updated webhook then syncs the date."""
    stripe.Subscription.modify(
        subscription_id,
        trial_end=int(trial_end.timestamp()),
        proration_behavior="none",
    )


# ---------------------------------------------------------------------------
# Webhook
# ---------------------------------------------------------------------------

def handle_webhook_event(payload: bytes, sig_header: str) -> None:
    event = stripe.Webhook.construct_event(payload, sig_header, settings.stripe_webhook_secret)
    event_type = event["type"]
    event_id = event["id"]

    # Idempotency: Stripe retries a delivery it didn't get a 2xx for, so the
    # same event can arrive more than once. Recording the event id first and
    # bailing on a duplicate-key conflict means every handler below stays
    # simple (no per-handler dedup logic needed) - migration 162.
    recorded = False
    try:
        get_supabase_admin().table("stripe_webhook_events").insert({
            "stripe_event_id": event_id, "event_type": event_type,
        }).execute()
        recorded = True
    except Exception as exc:
        if "duplicate key" in str(exc).lower() or "23505" in str(exc):
            logger.info("Stripe webhook %s (%s) already processed - skipping", event_id, event_type)
            return
        # Table missing (migration not yet applied) or some other transient
        # error - don't silently drop a real webhook over a bookkeeping
        # failure, just process it without the idempotency guarantee.
        logger.warning("Could not record webhook event %s for idempotency: %s", event_id, exc)

    # .to_dict() up front, once - stripe-python 15.x's Session/Subscription/
    # Invoice resource objects don't support .get() (they're no longer dict
    # subclasses), but every handler below relies on plain dict access.
    data = event["data"]["object"].to_dict()
    logger.info("Stripe webhook received: %s", event_type)

    try:
        _dispatch_event(event_type, data)
    except Exception:
        # The event id was recorded above, before processing. Left in place,
        # Stripe's retry of this failed delivery would be skipped as a
        # duplicate - for a signup that means a customer who paid but never
        # gets an organisation or invite. Forget it so the retry reprocesses.
        if recorded:
            try:
                get_supabase_admin().table("stripe_webhook_events").delete().eq(
                    "stripe_event_id", event_id
                ).execute()
            except Exception as cleanup_exc:
                logger.error("Could not clear failed webhook event %s for retry: %s", event_id, cleanup_exc)
        raise


def _dispatch_event(event_type: str, data: dict[str, Any]) -> None:
    if event_type == "checkout.session.completed":
        _handle_checkout_completed(data)
    elif event_type == "checkout.session.async_payment_succeeded":
        # Delayed payment methods (e.g. BECS debit) complete as unpaid
        # first; only credit packs act on the later "paid" event.
        if (data.get("metadata") or {}).get("kind") == "quill_topup":
            _handle_checkout_completed(data)
    elif event_type == "customer.subscription.updated":
        _sync_subscription(data)
    elif event_type == "customer.subscription.deleted":
        _sync_subscription(data, canceled=True)
    elif event_type == "invoice.payment_failed":
        _set_status_by_customer(data.get("customer"), "past_due")
    elif event_type == "invoice.paid":
        _sync_from_customer(data.get("customer"))


def _handle_checkout_completed(session: dict[str, Any]) -> None:
    if (session.get("metadata") or {}).get("kind") == "quill_topup":
        from .quill_credits import apply_topup

        apply_topup(session)
        return
    is_signup = (session.get("metadata") or {}).get("signup") == "true"
    if is_signup:
        _create_org_from_signup(session)
        return

    organization_id = (session.get("metadata") or {}).get("organization_id") or session.get("client_reference_id")
    if not organization_id:
        logger.warning("checkout.session.completed with no organization_id/signup marker — ignoring")
        return
    _sync_from_customer(session.get("customer"), organization_id=organization_id)


def _create_org_from_signup(session: dict[str, Any]) -> None:
    plan_tier = (session.get("metadata") or {}).get("plan_tier")
    customer_id = session.get("customer")
    subscription_id = session.get("subscription")
    if not (plan_tier and customer_id and subscription_id):
        logger.error("Signup checkout.session.completed missing plan_tier/customer/subscription: %s", session.get("id"))
        return

    customer_details = session.get("customer_details") or {}
    email = (customer_details.get("email") or "").strip().lower()
    if not email:
        logger.error("Signup checkout.session.completed has no customer email: %s", session.get("id"))
        return

    organization_name = "New CareCliQ organisation"
    for field in session.get("custom_fields") or []:
        if field.get("key") == "organization_name":
            text = (field.get("text") or {}).get("value")
            if text:
                organization_name = text
            break

    # Validated + availability-checked before Checkout was ever created
    # (platform_billing.create_signup_checkout) — a missing value here means
    # an old/malformed session, not something to silently paper over, since
    # every staff invite for this org depends on it existing.
    org_abbrev = (session.get("metadata") or {}).get("org_abbrev")
    if not org_abbrev:
        logger.error("Signup checkout.session.completed missing org_abbrev metadata: %s", session.get("id"))
        return

    subscription = stripe.Subscription.retrieve(subscription_id).to_dict()
    trial_ends_at = (
        datetime.fromtimestamp(subscription["trial_end"], tz=timezone.utc).isoformat()
        if subscription.get("trial_end")
        else None
    )

    supabase = get_supabase_admin()

    # A retried/duplicated webhook delivery for the same checkout must not
    # create a second organization — Stripe customer ids are unique per org.
    existing = (
        supabase.table("organizations")
        .select("organization_id")
        .eq("stripe_customer_id", customer_id)
        .limit(1)
        .execute()
    )
    if existing.data:
        # The org was created but an earlier attempt may have failed before
        # the founding invite was stored - finish that step, or the customer
        # has paid with no way in (and reconcile/resend can't help, since
        # both need either no org or an existing invite).
        org_id = existing.data[0]["organization_id"]
        if _has_founding_invite(org_id):
            logger.info("Signup webhook replay for existing org (customer=%s) — skipping org creation", customer_id)
        else:
            logger.warning("Org %s exists with no founding invite — sending it now", org_id)
            _send_founding_md_invite(org_id=org_id, email=email, organization_name=organization_name)
        return

    try:
        org_resp = supabase.table("organizations").insert({
            # "name" is a separate legacy NOT NULL column alongside
            # organization_name (see admin.py's organization_name-or-name
            # display fallback) - both need the same value on insert.
            "name": organization_name,
            "organization_name": organization_name,
            "owner_user_id": None,
            "plan_tier": plan_tier,
            "stripe_customer_id": customer_id,
            "stripe_subscription_id": subscription_id,
            "subscription_status": subscription.get("status") or "trialing",
            "trial_ends_at": trial_ends_at,
            "email": email,
            "org_abbrev": org_abbrev,
        }).execute()
    except Exception as exc:
        # The webhook and the success page's confirm call can race for the
        # same checkout. idx_organizations_stripe_customer lets only one
        # insert win, and the winner sends the invite.
        err = str(exc).lower()
        if "duplicate" in err or "unique" in err or "23505" in err:
            logger.info("Signup org for customer %s already created by a concurrent call", customer_id)
            return
        raise
    if not org_resp.data:
        logger.error("Failed to create organization for signup checkout %s", session.get("id"))
        return
    org_id = org_resp.data[0]["organization_id"]

    _send_founding_md_invite(org_id=org_id, email=email, organization_name=organization_name)


def _has_founding_invite(org_id: str) -> bool:
    resp = (
        get_supabase_admin()
        .table("invitations")
        .select("id")
        .eq("organization_id", org_id)
        .eq("role", "managing_director")
        .limit(1)
        .execute()
    )
    return bool(resp.data)


def _send_founding_md_invite(*, org_id: str, email: str, organization_name: str) -> None:
    import secrets as _secrets

    from ..api.invitations import _generate_short_code
    from .email_service import queue_founding_welcome_email

    supabase = get_supabase_admin()
    token = _secrets.token_hex(32)
    expires_at = (datetime.now(timezone.utc) + timedelta(days=7)).isoformat()
    short_code = _generate_short_code(supabase)

    supabase.table("invitations").insert({
        "organization_id": org_id,
        "invited_by": None,
        "email": email,
        "role": "managing_director",
        "token": token,
        "short_code": short_code,
        "expires_at": expires_at,
    }).execute()

    invite_url = f"{settings.frontend_base_url.rstrip('/')}/accept-invite?token={token}"
    queue_founding_welcome_email(
        to_email=email,
        setup_url=invite_url,
        organization_name=organization_name,
        trial_days=SIGNUP_TRIAL_DAYS,
    )
    logger.info("Founding managing_director invite sent for new org %s to %s", org_id, email)


def _sync_subscription(subscription: dict[str, Any], *, canceled: bool = False) -> None:
    customer_id = subscription.get("customer")
    status = "canceled" if canceled else (subscription.get("status") or "active")
    plan_tier = None
    items = ((subscription.get("items") or {}).get("data") or [])
    if items:
        price = items[0].get("price") or {}
        price_id = price.get("id")
        if price_id:
            plan_tier = _tier_for_price(price_id)
    trial_ends_at = (
        datetime.fromtimestamp(subscription["trial_end"], tz=timezone.utc).isoformat()
        if subscription.get("trial_end")
        else None
    )
    _set_status_by_customer(
        customer_id,
        status,
        subscription_id=subscription.get("id"),
        plan_tier=plan_tier,
        trial_ends_at=trial_ends_at,
    )


def _sync_from_customer(customer_id: Optional[str], *, organization_id: Optional[str] = None) -> None:
    if not customer_id:
        return
    subs = stripe.Subscription.list(customer=customer_id, limit=1, status="all")
    if not subs.data:
        return
    subscription = subs.data[0].to_dict()
    plan_tier = None
    items = ((subscription.get("items") or {}).get("data") or [])
    if items:
        price = items[0].get("price") or {}
        price_id = price.get("id")
        if price_id:
            plan_tier = _tier_for_price(price_id)

    update: dict[str, Any] = {
        "stripe_subscription_id": subscription.get("id"),
        "subscription_status": subscription.get("status"),
    }
    if plan_tier:
        update["plan_tier"] = plan_tier

    supabase = get_supabase_admin()
    query = supabase.table("organizations").update(update)
    if organization_id:
        query.eq("organization_id", organization_id).execute()
    else:
        query.eq("stripe_customer_id", customer_id).execute()
    _record_lapse(subscription.get("status"), customer_id=customer_id, organization_id=organization_id)


def _record_lapse(
    status: Optional[str], *, customer_id: Optional[str] = None, organization_id: Optional[str] = None,
) -> None:
    """Keep organizations.subscription_lapsed_at (migration 246) in step with
    the subscription status: read-only access starts GRACE_DAYS after it
    (subscription_access.py). Best-effort; without 246 the trial end date is
    used instead."""
    from . import subscription_access

    supabase = get_supabase_admin()
    try:
        query = supabase.table("organizations").select("organization_id, subscription_lapsed_at")
        query = query.eq("organization_id", organization_id) if organization_id else query.eq("stripe_customer_id", customer_id)
        for org in query.execute().data or []:
            change = subscription_access.lapse_update(org, status)
            if change:
                supabase.table("organizations").update(change).eq("organization_id", org["organization_id"]).execute()
            subscription_access.forget(org["organization_id"])
    except Exception as exc:
        logger.warning("Couldn't record subscription lapse for %s: %s", organization_id or customer_id, exc)
        subscription_access.forget()


def find_orphaned_signup_sessions(hours: int = 48) -> list[dict[str, Any]]:
    """Signup Checkout sessions that completed payment but have no matching
    organization - the case a missed/failed webhook delivery leaves behind:
    a customer who paid, with no org and no invite email ever sent. Checked
    periodically (notification_scheduler.py) and available on demand via
    the admin reconcile endpoints (platform_billing.py)."""
    since = int((datetime.now(timezone.utc) - timedelta(hours=hours)).timestamp())
    sessions = stripe.checkout.Session.list(status="complete", created={"gte": since}, limit=100)
    supabase = get_supabase_admin()
    orphaned: list[dict[str, Any]] = []
    for raw in sessions.auto_paging_iter():
        session = raw.to_dict()
        if (session.get("metadata") or {}).get("signup") != "true":
            continue
        customer_id = session.get("customer")
        if not customer_id:
            continue
        existing = (
            supabase.table("organizations")
            .select("organization_id")
            .eq("stripe_customer_id", customer_id)
            .limit(1)
            .execute()
        )
        if existing.data:
            continue
        orphaned.append({
            "session_id": session.get("id"),
            "email": (session.get("customer_details") or {}).get("email"),
            "amount_total": session.get("amount_total"),
            "currency": session.get("currency"),
            "created": session.get("created"),
        })
    return orphaned


def reconcile_signup_session(session_id: str) -> bool:
    """Manually replay org creation for one signup Checkout session - the
    support-runbook action for "customer says they paid but got no email",
    made real instead of a written procedure. Returns False if the session
    isn't a completed signup session. Safe to call again:
    _create_org_from_signup never creates a second org, and only sends the
    founding invite if one was never stored."""
    session = stripe.checkout.Session.retrieve(session_id).to_dict()
    if session.get("status") != "complete" or (session.get("metadata") or {}).get("signup") != "true":
        return False
    _create_org_from_signup(session)
    return True


def confirm_signup_session(session_id: str) -> bool:
    """Called by the /get-started success page when Stripe redirects back,
    so a new provider's organisation and welcome email never depend on the
    webhook alone arriving. Same idempotent path as the webhook and
    reconcile_signup_session; whichever runs first does the work. The
    session id is unguessable and only reaches the browser through Stripe's
    redirect, so this is safe to expose without auth."""
    if not session_id.startswith("cs_"):
        return False
    return reconcile_signup_session(session_id)


# ---------------------------------------------------------------------------
# Resend-invite (founding MD never got, or lost, the welcome email)
# ---------------------------------------------------------------------------

RESEND_INVITE_COOLDOWN_MINUTES = 2


def resend_signup_invite(email: str) -> None:
    """Re-sends the existing, still-valid invite for a pending founding-MD
    signup - never creates a new invitation row or token, just re-delivers
    the same email. Silently does nothing if there's no matching pending
    invite or a resend was already sent recently - the caller (the API
    endpoint) always returns the same generic response either way, so this
    can't be used to probe which emails have a pending signup."""
    from .email_service import queue_founding_welcome_email

    supabase = get_supabase_admin()
    normalized = email.strip().lower()
    resp = (
        supabase.table("invitations")
        .select("id, organization_id, token, short_code, created_at, last_resent_at")
        .eq("email", normalized)
        .eq("role", "managing_director")
        .is_("accepted_at", "null")
        .gt("expires_at", datetime.now(timezone.utc).isoformat())
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    rows = resp.data or []
    if not rows:
        return
    invite = rows[0]
    last_sent = invite.get("last_resent_at") or invite.get("created_at")
    if last_sent:
        age_minutes = (datetime.now(timezone.utc) - datetime.fromisoformat(last_sent.replace("Z", "+00:00"))).total_seconds() / 60
        if age_minutes < RESEND_INVITE_COOLDOWN_MINUTES:
            return

    supabase.table("invitations").update(
        {"last_resent_at": datetime.now(timezone.utc).isoformat()}
    ).eq("id", invite["id"]).execute()

    org_resp = (
        supabase.table("organizations")
        .select("organization_name")
        .eq("organization_id", invite["organization_id"])
        .limit(1)
        .execute()
    )
    organization_name = (org_resp.data or [{}])[0].get("organization_name") or "your organisation"

    invite_url = f"{settings.frontend_base_url.rstrip('/')}/accept-invite?token={invite['token']}"
    queue_founding_welcome_email(
        to_email=normalized,
        setup_url=invite_url,
        organization_name=organization_name,
        trial_days=SIGNUP_TRIAL_DAYS,
    )


def _set_status_by_customer(
    customer_id: Optional[str],
    status: str,
    *,
    subscription_id: Optional[str] = None,
    plan_tier: Optional[str] = None,
    trial_ends_at: Optional[str] = None,
) -> None:
    if not customer_id:
        return
    update: dict[str, Any] = {"subscription_status": status}
    if subscription_id:
        update["stripe_subscription_id"] = subscription_id
    if plan_tier:
        update["plan_tier"] = plan_tier
    if trial_ends_at is not None:
        update["trial_ends_at"] = trial_ends_at
    get_supabase_admin().table("organizations").update(update).eq(
        "stripe_customer_id", customer_id
    ).execute()
    _record_lapse(status, customer_id=customer_id)
