"""The plans page reads its prices from the same Stripe lookup keys checkout
charges, so the two can't show different amounts."""

from types import SimpleNamespace
from unittest.mock import patch

import pytest

from backend.app.services import stripe_service as service


def _price(lookup_key, cents, tax="exclusive"):
    return SimpleNamespace(
        lookup_key=lookup_key, unit_amount=cents, currency="aud",
        tax_behavior=tax, recurring=SimpleNamespace(interval="month"),
    )


@pytest.fixture(autouse=True)
def _clear_cache():
    service._PLAN_PRICE_CACHE.update({"at": None, "plans": None})
    yield
    service._PLAN_PRICE_CACHE.update({"at": None, "plans": None})


def test_returns_checkout_amounts_by_tier():
    listing = SimpleNamespace(data=[_price("medium_monthly", 68000), _price("small_monthly", 28000)])
    with patch.object(service.stripe.Price, "list", return_value=listing) as list_prices:
        plans = service.get_plan_prices(("small", "medium"))
    assert list_prices.call_args.kwargs["lookup_keys"] == ["small_monthly", "medium_monthly"]
    assert list_prices.call_args.kwargs["active"] is True
    assert [(p["tier"], p["amount"], p["tax_behavior"]) for p in plans] == [
        ("small", 280, "exclusive"),
        ("medium", 680, "exclusive"),
    ]


def test_missing_tier_is_left_out_and_result_is_cached():
    listing = SimpleNamespace(data=[_price("small_monthly", 25000)])
    with patch.object(service.stripe.Price, "list", return_value=listing) as list_prices:
        first = service.get_plan_prices(("small", "medium"))
        second = service.get_plan_prices(("small", "medium"))
    assert [p["tier"] for p in first] == ["small"]
    assert first[0]["amount"] == 250
    assert second == first
    assert list_prices.call_count == 1


def _org_db(customer_id="cus_1"):
    from unittest.mock import MagicMock
    db = MagicMock()
    db.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = (
        [{"stripe_customer_id": customer_id}] if customer_id else []
    )
    return db


def _sub(status="active", price_id="price_small"):
    from unittest.mock import MagicMock
    sub = MagicMock()
    sub.to_dict.return_value = {
        "id": "sub_1", "status": status, "metadata": {"plan_tier": "small"},
        "items": {"data": [{"id": "si_1", "price": {"id": price_id}}]},
    }
    return sub


def test_change_plan_swaps_price_on_existing_subscription():
    from unittest.mock import MagicMock
    db = _org_db()
    modified = MagicMock()
    modified.to_dict.return_value = {"id": "sub_1", "status": "active"}
    with patch.object(service, "get_supabase_admin", return_value=db), \
         patch.object(service.stripe.Subscription, "list", return_value=SimpleNamespace(data=[_sub()])), \
         patch.object(service, "_price_id_for_tier", return_value="price_medium"), \
         patch.object(service.stripe.Subscription, "modify", return_value=modified) as modify:
        assert service.change_plan(organization_id="org-1", plan_tier="medium") is True
    kwargs = modify.call_args.kwargs
    assert modify.call_args.args == ("sub_1",)
    assert kwargs["items"] == [{"id": "si_1", "price": "price_medium"}]
    assert kwargs["metadata"]["plan_tier"] == "medium"


def test_change_plan_without_live_subscription_falls_back_to_checkout():
    with patch.object(service, "get_supabase_admin", return_value=_org_db()), \
         patch.object(service.stripe.Subscription, "list", return_value=SimpleNamespace(data=[_sub(status="canceled")])), \
         patch.object(service.stripe.Subscription, "modify") as modify:
        assert service.change_plan(organization_id="org-1", plan_tier="medium") is False
    modify.assert_not_called()


def test_change_plan_without_customer_falls_back_to_checkout():
    with patch.object(service, "get_supabase_admin", return_value=_org_db(customer_id=None)):
        assert service.change_plan(organization_id="org-1", plan_tier="medium") is False


def test_signup_plans_lists_quill_allowance_for_every_plan():
    import asyncio
    from backend.app.api import platform_billing as api

    with patch.object(api.stripe_service, "get_plan_prices", return_value=[]):
        body = asyncio.run(api.get_signup_plans())
    assert set(body["quill"]) == {"small", "medium", "large", "enterprise"}
    assert body["quill"]["small"] == {"person_credits": 1000, "org_credits": 8000}
    assert body["quill"]["large"]["org_credits"] == 35000
    assert body["quill_pack"] == {"credits": 1500, "price": 5.0, "credits_per_dollar": 300.0}
