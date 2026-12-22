-- 20261222121000_guest_start_limits.sql (DT-20261222-S4, B1+B2). Additive only.
-- Stores a one-way hash of the caller address (never the address), kept about 25 hours: the rolling 24 hour window plus one hour.
-- Pruning runs inside admit_guest_event on every call (the delete below), so rows older than 25 hours go at the next guest request. If no guest request arrives at all, the last rows stay until one does:
-- they hold only hashes, and nothing reads them but admit_guest_event.
CREATE TABLE IF NOT EXISTS public.guest_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('start', 'turn')),
  ip_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guest_events_ip_idx ON public.guest_events (kind, ip_hash, created_at);
CREATE INDEX IF NOT EXISTS guest_events_kind_idx ON public.guest_events (kind, created_at);
ALTER TABLE public.guest_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guest_events FROM PUBLIC, anon, authenticated;

-- Atomic admit: per-address and global limits over a rolling 24 h, decided under one advisory lock, recorded only when allowed.
CREATE OR REPLACE FUNCTION public.admit_guest_event(
  p_kind TEXT,
  p_ip_hash TEXT,
  p_ip_limit INTEGER,
  p_global_limit INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ip_count INTEGER;
  v_global_count INTEGER;
BEGIN
  IF p_kind NOT IN ('start', 'turn')
     OR p_ip_hash IS NULL OR length(p_ip_hash) < 16
     OR p_ip_limit IS NULL OR p_ip_limit < 0
     OR p_global_limit IS NULL OR p_global_limit < 0 THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'bad_input');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('guest_event_lock'));
  DELETE FROM public.guest_events WHERE created_at < now() - interval '25 hours';

  SELECT count(*) INTO v_ip_count FROM public.guest_events
   WHERE kind = p_kind AND ip_hash = p_ip_hash AND created_at >= now() - interval '24 hours';
  IF v_ip_count >= p_ip_limit THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'ip', 'count', v_ip_count);
  END IF;

  SELECT count(*) INTO v_global_count FROM public.guest_events
   WHERE kind = p_kind AND created_at >= now() - interval '24 hours';
  IF v_global_count >= p_global_limit THEN
    RETURN jsonb_build_object('allowed', false, 'reason', 'global', 'count', v_global_count);
  END IF;

  INSERT INTO public.guest_events (kind, ip_hash) VALUES (p_kind, p_ip_hash);
  RETURN jsonb_build_object('allowed', true, 'ip_count', v_ip_count + 1, 'global_count', v_global_count + 1);
END;
$$;

-- Guest-only LLM spend for the UTC day. Guest turns are written to llm_usage with user_id NULL (the column is nullable,
-- supabase/migrations/20261012122004_tables_and_indexes.sql:224) and reason 'guest_<reason>': no FK to auth.users, so a guest account can still be deleted
-- (sign-up migration, watchdog purge) and a guest whose account could not be created is still counted.
CREATE OR REPLACE FUNCTION public.guest_llm_spend_today()
RETURNS NUMERIC
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(SUM(cost_usd), 0)
    FROM public.llm_usage
   WHERE user_id IS NULL
     AND reason LIKE 'guest\_%' ESCAPE '\'
     AND created_at >= (date_trunc('day', now() AT TIME ZONE 'utc') AT TIME ZONE 'utc');
$$;

REVOKE EXECUTE ON FUNCTION public.admit_guest_event(TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admit_guest_event(TEXT, TEXT, INTEGER, INTEGER) TO service_role;
REVOKE EXECUTE ON FUNCTION public.guest_llm_spend_today() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.guest_llm_spend_today() TO service_role;
