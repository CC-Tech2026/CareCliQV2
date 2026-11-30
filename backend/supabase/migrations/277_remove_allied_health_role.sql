-- Removes 'allied_health' as a user role. CareCliQ serves PBS practices and
-- never used it: the backend never treated it as a valid role (access.py
-- VALID_ROLES), it could not be invited or assigned, and the web app had no
-- screens for it. See docs/roles/practice_admin_plan.md.
--
-- Narrows four CHECK constraints: users.role, users.account_type,
-- organization_members.role and invitations.role. Every other value they allow today is kept, including
-- organization_members' legacy 'admin' (reviewed separately).
--
-- Safety: stops with a clear error, changing nothing, if any row still holds
-- 'allied_health'. Move those people to a real role first (or delete stale
-- invitations), then rerun. Safe to run twice.
--
-- Not touched on purpose:
--   * allied_health_id columns on patients/sessions (no dropped columns).
--   * The 'allied_health' branch inside cs_can_access_patient() /
--     cs_can_access_session() from 006. With the role gone it can never
--     match, and rewriting live row-security functions isn't worth the risk.
--   * practitioner_allocations.allocated_role (free text): the API no longer
--     creates 'allied_health' allocations; old rows keep working.
--   * The "Allied health session" shift type, which is not a role.

BEGIN;

DO $$
DECLARE
    n_users int;
    n_members int;
    n_invites int;
    n_account int;
BEGIN
    SELECT count(*) INTO n_users FROM public.users WHERE role = 'allied_health';
    SELECT count(*) INTO n_members FROM public.organization_members WHERE role = 'allied_health';
    SELECT count(*) INTO n_invites FROM public.invitations WHERE role = 'allied_health';
    SELECT count(*) INTO n_account FROM public.users WHERE account_type = 'allied_health';
    IF n_users + n_members + n_invites + n_account > 0 THEN
        RAISE EXCEPTION
            'allied_health is still in use (users.role: %, organization_members: %, invitations: %, users.account_type: %). Move or remove these rows, then rerun 277.',
            n_users, n_members, n_invites, n_account;
    END IF;
END $$;

-- users.role: same dynamic drop as 154 / 228, since the constraint name has
-- drifted from the migration history before.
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
    'support_worker', 'support_coordinator',
    'managing_director', 'super_admin', 'participant'
));

-- users.account_type (sign-up only ever sets the three below)
DO $$
DECLARE
    constraint_name text;
BEGIN
    FOR constraint_name IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.users'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%(account_type = ANY%'
    LOOP
        EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', constraint_name);
    END LOOP;
END $$;

ALTER TABLE public.users
ADD CONSTRAINT users_account_type_check
CHECK (account_type IN ('independent_worker', 'small_provider', 'managing_director'));

-- organization_members.role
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
    'support_worker', 'support_coordinator',
    'managing_director', 'admin', 'participant'
));

-- invitations.role (last set by 159)
ALTER TABLE public.invitations
    DROP CONSTRAINT IF EXISTS invitations_role_check;
ALTER TABLE public.invitations
    ADD CONSTRAINT invitations_role_check
    CHECK (role IN ('support_coordinator', 'support_worker', 'managing_director'));

COMMIT;
