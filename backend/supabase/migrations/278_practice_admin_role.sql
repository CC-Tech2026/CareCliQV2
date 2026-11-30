-- Foundation for the practice_admin role (docs/roles/practice_admin_plan.md,
-- step 2): office staff in a PBS practice who handle intake, scheduling and
-- billing but never clinical content.
--
-- Additive only:
--   * 'practice_admin' becomes an allowed value of users.role,
--     organization_members.role and invitations.role. Every value allowed
--     after 277 is kept.
--   * organizations.practice_admin_enabled: the per-organisation switch.
--     Off by default; while it is off a practice_admin user gets no access.
--   * organizations.role_labels: what each role is called in this
--     organisation, e.g. {"practice_admin": "Client Services Officer"}.
--     Empty by default, which means the standard names. Labels never affect
--     permissions.
--
-- Nobody can hold the role yet: invitations and role changes don't offer it
-- until a later step. Safe to run twice.

BEGIN;

DO $$
DECLARE
    constraint_name text;
BEGIN
    FOR constraint_name IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.users'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%(role = ANY%'
    LOOP
        EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', constraint_name);
    END LOOP;
END $$;

ALTER TABLE public.users
ADD CONSTRAINT users_role_check
CHECK (role IN (
    'support_worker', 'support_coordinator', 'practice_admin',
    'managing_director', 'super_admin', 'participant'
));

DO $$
DECLARE
    constraint_name text;
BEGIN
    FOR constraint_name IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.organization_members'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%(role = ANY%'
    LOOP
        EXECUTE format('ALTER TABLE public.organization_members DROP CONSTRAINT %I', constraint_name);
    END LOOP;
END $$;

ALTER TABLE public.organization_members
ADD CONSTRAINT organization_members_role_check
CHECK (role IN (
    'support_worker', 'support_coordinator', 'practice_admin',
    'managing_director', 'admin', 'participant'
));

ALTER TABLE public.invitations
    DROP CONSTRAINT IF EXISTS invitations_role_check;
ALTER TABLE public.invitations
    ADD CONSTRAINT invitations_role_check
    CHECK (role IN ('support_coordinator', 'support_worker', 'practice_admin', 'managing_director'));

ALTER TABLE public.organizations
    ADD COLUMN IF NOT EXISTS practice_admin_enabled BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.organizations
    ADD COLUMN IF NOT EXISTS role_labels JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.organizations
    DROP CONSTRAINT IF EXISTS organizations_role_labels_is_object;
ALTER TABLE public.organizations
    ADD CONSTRAINT organizations_role_labels_is_object
    CHECK (jsonb_typeof(role_labels) = 'object');

COMMIT;
