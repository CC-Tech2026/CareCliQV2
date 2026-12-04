import os
from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager
from .api import auth, participants, sessions, alerts, plans, reports, ai, compliance, incidents, assignments, billing, billing_periods, dashboards, worker, coordinator, security, users, onboarding, credentials, toolkit, settings, hub, md_onboarding, ndis_pricing, ndis_tasks, notifications, budget_ledger, privacy, worker_help, worker_scheduling, worker_performance, worker_travel, calendar_feed, tasks, ai_suggestions, shift_verification, plan_meetings, chatbox, medications, branches, service_agreements
from .api import auth_mfa
from .api import integrations as integrations_api
from .api import myob as myob_api
from .api import employment_hero as employment_hero_api
from .api import shift_series as shift_series_api
from .api import leave_cover as leave_cover_api
from .api import address_search as address_search_api
from .api import payroll_export as payroll_export_api
from .api import voice_settings as voice_settings_api
from .api import practice_admin_settings as practice_admin_settings_api
from .api import office_participants as office_participants_api
from .api import appointments as appointments_api
from .api import organization_services as organization_services_api
from .api import xero_payroll as xero_payroll_api
from .api import public_v1 as public_v1_api
from .core.security import get_current_user
from .middleware.body_limit import BodySizeLimitMiddleware
from .middleware.client_ip import ClientIPMiddleware
from .middleware.org_context import OrgContextMiddleware
from .middleware.security_headers import SecurityHeadersMiddleware
from .middleware.subscription_access import SubscriptionAccessMiddleware
from .services import migration_state
from .services.email_queue import start_email_queue, stop_email_queue
from .services.notification_scheduler import start_notification_scheduler, stop_notification_scheduler
from .jobs import start_scheduler, stop_scheduler
import logging

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

_MIGRATION_URL = "https://supabase.com/dashboard/project/_/sql/new"

_USERS_COLUMNS_BANNER = """
╔═══════════════════════════════════════════════════════════════════════════╗
║  MIGRATION REQUIRED — onboarding columns missing from public.users        ║
║                                                                           ║
║  Run the complete backend/supabase_setup.sql in your Supabase SQL editor  ║
║  to add: account_type, onboarding_data, onboarding_complete,             ║
║           organization_id, and the organizations table.                   ║
║                                                                           ║
║  Auth registration and onboarding will still work but account_type       ║
║  and onboarding_complete will not be persisted until columns exist.       ║
╚═══════════════════════════════════════════════════════════════════════════╝
"""

_BIOLOGICAL_SEX_BANNER = """
╔══════════════════════════════════════════════════════════════════════════╗
║  MIGRATION REQUIRED — participants.biological_sex column missing         ║
║  Run backend/supabase_setup.sql in your Supabase SQL editor.            ║
╚══════════════════════════════════════════════════════════════════════════╝
"""

_SESSION_MESSAGES_BANNER = """
╔══════════════════════════════════════════════════════════════════════════╗
║  MIGRATION REQUIRED — session_messages table missing                     ║
║  Run backend/supabase_setup.sql in your Supabase SQL editor.            ║
║  Chat-style session messages will not be persisted until created.        ║
╚══════════════════════════════════════════════════════════════════════════╝
"""


def _sync_check_column(supabase, table: str, columns: str) -> bool:
    """Probe a table select synchronously. Returns True if columns exist."""
    try:
        supabase.table(table).select(columns).limit(1).execute()
        return True
    except Exception as e:
        err = str(e)
        if "does not exist" in err or "42703" in err or "PGRST" in err:
            return False
        return True  # assume OK on unknown errors


async def _validate_supabase_region_startup():
    """Block startup when hosted Supabase is not in ap-southeast-2 (Sydney)."""
    import asyncio
    from .core.config import settings
    from .core.supabase_region import SupabaseRegionError, validate_supabase_region

    try:
        await asyncio.to_thread(
            validate_supabase_region,
            supabase_url=settings.supabase_url,
            declared_region=settings.supabase_region or None,
            access_token=settings.supabase_access_token or None,
            region_check_mode=settings.supabase_region_check,
        )
    except SupabaseRegionError as exc:
        logger.critical("%s", exc)
        raise RuntimeError(str(exc)) from exc


