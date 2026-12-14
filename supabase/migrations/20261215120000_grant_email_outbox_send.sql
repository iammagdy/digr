-- DT-20261214-welcome-grant-admin W4a (PLAN-W-v1 W4a §1-§8 + PLAN-W-v2 P1-1, P1-3, P1-4, P2-1, P2-2, P2-3, P2-4):
-- sending the grant e-mails from public.grant_email_outbox, and the gift e-mail REPLACING the welcome e-mail.
-- - welcome_email_log.grant_ref: NULL = claimed by the welcome sender (Edge Function), set = claimed by that gift e-mail.
-- - grant_email_deliverable / grant_email_replaces_welcome: internal, never raise (an error = false = the welcome is sent).
-- - send_welcome_email() = byte copy of 20261013170000_welcome_email_on_confirm.sql plus ONE marked block (-- W4a) in its
--   own nested handler, right after the welcome_email_log exists-check. The trigger is renamed zz_… so it runs AFTER
--   on_email_confirmed_signup_bonus and sees the gift's outbox row.
-- - grant_email_outbox_claim / grant_email_outbox_finish: the sender's queue API (service_role only). The claim returns no
--   address. A welcome_gift row is sent only if it owns the welcome claim, or the welcome went out >= 10 minutes before the
--   gift was queued (P1-1); never compared with now().
-- - admin_grant_email_resend: admin check first (P2-1), one request id = one action, 24 h on greatest(sent_at, last_resend_at).
-- - Nothing here sends an e-mail by itself: grant_emails_mode stays 'test_only' with an EMPTY allow-list (W2a).
-- - Fully idempotent. Needs public.welcome_email_log (20261013170000); the first statement fails loudly without it.
-- Applied by the CTO on prod after a snapshot (GATES.md Before checks), before the merge. Rollback = handoff rollback.sql.

-- §1
ALTER TABLE public.welcome_email_log ADD COLUMN IF NOT EXISTS grant_ref text;

