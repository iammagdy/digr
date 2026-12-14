import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { W4A_BLOCK, W4A_MIGRATION, WELCOME_MIGRATION, welcomeBody } from "./sql/helpers/grantEmailScenarios";

/**
 * DT-20261214-welcome-grant-admin W4a, static checks that run without PostgreSQL (the PG proof is
 * tests/sql/grant-email-outbox.local-pg.test.ts): send_welcome_email is the 20261013170000 body plus exactly the W4a block,
 * the trigger is renamed, the file fails loudly without welcome_email_log, and it holds no secret value.
 */
const ROOT = path.resolve(__dirname, "..");
const w4a = readFileSync(path.join(ROOT, W4A_MIGRATION), "utf8");
const old = readFileSync(path.join(ROOT, WELCOME_MIGRATION), "utf8");

describe("W4a migration 20261215120000_grant_email_outbox_send.sql", () => {
  it("send_welcome_email = the 20261013170000 body plus exactly the W4a block, right after the welcome_email_log check", () => {
    const body = welcomeBody(w4a);
    expect(body.split(W4A_BLOCK).length).toBe(2);
    expect(body.replace(W4A_BLOCK, "")).toBe(welcomeBody(old));
    expect(body).toContain("    if exists (select 1 from public.welcome_email_log where user_id = new.id) then\n      return new;\n    end if;\n" + W4A_BLOCK);
  });

  it("the function header, privileges and trigger match the old file; only the trigger name changes", () => {
    const head = (t: string) => t.slice(t.indexOf("create or replace function public.send_welcome_email()"), t.indexOf("as $$", t.indexOf("create or replace function public.send_welcome_email()")));
    expect(head(w4a)).toBe(head(old));
    expect(w4a).toContain("revoke execute on function public.send_welcome_email() from public, anon, authenticated;\ngrant execute on function public.send_welcome_email() to service_role;\n");
    expect(w4a).toContain("drop trigger if exists on_email_confirmed_send_welcome on auth.users;\n");
    expect(w4a).toContain("create trigger zz_on_email_confirmed_send_welcome\nafter insert or update of email_confirmed_at on auth.users\nfor each row\nwhen (new.email_confirmed_at is not null)\nexecute function public.send_welcome_email();");
    expect(w4a).not.toMatch(/create trigger on_email_confirmed_send_welcome/);
    expect("zz_on_email_confirmed_send_welcome" > "on_email_confirmed_signup_bonus").toBe(true);
  });

  it("the first statement needs welcome_email_log (no silent re-create), and the file holds no secret value", () => {
    const sql = w4a.split("\n").filter((l) => !l.startsWith("--") && l.trim() !== "");
    expect(sql[0]).toBe("ALTER TABLE public.welcome_email_log ADD COLUMN IF NOT EXISTS grant_ref text;");
    expect(w4a).not.toMatch(/create table[^;]*welcome_email_log/i);
    expect(w4a).not.toMatch(/create extension/i);
    expect(w4a).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}|service_role_key|sk_live|re_[A-Za-z0-9]{16,}/);
    expect(w4a).not.toMatch(/grant_emails_mode'[^;]*'on'/);
    expect(w4a).not.toMatch(/(INSERT INTO|UPDATE) public\.settings_private/i);
  });

  it("the old migration file is untouched by W4a (T4.9 guards its text)", () => {
    expect(old).toContain("create trigger on_email_confirmed_send_welcome\n");
    expect(old).not.toContain("W4a");
  });
});
