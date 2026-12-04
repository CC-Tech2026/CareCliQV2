-- 284: room for encrypted contact details.
--
-- Participants' contact details (date of birth, email, phone, address) are
-- encrypted by the API before they're saved (services/field_encryption.py),
-- and so are the copies each shift keeps. An encrypted value is longer text,
-- so each of those columns that is a date or a length-limited varchar becomes
-- plain text. Dates keep their ISO form (YYYY-MM-DD), which is what the API
-- has always returned for them; other values are unchanged.
--
-- pii_dates_are_text() lets an API tell whether this has run (the dev API
-- shares the database without running migrations): until it exists, dates of
-- birth are saved as they were. Service role only.

DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT c.table_name, c.column_name, c.data_type
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND (c.table_name, c.column_name) IN (
        ('participants', 'date_of_birth'), ('participants', 'email'),
        ('participants', 'phone'), ('participants', 'address'),
        ('shifts', 'participant_dob'), ('shifts', 'participant_address'),
        ('shifts', 'participant_phone'))
      AND c.data_type IN ('date', 'character varying', 'character')
  LOOP
    IF target.data_type = 'date' THEN
      EXECUTE format(
        'ALTER TABLE public.%I ALTER COLUMN %I TYPE text USING to_char(%I, ''YYYY-MM-DD'')',
        target.table_name, target.column_name, target.column_name);
    ELSE
      EXECUTE format(
        'ALTER TABLE public.%I ALTER COLUMN %I TYPE text',
        target.table_name, target.column_name);
    END IF;
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.pii_dates_are_text() RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$ SELECT true $$;

REVOKE ALL ON FUNCTION public.pii_dates_are_text() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pii_dates_are_text() TO service_role;
