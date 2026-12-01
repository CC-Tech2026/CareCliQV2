-- One person, several roles (docs/roles/practice_admin_plan.md, "several roles").
-- A coordinator who also does shifts, or a support worker who also covers the
-- front desk. organization_members.role stays the person's main role and the
-- source of truth on sign-in, which always opens it. extra_roles lists the
-- other roles they hold in this organisation. The person works as one role
-- at a time and switches in the app (POST /api/auth/switch-role), which
-- issues a token for that role, so every existing per-role check keeps
-- working unchanged. Which pairs make sense (support work plus one office
-- role) is checked in services/member_roles.py.
--
-- Additive and idempotent. Only roles that can be invited can be extra roles:
-- never managing_director, participant or admin.
BEGIN;

ALTER TABLE public.organization_members
    ADD COLUMN IF NOT EXISTS extra_roles TEXT[] NOT NULL DEFAULT '{}';

ALTER TABLE public.organization_members
    DROP CONSTRAINT IF EXISTS organization_members_extra_roles_check;
ALTER TABLE public.organization_members
    ADD CONSTRAINT organization_members_extra_roles_check CHECK (
        extra_roles <@ ARRAY['support_worker', 'support_coordinator', 'practice_admin']::TEXT[]
        AND NOT (role = ANY (extra_roles))
    );

COMMIT;