async def _apply_startup_migrations():
    """Verify schema on startup in parallel, set migration_state flags."""
    import asyncio
    try:
        from .services.supabase_client import get_supabase_admin
        supabase = get_supabase_admin()

        # Define all probes as (flag_name, table, columns, ok_msg, warn_msg)
        _PROBES = [
            ("sessions_notes",       "sessions",                "activities_performed, outcomes, participant_response, progress_toward_goals", "sessions: structured note columns OK",  "sessions: structured note columns missing"),
            ("sessions_rp",          "sessions",                "restrictive_practice_detected, compliance_flags",                             None,                                    None),
            ("biological_sex",       "participants",            "biological_sex",                                                              "participants.biological_sex column OK", _BIOLOGICAL_SEX_BANNER),
            ("users_onboarding",     "users",                   "account_type, onboarding_complete, organization_id",                          "users: onboarding columns OK",          _USERS_COLUMNS_BANNER),
            ("session_messages",     "session_messages",        "id, session_id, message_type, content",                                       "session_messages table OK",             _SESSION_MESSAGES_BANNER),
            ("organizations",        "organizations",           "id, owner_user_id, organization_name",                                        "organizations table OK",                "organizations table missing — run backend/supabase_patch_missing_tables.sql"),
            ("org_members",          "organization_members",    "id, user_id, organization_id, role",                                          "organization_members table OK",         "organization_members table missing — run backend/supabase_patch_missing_tables.sql"),
            ("invitations",          "invitations",             "id, organization_id, email, token, expires_at",                               "invitations table OK",                  "invitations table missing — run backend/supabase_patch_missing_tables.sql"),
            ("ndis_goals",           "ndis_goals",              "id, participant_id, organization_id, name, status",                           "ndis_goals table OK",                   "ndis_goals table missing — run backend/supabase/migrations/044_realtime_goals_settings.sql"),
            ("practitioner_allocs",  "practitioner_allocations","id, patient_id, user_id, allocated_role",                                     "practitioner_allocations table OK",     "practitioner_allocations table missing — run backend/supabase_setup.sql"),
            ("upcoming_review_date", "participants",            "upcoming_review_date",                                                        "participants.upcoming_review_date column OK", "participants.upcoming_review_date missing — run backend/supabase_setup.sql"),
            ("progress_delta",     "sessions",                "progress_delta",                                                              "sessions.progress_delta column OK",     "sessions.progress_delta missing — run backend/supabase/migrations/028_progress_delta.sql"),
            ("shifts",             "shifts",                  "id, organization_id, worker_id, scheduled_start, duration_minutes, status", "shifts table OK",                       "shifts table missing — run backend/supabase/migrations/029_shifts.sql"),
            ("sessions_shift_id",  "sessions",                "shift_id",                                                                    "sessions.shift_id column OK",           "sessions.shift_id missing — run backend/supabase/migrations/029_shifts.sql"),
            ("ai_detected_patterns", "ai_detected_patterns",  "id, organization_id, pattern_type, title, message",                           "ai_detected_patterns table OK",         "ai_detected_patterns missing — run backend/supabase/migrations/030_ai_detected_patterns.sql"),
            ("pay_transactions",    "pay_transactions",       "id, organization_id, worker_id, shift_id, component_type, amount_cents",     "pay_transactions table OK",              "pay_transactions missing — run backend/supabase/migrations/158_schads_award_engine.sql"),
        ]

        # Fire all probes in parallel via thread pool (supabase client is sync)
        results = await asyncio.gather(
            *[
                asyncio.to_thread(_sync_check_column, supabase, table, columns)
                for _, table, columns, _, _ in _PROBES
            ],
            return_exceptions=True,
        )

        for (key, _, _, ok_msg, warn_msg), result in zip(_PROBES, results):
            ok = result if isinstance(result, bool) else True

            if ok_msg:
                if ok:
                    logger.info(ok_msg)
                elif warn_msg:
                    logger.warning(warn_msg)

            # Update migration_state flags
            if key == "biological_sex":
                migration_state.biological_sex_column_missing = not ok
            elif key == "users_onboarding":
                migration_state.users_onboarding_columns_missing = not ok
            elif key == "session_messages":
                migration_state.session_messages_table_missing = not ok
            elif key == "organizations":
                migration_state.organizations_table_missing = not ok
            elif key == "org_members":
                migration_state.organization_members_table_missing = not ok
            elif key == "invitations":
                migration_state.invitations_table_missing = not ok
            elif key == "ndis_goals":
                migration_state.ndis_goals_table_missing = not ok
            elif key == "practitioner_allocs":
                migration_state.practitioner_allocations_table_missing = not ok
            elif key == "upcoming_review_date":
                migration_state.upcoming_review_date_column_missing = not ok
            elif key == "progress_delta":
                migration_state.progress_delta_column_missing = not ok
            elif key == "shifts":
                migration_state.shifts_table_missing = not ok
            elif key == "sessions_shift_id":
                migration_state.sessions_shift_id_column_missing = not ok
            elif key == "ai_detected_patterns":
                migration_state.ai_detected_patterns_table_missing = not ok
            elif key == "pay_transactions":
                migration_state.pay_transactions_table_missing = not ok

    except Exception as e:
        logger.warning(f"Startup migration check failed (non-critical): {e}")


