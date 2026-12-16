import { NextResponse } from "next/server";
import { createServerSideClient } from "@/lib/supabase/server";
import { publicOrigin, safeNextPath } from "@/lib/server/authCallbackTarget";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const origin = publicOrigin(request.url);
  const code = searchParams.get("code");
  const next = safeNextPath(searchParams.get("next"), origin);

  if (code) {
    const supabase = await createServerSideClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      return NextResponse.redirect(`${origin}${next}`);
    }
  }

  return NextResponse.redirect(`${origin}/verify?error=auth-code-error`);
}
