-- Delegated access: a director can give a practice coordinator (practice_admin)
-- temporary, read-only access to clinical records: session notes and clinical
-- documents, never restrictive-practice details, behaviour support plans or
-- risk assessments (docs/roles/practice_admin_plan.md, "clinical grant").
-- Adds 'clinical_view' to the capability catalog CHECK from 199 and 255.
--
-- Additive and idempotent: drops and re-adds the constraint with the full
-- list, so running it again is harmless. Every existing value is kept.
BEGIN;

ALTER TABLE public.access_grants
    DROP CONSTRAINT IF EXISTS access_grants_capability_check;

ALTER TABLE public.access_grants
    ADD CONSTRAINT access_grants_capability_check CHECK (capability IN (
        'governance_vault',
        'onboarding_program_design',
        'executive_dashboard',
        'delete_staff_account',
        'reassign_coordinator',
        'lock_training_module',
        'hire_paperwork',
        'applicant_offer_reject',
        'staff_invitations',
        'org_branding',
        'platform_billing',
        'financial_overview',
        'clinical_view'
    ));

COMMIT;