@asynccontextmanager
async def lifespan(application: FastAPI):
    await _validate_supabase_region_startup()
    start_email_queue()
    await _apply_startup_migrations()
    start_notification_scheduler()
    start_scheduler()
    yield
    stop_scheduler()
    await stop_notification_scheduler()
    stop_email_queue()


app = FastAPI(
    title="AI Clinical Companion API",
    description="NDIS Provider Clinical Management System",
    version="1.0.0",
    lifespan=lifespan,
)

def _cors_origins() -> list[str]:
    """Websites allowed to call the API from a browser. Never "*": requests
    carry credentials (cookies, tokens), so a wildcard would let any website
    act as a signed-in visitor. Unset means none (same-origin and server
    callers still work)."""
    raw = os.getenv("CORS_ORIGINS", "").strip() or os.getenv("FRONTEND_URL", "").strip()
    origins = [origin.strip() for origin in raw.split(",") if origin.strip()]
    if "*" in origins:
        logging.getLogger(__name__).error('CORS_ORIGINS contains "*"; ignored. List the website addresses instead.')
        origins = [o for o in origins if o != "*"]
    return origins

def _cors_origin_regex() -> str | None:
    """Matches Cloudflare Pages preview subdomains, e.g. abc123.carecliq-dev.pages.dev"""
    return os.getenv("CORS_ORIGIN_REGEX", r"https://[a-z0-9-]+\.carecliq-dev\.pages\.dev").strip() or None