-- §2 (P1-3, P2-2) Never raises. Mode read with value #>> '{}'; missing or unknown = off. Allow-list used only when it is a JSON array.
CREATE OR REPLACE FUNCTION public.grant_email_deliverable(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_email text;
  v_mode text;
  v_list jsonb;
BEGIN
  SELECT lower(btrim(coalesce(u.email, ''))) INTO v_email FROM auth.users u WHERE u.id = p_user_id;
  IF v_email IS NULL OR v_email = '' OR v_email ~ '^guest_[0-9a-f]{32}@diger\.tech$' OR v_email LIKE '%@diger.tech' THEN
    RETURN false;
  END IF;
  SELECT s.value #>> '{}' INTO v_mode FROM public.settings_private s WHERE s.key = 'grant_emails_mode';
  IF v_mode = 'on' THEN
    RETURN true;
  END IF;
  IF v_mode IS DISTINCT FROM 'test_only' THEN
    RETURN false;
  END IF;
  SELECT s.value INTO v_list FROM public.settings_private s WHERE s.key = 'grant_emails_test_allowlist';
  IF v_list IS NULL OR jsonb_typeof(v_list) <> 'array' THEN
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM jsonb_array_elements(v_list) a(e) WHERE jsonb_typeof(a.e) = 'string' AND lower(btrim(a.e #>> '{}')) = v_email);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.grant_email_deliverable(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- §3 (P1-3) Never raises: an error means the welcome is sent (the safe side).
CREATE OR REPLACE FUNCTION public.grant_email_replaces_welcome(p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.grant_email_outbox o WHERE o.user_id = p_user_id AND o.kind = 'welcome_gift')
         AND public.grant_email_deliverable(p_user_id);
EXCEPTION WHEN OTHERS THEN
  RETURN false;
END;
$$;
REVOKE ALL ON FUNCTION public.grant_email_replaces_welcome(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- §4 Byte copy of 20261013170000 + the W4a block (P1-3). Same privileges as there.
create or replace function public.send_welcome_email()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_key text;
begin
  -- The whole body is guarded: nothing in here may ever stop the auth.users write.
  begin
    -- Only on the confirmation transition (INSERT confirmed, or UPDATE null -> set).
    if new.email_confirmed_at is null then
      return new;
    end if;
    if tg_op = 'UPDATE' then
      if old.email_confirmed_at is not null then
        return new;
      end if;
    end if;
    if coalesce(new.email, '') = '' then
      return new;
    end if;
    -- already welcomed once (a reset and a second confirmation must not send a second one)
    if exists (select 1 from public.welcome_email_log where user_id = new.id) then
      return new;
    end if;
    -- W4a: the gift e-mail replaces the welcome for a user whose gift row is queued and deliverable.
    begin
      if public.grant_email_replaces_welcome(new.id) then
        return new;
      end if;
    exception when others then
      null;                       -- W4a: any error here falls through to the welcome send
    end;

    select decrypted_secret into v_key
    from vault.decrypted_secrets
    where name = 'send-email-welcome-key';

    if v_key is null or v_key = '' then
      return new;
    end if;

    perform net.http_post(
      url := 'https://pfinlfaqwnytesedchik.supabase.co/functions/v1/send-email',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-welcome-key', v_key
      ),
      body := jsonb_build_object('welcomeUserId', new.id)
    );
  exception when others then
    -- Never break auth: email failures are silent here.
    return new;
  end;

  return new;
end;
$$;

revoke execute on function public.send_welcome_email() from public, anon, authenticated;
grant execute on function public.send_welcome_email() to service_role;

-- §5 Trigger order: 'zz_…' sorts after 'on_email_confirmed_signup_bonus', so the gift (and its outbox row) is visible here.
drop trigger if exists on_email_confirmed_send_welcome on auth.users;
drop trigger if exists zz_on_email_confirmed_send_welcome on auth.users;
create trigger zz_on_email_confirmed_send_welcome
after insert or update of email_confirmed_at on auth.users
for each row
when (new.email_confirmed_at is not null)
execute function public.send_welcome_email();

-- §6 The sender's claim. Order per row: unknown-exhausted (P2-4), no address, guest/internal (P2-2), not deliverable (held),
-- the welcome claim with the 10-minute rule (P1-1), then 'sending'. Returns no address; the TS sender resolves it.
CREATE OR REPLACE FUNCTION public.grant_email_outbox_claim(p_limit integer DEFAULT 20)
RETURNS TABLE(outbox_id bigint, grant_ref text, user_id uuid, kind text, points numeric, idempotency_key text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
#variable_conflict use_column
DECLARE
  v_mode text;
  r public.grant_email_outbox%ROWTYPE;
  v_email text;
  v_wref text;
  v_wsent timestamptz;
  v_points numeric;
BEGIN
  SELECT s.value #>> '{}' INTO v_mode FROM public.settings_private s WHERE s.key = 'grant_emails_mode';
  IF v_mode IS NULL OR v_mode NOT IN ('test_only', 'on') THEN
    RETURN;
  END IF;
  FOR r IN
    SELECT o.* FROM public.grant_email_outbox o
    WHERE o.status = 'pending' OR (o.status = 'sending' AND o.claimed_at < now() - interval '15 minutes')
    ORDER BY o.id
    LIMIT least(greatest(coalesce(p_limit, 20), 1), 50)
    FOR UPDATE SKIP LOCKED
  LOOP
    -- P2-4: an unknown outcome is re-claimed at most until 5 attempts.
    IF r.status = 'sending' AND r.attempts >= 5 THEN
      UPDATE public.grant_email_outbox o SET status = 'failed', status_reason = 'unknown_exhausted' WHERE o.id = r.id;
      CONTINUE;
    END IF;
    v_email := NULL;
    SELECT lower(btrim(coalesce(u.email, ''))) INTO v_email FROM auth.users u WHERE u.id = r.user_id;
    IF v_email IS NULL OR v_email = '' THEN
      UPDATE public.grant_email_outbox o SET status = 'skipped', status_reason = 'no_address' WHERE o.id = r.id;
      CONTINUE;
    END IF;
    -- P2-2: never held, never sent.
    IF v_email ~ '^guest_[0-9a-f]{32}@diger\.tech$' OR v_email LIKE '%@diger.tech' THEN
      UPDATE public.grant_email_outbox o SET status = 'skipped', status_reason = 'guest_or_internal' WHERE o.id = r.id;
      CONTINUE;
    END IF;
    IF NOT public.grant_email_deliverable(r.user_id) THEN
      UPDATE public.grant_email_outbox o SET status = 'held_test_only', status_reason = 'mode_test_only' WHERE o.id = r.id;
      CONTINUE;
    END IF;
    -- P1-1 (Q2): one e-mail around sign-up; the window is gift time vs welcome claim time, never now().
    IF r.kind = 'welcome_gift' AND r.resend_count = 0 THEN
      INSERT INTO public.welcome_email_log (user_id, grant_ref) VALUES (r.user_id, r.grant_ref) ON CONFLICT (user_id) DO NOTHING;
      SELECT w.grant_ref, w.sent_at INTO v_wref, v_wsent FROM public.welcome_email_log w WHERE w.user_id = r.user_id;
      IF v_wref = r.grant_ref THEN
        NULL;
      ELSIF v_wref IS NULL AND r.created_at - v_wsent >= interval '10 minutes' THEN
        NULL;
      ELSE
        UPDATE public.grant_email_outbox o SET status = 'skipped', status_reason = 'welcome_race_10min' WHERE o.id = r.id;
        CONTINUE;
      END IF;
    END IF;
    UPDATE public.grant_email_outbox o SET status = 'sending', attempts = o.attempts + 1, claimed_at = now() WHERE o.id = r.id;
    v_points := NULL;
    SELECT l.delta INTO v_points FROM public.credit_ledger l WHERE l.id = r.grant_ref;
    outbox_id := r.id;
    grant_ref := r.grant_ref;
    user_id := r.user_id;
    kind := r.kind;
    points := v_points;
    idempotency_key := 'grant-' || r.grant_ref || '-' || r.resend_count::text;
    RETURN NEXT;
  END LOOP;
  RETURN;
END;
$$;
REVOKE ALL ON FUNCTION public.grant_email_outbox_claim(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_email_outbox_claim(integer) TO service_role;

-- §7 Only from 'sending'. 'unknown' leaves the row as it is: re-claimed after 15 min with the SAME idempotency key.
CREATE OR REPLACE FUNCTION public.grant_email_outbox_finish(p_outbox_id bigint, p_outcome text, p_provider_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  r public.grant_email_outbox%ROWTYPE;
  v_status text;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('sent', 'rejected', 'unknown') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_outcome');
  END IF;
  SELECT * INTO r FROM public.grant_email_outbox o WHERE o.id = p_outbox_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF r.status <> 'sending' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_sending', 'status', r.status);
  END IF;
  IF p_outcome = 'sent' THEN
    UPDATE public.grant_email_outbox o SET status = 'sent', sent_at = now(), provider_id = p_provider_id WHERE o.id = r.id;
    v_status := 'sent';
  ELSIF p_outcome = 'rejected' THEN
    v_status := CASE WHEN r.attempts >= 3 THEN 'failed' ELSE 'pending' END;
    UPDATE public.grant_email_outbox o SET status = v_status, status_reason = 'rejected' WHERE o.id = r.id;
  ELSE
    v_status := 'sending';
  END IF;
  RETURN jsonb_build_object('ok', true, 'status', v_status);
END;
$$;
REVOKE ALL ON FUNCTION public.grant_email_outbox_finish(bigint, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_email_outbox_finish(bigint, text, text) TO service_role;

-- §8 Admin resend (UI-SPEC 3.4). resend_count > 0 skips the welcome claim: an explicit admin resend may follow a welcome.
CREATE OR REPLACE FUNCTION public.admin_grant_email_resend(p_admin_id uuid, p_outbox_id bigint, p_request_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_role text;
  v_audit public.admin_grant_audit%ROWTYPE;
  r public.grant_email_outbox%ROWTYPE;
  v jsonb;
BEGIN
  -- Admin first (PLAN-W-v2 P2-1): nothing is locked, read or replayed for a non-admin.
  SELECT raw_app_meta_data ->> 'role' INTO v_role FROM auth.users WHERE id = p_admin_id;
  IF p_admin_id IS NULL OR v_role IS DISTINCT FROM 'admin' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_admin');
  END IF;
  IF p_request_id IS NULL OR p_request_id !~ '^[A-Za-z0-9_-]{8,64}$' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'bad_request_id');
  END IF;
  IF p_outbox_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  -- One request id = one action, across every admin function.
  PERFORM pg_advisory_xact_lock(hashtextextended('admin_req:' || p_request_id, 0));
  SELECT * INTO v_audit FROM public.admin_grant_audit WHERE request_id = p_request_id;
  IF FOUND THEN
    IF v_audit.action = 'email_resend' AND v_audit.admin_id = p_admin_id AND v_audit.result ->> 'outbox_id' = p_outbox_id::text THEN
      RETURN v_audit.result || jsonb_build_object('replay', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'reason', 'request_id_conflict');
  END IF;
  SELECT * INTO r FROM public.grant_email_outbox o WHERE o.id = p_outbox_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_found');
  END IF;
  IF r.status NOT IN ('sent', 'failed', 'held_test_only', 'skipped') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'not_resendable', 'status', r.status);
  END IF;
  -- P2-3: NULLs ignored.
  IF greatest(r.sent_at, r.last_resend_at) > now() - interval '24 hours' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'resend_too_soon');
  END IF;
  UPDATE public.grant_email_outbox o
  SET status = 'pending', resend_count = o.resend_count + 1, attempts = 0, last_resend_at = now(), status_reason = 'admin_resend'
  WHERE o.id = r.id;
  v := jsonb_build_object('ok', true, 'reason', 'queued', 'outbox_id', r.id);
  INSERT INTO public.admin_grant_audit (request_id, action, admin_id, user_id, points, reason_code, ledger_id, result)
  VALUES (p_request_id, 'email_resend', p_admin_id, r.user_id, NULL, 'resend', r.grant_ref, v);
  RETURN v;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_grant_email_resend(uuid, bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_grant_email_resend(uuid, bigint, text) TO service_role;
