-- 283: two-factor guessing limit and "code already used" record, kept in the
-- database so they hold across every API machine (they were per machine).
--
--   users.mfa_failed_attempts / mfa_failed_since: wrong codes in the current
--     10-minute window.
--   users.mfa_locked_until: the code step is refused until then.
--   users.mfa_last_totp_step: the newest authenticator time step accepted, so
--     a code can't be used twice.
--
-- Both functions do their check and update in one statement, so parallel
-- guesses can't slip past the limit. Only the API (service role) may call
-- them.

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS mfa_failed_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS mfa_failed_since timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS mfa_locked_until timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS mfa_last_totp_step bigint;

-- A wrong code. Returns when the code step unlocks, or NULL if it isn't locked.
CREATE OR REPLACE FUNCTION public.mfa_record_failure(
  p_user_id uuid,
  p_max_failures integer DEFAULT 5,
  p_window_seconds integer DEFAULT 600
) RETURNS timestamptz
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_locked timestamptz;
BEGIN
  UPDATE public.users u SET
    mfa_failed_attempts = CASE
      WHEN u.mfa_failed_since IS NULL OR u.mfa_failed_since < now() - make_interval(secs => p_window_seconds)
      THEN 1 ELSE u.mfa_failed_attempts + 1 END,
    mfa_failed_since = CASE
      WHEN u.mfa_failed_since IS NULL OR u.mfa_failed_since < now() - make_interval(secs => p_window_seconds)
      THEN now() ELSE u.mfa_failed_since END
  WHERE u.id = p_user_id;

  UPDATE public.users u SET mfa_locked_until = now() + make_interval(secs => p_window_seconds)
  WHERE u.id = p_user_id AND u.mfa_failed_attempts >= p_max_failures
  RETURNING u.mfa_locked_until INTO v_locked;

  RETURN v_locked;
END;
$$;

-- A right code: clear the count and any lock.
CREATE OR REPLACE FUNCTION public.mfa_record_success(p_user_id uuid) RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  UPDATE public.users
  SET mfa_failed_attempts = 0, mfa_failed_since = NULL, mfa_locked_until = NULL
  WHERE id = p_user_id;
$$;

-- Claim an authenticator time step. True only the first time (a newer step
-- than any accepted before), so the same code can't sign in twice.
CREATE OR REPLACE FUNCTION public.mfa_claim_totp_step(p_user_id uuid, p_step bigint) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
BEGIN
  UPDATE public.users SET mfa_last_totp_step = p_step
  WHERE id = p_user_id AND coalesce(mfa_last_totp_step, -1) < p_step
  RETURNING id INTO v_id;
  RETURN v_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.mfa_record_failure(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mfa_record_success(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mfa_claim_totp_step(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mfa_record_failure(uuid, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.mfa_record_success(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.mfa_claim_totp_step(uuid, bigint) TO service_role;
