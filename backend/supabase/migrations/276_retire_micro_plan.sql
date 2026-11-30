-- Retires the Micro plan. It has been off sale since the 2026-11-27 pricing;
-- this removes it completely.
--
-- 1. Organisations still on Micro move to Small. Most got Micro only because
--    it was the column default (159), not by choosing it. This changes the
--    plan CareCliQ shows and its Quill credits (Small includes more). It does
--    not change what Stripe charges: a subscription on the old micro_monthly
--    price keeps that price until it is changed in Stripe.
-- 2. New organisations default to Small instead of Micro.
-- 3. 'micro' is no longer an allowed plan_tier.
--
-- Deploy the backend that drops "micro" from stripe_service.PLAN_TIERS first.
-- Otherwise a Stripe event for an old micro_monthly subscription would try
-- to set plan_tier back to 'micro' and be rejected by the new constraint.
--
-- Safe to run twice.

BEGIN;

UPDATE public.organizations
SET plan_tier = 'small'
WHERE plan_tier = 'micro';

ALTER TABLE public.organizations
    ALTER COLUMN plan_tier SET DEFAULT 'small';

ALTER TABLE public.organizations
    DROP CONSTRAINT IF EXISTS organizations_plan_tier_check;

ALTER TABLE public.organizations
    ADD CONSTRAINT organizations_plan_tier_check
    CHECK (plan_tier IN ('small', 'medium', 'large', 'enterprise'));

COMMIT;
