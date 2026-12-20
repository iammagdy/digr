import type { Metadata } from "next";
import ContactForm from "./ContactForm";
import { loadSupportSettings } from "@/lib/server/supportSettings";
import { createAdminClient, createServerSideClient } from "@/lib/supabase/server";
import { getAuthAccount } from "@/lib/server/authAccount";
import { loadCustomerMission } from "@/lib/agentMission/customerActions";
import { MISSION_TABLE } from "@/lib/agentMission/constants";
import { ADDON_MARKER_COLUMN, hasAddonMarker } from "@/lib/agentMission/addonMarker";
import { missionSupportMessageAr } from "@/lib/supportContact";
import { pageMetadata } from "@/lib/pageMetadata";

export const metadata: Metadata = pageMetadata("/contact", { title: "تواصل معنا", description: "اكتب لنا مشكلتك أو سؤالك وسنرد عليك على بريدك الإلكتروني." });
// The contact details come from the admin settings on every request, so the first paint already has them.
export const dynamic = "force-dynamic";

const MISSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export default async function ContactPage({ searchParams }: { searchParams?: Promise<{ mission?: string }> }) {
  const settings = await loadSupportSettings();
  const params = searchParams ? await searchParams : {};

  let user: { id: string; email?: string | null } | null = null;
  try {
    const supabase = await createServerSideClient();
    const { data } = await supabase.auth.getUser();
    user = data?.user ?? null;
  } catch {
    user = null;
  }

  if (!user) {
    return <ContactForm initialSettings={settings} />;
  }

  let name = "";
  let email = "";
  let admin: ReturnType<typeof createAdminClient>;
  try {
    admin = createAdminClient();
    const account = await getAuthAccount(admin, user.id);
    name = account.name || "";
    email = account.email || user.email || "";
  } catch {
    return <ContactForm initialSettings={settings} />;
  }

  const rawMission = typeof params?.mission === "string" ? params.mission.trim() : "";
  const missionId = MISSION_ID_PATTERN.test(rawMission) ? rawMission : "";
  if (!missionId) {
    return <ContactForm initialSettings={settings} initial={{ name, email, fromMission: false }} />;
  }

  try {
    const loaded = await loadCustomerMission(admin, { id: missionId, userId: user.id });
    if (!loaded.ok) {
      return <ContactForm initialSettings={settings} initial={{ name, email, fromMission: false }} />;
    }

    let dateAr = "";
    try {
      const { data: dateRow } = await admin
        .from(MISSION_TABLE)
        .select(`created_at,${ADDON_MARKER_COLUMN}`)
        .eq("id", missionId)
        .eq("user_id", user.id)
        .maybeSingle();
      if (dateRow && !hasAddonMarker(dateRow) && dateRow.created_at) {
        const parsed = new Date(String(dateRow.created_at));
        if (!Number.isNaN(parsed.getTime())) {
          dateAr = parsed.toLocaleDateString("ar-EG", {
            day: "numeric",
            month: "long",
            year: "numeric",
            timeZone: "Africa/Cairo",
          });
        }
      }
    } catch {
      dateAr = "";
    }

    const sawAr = loaded.view.endLineAr ?? loaded.view.resultSummaryAr ?? loaded.view.currentLineAr ?? undefined;

    const message = missionSupportMessageAr({
      requestText: loaded.requestText,
      sawAr,
      dateAr: dateAr || undefined,
      phase: loaded.view.phase,
    });

    return (
      <ContactForm
        initialSettings={settings}
        initial={{ name, email, message, fromMission: true }}
      />
    );
  } catch {
    return <ContactForm initialSettings={settings} initial={{ name, email, fromMission: false }} />;
  }
}
