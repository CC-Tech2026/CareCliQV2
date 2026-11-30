-- Large (56 to 99 users, self-serve) and Enterprise (100+ users, arranged
-- with us) plans, matching the pricing on carecliq.com.au. Micro, Small and
-- Medium stay valid for organisations already on them.

BEGIN;

ALTER TABLE public.organizations
    DROP CONSTRAINT IF EXISTS organizations_plan_tier_check;

ALTER TABLE public.organizations
    ADD CONSTRAINT organizations_plan_tier_check
    CHECK (plan_tier IN ('micro', 'small', 'medium', 'large', 'enterprise'));

COMMIT;
