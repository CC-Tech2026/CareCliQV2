-- 282: each provider's own list of services.
--
-- Providers differ and grow (one does counselling and functional capacity
-- assessments today, adds physiotherapy next year), so the services an
-- appointment can be booked for are set by each organisation's director
-- rather than fixed in the app.
--
--   organization_services: name, usual length, how it's usually delivered
--     and funded, NDIS and Medicare item numbers, price. Archived, never
--     deleted, so past appointments keep pointing at what was booked.
--     `kind` maps each service onto the built-in appointment types
--     (appointments.service_type) for reports that group across providers.
--   appointments.service_id / service_name: the service booked, and its
--     name at the time, so renaming or archiving a service later doesn't
--     rewrite history.
--
-- Same shape as 281: no foreign key to organizations (its key column isn't
-- named the same on every database), RLS on, API-only access.

CREATE TABLE IF NOT EXISTS public.organization_services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'session' CHECK (kind IN (
    'session', 'initial_assessment', 'pbs_session', 'counselling',
    'assessment', 'report_writing', 'supervision', 'group', 'support_coordination', 'other'
  )),
  default_minutes integer NOT NULL DEFAULT 60,
  delivery_mode text CHECK (delivery_mode IS NULL OR delivery_mode IN ('clinic', 'telehealth', 'home', 'community')),
  funding_source text CHECK (funding_source IS NULL OR funding_source IN ('ndis', 'medicare', 'private', 'organisation')),
  ndis_item_number text,
  medicare_item_number text,
  price_cents integer,
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_services_name_length CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT organization_services_minutes CHECK (default_minutes BETWEEN 5 AND 600),
  CONSTRAINT organization_services_price CHECK (price_cents IS NULL OR price_cents >= 0),
  CONSTRAINT organization_services_ndis_item CHECK (ndis_item_number IS NULL OR char_length(ndis_item_number) <= 40),
  CONSTRAINT organization_services_medicare_item CHECK (medicare_item_number IS NULL OR char_length(medicare_item_number) <= 20)
);

-- One active service per name in each organisation (an archived one can be
-- re-added under the same name).
CREATE UNIQUE INDEX IF NOT EXISTS organization_services_org_name_active
  ON public.organization_services (organization_id, lower(btrim(name)))
  WHERE is_active;
CREATE INDEX IF NOT EXISTS organization_services_org_idx
  ON public.organization_services (organization_id, is_active, sort_order);

ALTER TABLE public.organization_services ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organization_services FROM anon, authenticated;

ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS service_id uuid REFERENCES public.organization_services(id) ON DELETE SET NULL;
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS service_name text;
CREATE INDEX IF NOT EXISTS appointments_service_idx
  ON public.appointments (service_id)
  WHERE service_id IS NOT NULL;