# Added before CORS so it runs inside it (its 402 gets CORS headers) and
# after OrgContextMiddleware has set request.state.organisation_id.
app.add_middleware(SubscriptionAccessMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins(),
    allow_origin_regex=_cors_origin_regex(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # The app reads the caller's zone from every response (org_context).
    expose_headers=["X-CareCliQ-Timezone"],
)
# CCQ-104: attach organisation_id to every request from the JWT claim.
# Runs after CORS so preflight OPTIONS requests pass through unaffected.
app.add_middleware(OrgContextMiddleware)
app.add_middleware(SecurityHeadersMiddleware)
# Uploads are read into memory by their endpoints; refuse huge ones first.
app.add_middleware(BodySizeLimitMiddleware)
# Added last so it runs first: every limit below sees the visitor's real
# address instead of Fly's proxy, and the AI usage count starts here.
app.add_middleware(ClientIPMiddleware)

app.include_router(auth.router, prefix="/api")
app.include_router(participants.router, prefix="/api")
app.include_router(medications.router, prefix="/api")
app.include_router(billing_periods.router, prefix="/api")
app.include_router(service_agreements.router, prefix="/api")
app.include_router(sessions.router, prefix="/api")
app.include_router(alerts.router, prefix="/api")
app.include_router(plans.router, prefix="/api")
app.include_router(reports.router, prefix="/api")
app.include_router(ai.router, prefix="/api")
app.include_router(ai_suggestions.router)  # Uses /api/ai prefix internally
app.include_router(compliance.router, prefix="/api")
app.include_router(incidents.router, prefix="/api")
app.include_router(assignments.router, prefix="/api")
app.include_router(billing.router, prefix="/api")
app.include_router(integrations_api.router, prefix="/api")
app.include_router(myob_api.router, prefix="/api")
app.include_router(employment_hero_api.router, prefix="/api")
app.include_router(payroll_export_api.router, prefix="/api")
app.include_router(voice_settings_api.router, prefix="/api")
app.include_router(practice_admin_settings_api.router, prefix="/api")
app.include_router(office_participants_api.router, prefix="/api")
app.include_router(office_participants_api.due_router, prefix="/api")
app.include_router(appointments_api.router, prefix="/api")
app.include_router(organization_services_api.router, prefix="/api")
app.include_router(xero_payroll_api.router, prefix="/api")
app.include_router(public_v1_api.router, prefix="/api")
app.include_router(dashboards.router, prefix="/api")
app.include_router(chatbox.router, prefix="/api")
# worker_scheduling must register before worker — /worker/shifts/calendar must not match /shifts/{shift_id}
app.include_router(worker_scheduling.router, prefix="/api")
app.include_router(worker_performance.router, prefix="/api")
app.include_router(worker_travel.router, prefix="/api")
app.include_router(address_search_api.router, prefix="/api")
app.include_router(tasks.router, prefix="/api")
app.include_router(worker.router, prefix="/api")
app.include_router(privacy.router, prefix="/api")
app.include_router(worker_help.router, prefix="/api")
app.include_router(calendar_feed.router, prefix="/api")
app.include_router(notifications.router, prefix="/api")
app.include_router(notifications.devices_router, prefix="/api")
app.include_router(coordinator.router, prefix="/api")
app.include_router(shift_series_api.router, prefix="/api")
app.include_router(leave_cover_api.router, prefix="/api")
app.include_router(shift_verification.router, prefix="/api")
app.include_router(security.router, prefix="/api")
app.include_router(auth_mfa.router, prefix="/api")  # NEW Supabase-native MFA, alongside security.router's old MFA
app.include_router(users.router, prefix="/api")
app.include_router(branches.router, prefix="/api")
app.include_router(onboarding.router, prefix="/api")
app.include_router(credentials.router, prefix="/api")
app.include_router(toolkit.router, prefix="/api")
app.include_router(settings.router, prefix="/api")
app.include_router(hub.router, prefix="/api")
app.include_router(md_onboarding.router, prefix="/api")
app.include_router(ndis_pricing.router, prefix="/api")
app.include_router(ndis_tasks.router, prefix="/api")
app.include_router(budget_ledger.router)  # Uses internal /api/ledger prefix
from .api import invitations as invitations_api
app.include_router(invitations_api.router, prefix="/api")
from .api import employee_onboarding as employee_onboarding_api
app.include_router(employee_onboarding_api.router, prefix="/api")
from .api import applicants as applicants_api
app.include_router(applicants_api.router, prefix="/api")
from .api import participant_intake as participant_intake_api
app.include_router(participant_intake_api.router, prefix="/api")
from .api import data_import as data_import_api
app.include_router(data_import_api.router, prefix="/api")
from .api import organization_branding as organization_branding_api
app.include_router(organization_branding_api.router, prefix="/api")
from .api import organization_abbrev as organization_abbrev_api
app.include_router(organization_abbrev_api.router, prefix="/api")
from .api import operational_feedback as operational_feedback_api
app.include_router(operational_feedback_api.router, prefix="/api")
from .api import participant_complaints as participant_complaints_api
app.include_router(participant_complaints_api.router, prefix="/api")
from .api import director_participants as director_participants_api
app.include_router(director_participants_api.router, prefix="/api")
from .api import bug_reports as bug_reports_api
app.include_router(bug_reports_api.router, prefix="/api")
from .api import improvement_feedback as improvement_feedback_api
app.include_router(improvement_feedback_api.router, prefix="/api")
from .api import admin as admin_api
app.include_router(admin_api.router, prefix="/api")
from .api import admin_messages as admin_messages_api
app.include_router(admin_messages_api.router, prefix="/api")
app.include_router(admin_messages_api.platform_router, prefix="/api")
app.include_router(admin_messages_api.public_router, prefix="/api")
from .api import jira_webhook as jira_webhook_api
app.include_router(jira_webhook_api.router, prefix="/api")
from .api import platform_billing as platform_billing_api
app.include_router(platform_billing_api.router, prefix="/api")
from .api import launch_waitlist as launch_waitlist_api
app.include_router(launch_waitlist_api.router, prefix="/api")
from .api import client_errors as client_errors_api
app.include_router(client_errors_api.router, prefix="/api")
from .api import md_vault as md_vault_api
app.include_router(md_vault_api.router, prefix="/api")
from .api import audit_readiness as audit_readiness_api
app.include_router(audit_readiness_api.router, prefix="/api")
from .api import access_grants as access_grants_api
app.include_router(access_grants_api.router, prefix="/api")
from .api import participant_portal as participant_portal_api
app.include_router(participant_portal_api.router, prefix="/api")
from .api import participant_portal_access as participant_portal_access_api
app.include_router(participant_portal_access_api.router, prefix="/api")
app.include_router(plan_meetings.router, prefix="/api")
from .api import agreement_sign as agreement_sign_api
app.include_router(agreement_sign_api.router, prefix="/api")


@app.get("/api/health")
async def health_check():
    return {"status": "healthy", "service": "AI Clinical Companion API"}


@app.get("/api/health/schema")
async def schema_health():
    """Has the database got every migration this build ships, and can the
    API use what the newest ones added? Counts only (services/schema_status.py);
    the details are on /api/system/migration-status."""
    from .services import schema_status

    return schema_status.summary()


@app.get("/api/system/migration-status")
async def migration_status_endpoint(current_user: dict = Depends(get_current_user)):
    """Return current migration state so operators can verify schema readiness."""
    if current_user.get("role") not in {"support_coordinator", "managing_director", "super_admin"}:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only support coordinators and managing directors can view migration status",
        )
    from .services import schema_status

    return {
        # Every migration file vs public.schema_migrations, and what the
        # newest ones added, read through the API.
        "schema": schema_status.check(fresh=True),
        "biological_sex_column_missing":              migration_state.biological_sex_column_missing,
        "users_onboarding_columns_missing":           migration_state.users_onboarding_columns_missing,
        "organizations_table_missing":                migration_state.organizations_table_missing,
        "organization_members_table_missing":         migration_state.organization_members_table_missing,
        "invitations_table_missing":                  migration_state.invitations_table_missing,
        "session_messages_table_missing":             migration_state.session_messages_table_missing,
        "ndis_goals_table_missing":                   migration_state.ndis_goals_table_missing,
        "practitioner_allocations_table_missing":     migration_state.practitioner_allocations_table_missing,
        "progress_delta_column_missing":              migration_state.progress_delta_column_missing,
        "shifts_table_missing":                       migration_state.shifts_table_missing,
        "sessions_shift_id_column_missing":           migration_state.sessions_shift_id_column_missing,
        "ai_detected_patterns_table_missing":         migration_state.ai_detected_patterns_table_missing,
        "migration_sql_file":                         "backend/supabase_setup.sql",
        "patch_sql_file":                             "backend/supabase_patch_missing_tables.sql",
        "supabase_sql_editor":                        _MIGRATION_URL,
        "all_ok": not any([
            migration_state.biological_sex_column_missing,
            migration_state.users_onboarding_columns_missing,
            migration_state.organizations_table_missing,
            migration_state.organization_members_table_missing,
            migration_state.invitations_table_missing,
            migration_state.session_messages_table_missing,
            migration_state.ndis_goals_table_missing,
            migration_state.practitioner_allocations_table_missing,
            migration_state.progress_delta_column_missing,
            migration_state.shifts_table_missing,
            migration_state.sessions_shift_id_column_missing,
            migration_state.ai_detected_patterns_table_missing,
        ]),
    }


@app.get("/")
async def root():
    return {"message": "AI Clinical Companion API", "docs": "/docs"}
