-- 281: Appointments, for practices where clients see a practitioner
-- (counselling, PBS sessions, assessments, supervision) rather than a
-- support worker on a shift (docs/roles/practice_admin_plan.md, step 3 of
-- "the client practice").
--
-- Kept apart from shifts on purpose: shifts carry the support worker
-- machinery (clock in and out, the worker app, payroll, shift notes and
-- compliance checks), none of which applies to a 50-minute counselling
-- session. Billing reads appointments in a later step.
--
-- Also:
--   organization_members.sees_clients: whether this person takes
--     appointments. Null means "by role": support coordinators (the
--     practitioners in a PBS practice) do, everyone else doesn't. The
--     director sets it to true for themselves to appear on the calendar.
--   organization_members.discipline: what they practise, shown on the
--     calendar (PBS, counselling, social work...). Free text, short.
--   organizations.uses_support_workers: whether the practice has support
--     workers on shifts. False hides the roster on the office pages.
--
-- Only the API (service role) reads or writes appointments: RLS on, no
-- policies. Everything else is additive with defaults. Safe to re-run.

CREATE TABLE IF NOT EXISTS public.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- No foreign key, like the other recent tables: organizations' key column
  -- isn't named the same on every database.
  organization_id uuid NOT NULL,
  -- A participant, or (for clinical supervision and other outside clients)
  -- no participant and a name in client_name.
  participant_id uuid REFERENCES public.participants(id) ON DELETE SET NULL,
  client_name text,
  practitioner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  service_type text NOT NULL DEFAULT 'session' CHECK (service_type IN (
    'session', 'initial_assessment', 'pbs_session', 'counselling',
    'assessment', 'report_writing', 'supervision', 'group', 'support_coordination', 'other'
  )),
  delivery_mode text NOT NULL DEFAULT 'clinic' CHECK (delivery_mode IN ('clinic', 'telehealth', 'home', 'community')),
  funding_source text CHECK (funding_source IS NULL OR funding_source IN ('ndis', 'medicare', 'private', 'organisation')),
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'confirmed', 'completed', 'cancelled', 'did_not_attend')),
  cancellation_reason text,
  -- Office notes (parking, interpreter, which room). Never clinical.
  office_notes text,
  telehealth_link text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT appointments_time_order CHECK (ends_at > starts_at),
  CONSTRAINT appointments_has_client CHECK (participant_id IS NOT NULL OR coalesce(btrim(client_name), '') <> '')
);
CREATE INDEX IF NOT EXISTS appointments_org_time_idx
  ON public.appointments (organization_id, starts_at);
CREATE INDEX IF NOT EXISTS appointments_practitioner_time_idx
  ON public.appointments (practitioner_id, starts_at);
CREATE INDEX IF NOT EXISTS appointments_participant_idx
  ON public.appointments (participant_id)
  WHERE participant_id IS NOT NULL;
ALTER TABLE public.appointments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.appointments FROM anon, authenticated;

ALTER TABLE public.organization_members ADD COLUMN IF NOT EXISTS sees_clients boolean;
ALTER TABLE public.organization_members ADD COLUMN IF NOT EXISTS discipline text;
ALTER TABLE public.organization_members
  DROP CONSTRAINT IF EXISTS organization_members_discipline_length;
ALTER TABLE public.organization_members
  ADD CONSTRAINT organization_members_discipline_length CHECK (discipline IS NULL OR char_length(discipline) <= 60);

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS uses_support_workers boolean NOT NULL DEFAULT true;
