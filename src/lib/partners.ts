import { client, supabaseEnabled } from "./store";

/*
 * Partner portal data layer. All access is enforced at the database level by
 * row-level security (upgrade-005): partners only ever see their own rows;
 * the team sees everything. These helpers are thin wrappers over Supabase.
 */

export interface Partner {
  id: string;
  email: string;
  name: string;
  company?: string;
  phone?: string;
  fee_terms?: string;
  is_active?: boolean;
  created_at?: string;
}

export type IntroKind = "investor" | "fund_manager";
export type IntroStatus = "Submitted" | "In progress" | "Met" | "Converted" | "Declined";
export type FeeStatus = "Pending" | "Agreed" | "Invoiced" | "Paid" | "N/A";

export interface PartnerIntro {
  id?: number;
  partner_id: string;
  kind: IntroKind;
  name: string;
  contact_email?: string;
  contact_note?: string;
  firm_id?: string | null;
  status: IntroStatus;
  fee_amount?: number | null;
  fee_status: FeeStatus;
  team_note?: string;
  created_at?: string;
  updated_at?: string;
  // joined for the team view
  partners?: { name: string } | null;
}

export type EventStatus = "planned" | "completed" | "cancelled";
export type Currency = "AUD" | "SGD";

export interface PartnerEvent {
  id?: number;
  partner_id: string;
  title: string;
  event_date?: string;
  kind?: string;
  location?: string;
  notes?: string;
  created_at?: string;
  partners?: { name: string } | null;
  // Fund reference (upgrade 006) — a linked firm from this CRM's own firms
  // table, or freetext for a fund not yet in the CRM. Never both required.
  firm_id?: string | null;
  fund_name_freetext?: string | null;
  // Budget the partner is allocated to run the event (informational — not
  // a fee owed to them).
  budget_allocated_cents?: number | null;
  budget_currency?: Currency;
  status?: EventStatus;
  // Gates the S$500 hosting fee — it covers hosting AND follow-up, so it's
  // only payable once this is set.
  follow_up_completed_at?: string | null;
  hosting_fee_amount_cents?: number | null;
  hosting_fee_currency?: Currency;
  hosting_fee_status?: FeeStatus;
}

export type InvestorSource = "nest_sourced" | "partner_sourced";

export interface PartnerEventAttendee {
  id?: number;
  event_id: number;
  name: string;
  email?: string | null;
  // Team-set only — RLS refuses a partner insert/update that touches any of
  // these (see upgrade-006-event-fees.sql).
  is_qualified_investor: boolean;
  investor_source?: InvestorSource | null;
  attendee_fee_amount_cents?: number | null;
  attendee_fee_currency?: Currency;
  attendee_fee_status?: FeeStatus;
  success_fee_pct?: number | null;
  success_fee_amount_cents?: number | null;
  success_fee_currency?: Currency;
  success_fee_status?: FeeStatus;
  created_by?: string | null;
  created_at?: string;
}

/* ---------- current partner (portal side) ---------- */

export async function loadMyPartner(email: string): Promise<Partner | null> {
  if (!supabaseEnabled) return null;
  const { data, error } = await client()
    .from("partners")
    .select("*")
    .ilike("email", email)
    .maybeSingle();
  if (error) return null;
  return (data as Partner) ?? null;
}

/* ---------- partners (team side) ---------- */

export async function loadPartners(): Promise<Partner[]> {
  if (!supabaseEnabled) return [];
  const { data, error } = await client().from("partners").select("*").order("name");
  if (error) return [];
  return (data ?? []) as Partner[];
}

// Invite the partner to set up their own Supabase Auth login via the
// server-side worker (team-only, uses the service key that never touches
// the browser). No password is generated here — Supabase emails the
// partner a link, they land signed in, and the app prompts them to choose
// their own password (see App.tsx's needs_password gate).
export async function invitePartnerLogin(email: string): Promise<void> {
  const { data } = await client().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Not signed in.");
  const res = await fetch("/__admin/invite-partner", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ email }),
  });
  const j = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(j.error || "Could not send invite.");
}

export async function savePartner(p: Partial<Partner> & { email: string; name: string }): Promise<void> {
  const row = {
    email: p.email,
    name: p.name,
    company: p.company ?? null,
    phone: p.phone ?? null,
    fee_terms: p.fee_terms ?? null,
    is_active: p.is_active ?? true,
  };
  const q = client().from("partners");
  const { error } = p.id ? await q.update(row).eq("id", p.id) : await q.insert(row);
  if (error) throw new Error(`Save partner failed: ${error.message}`);
}

/* ---------- introductions ---------- */

// Partner side: only their own rows come back (RLS). Team side: all, with the
// partner name joined.
export async function loadIntros(forTeam: boolean): Promise<PartnerIntro[]> {
  if (!supabaseEnabled) return [];
  const sel = forTeam ? "*, partners(name)" : "*";
  const { data, error } = await client()
    .from("partner_intros")
    .select(sel)
    .order("created_at", { ascending: false });
  if (error) return [];
  return (data ?? []) as unknown as PartnerIntro[];
}

export async function submitIntro(
  intro: Pick<PartnerIntro, "partner_id" | "kind" | "name" | "contact_email" | "contact_note">,
): Promise<void> {
  const { error } = await client().from("partner_intros").insert({
    partner_id: intro.partner_id,
    kind: intro.kind,
    name: intro.name,
    contact_email: intro.contact_email ?? null,
    contact_note: intro.contact_note ?? null,
    status: "Submitted",
  });
  if (error) throw new Error(`Submit failed: ${error.message}`);
}

// Team-only: update status / fees / link firm / note.
export async function updateIntro(intro: PartnerIntro): Promise<void> {
  const { error } = await client()
    .from("partner_intros")
    .update({
      status: intro.status,
      fee_amount: intro.fee_amount ?? null,
      fee_status: intro.fee_status,
      firm_id: intro.firm_id ?? null,
      team_note: intro.team_note ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", intro.id);
  if (error) throw new Error(`Update failed: ${error.message}`);
}

/* ---------- events ---------- */

export async function loadPartnerEvents(forTeam: boolean): Promise<PartnerEvent[]> {
  if (!supabaseEnabled) return [];
  const sel = forTeam ? "*, partners(name)" : "*";
  const { data, error } = await client()
    .from("partner_events")
    .select(sel)
    .order("event_date", { ascending: false });
  if (error) return [];
  return (data ?? []) as unknown as PartnerEvent[];
}

export async function logPartnerEvent(
  ev: Pick<PartnerEvent, "partner_id" | "title" | "event_date" | "kind" | "location" | "notes"> &
    Partial<Pick<PartnerEvent, "firm_id" | "fund_name_freetext">>,
): Promise<void> {
  // firm_id/fund_name_freetext are fine for a partner to set (informational —
  // which fund the event is for). budget/status/hosting-fee are NOT sent
  // here at all — RLS's "partner logs events" check would refuse anything
  // but their column defaults, and the team sets those via updateEventDetails.
  const { error } = await client().from("partner_events").insert({
    partner_id: ev.partner_id,
    title: ev.title,
    event_date: ev.event_date || null,
    kind: ev.kind ?? null,
    location: ev.location ?? null,
    notes: ev.notes ?? null,
    firm_id: ev.firm_id ?? null,
    fund_name_freetext: ev.fund_name_freetext ?? null,
  });
  if (error) throw new Error(`Log event failed: ${error.message}`);
}

export async function deletePartnerEvent(id: number): Promise<void> {
  const { error } = await client().from("partner_events").delete().eq("id", id);
  if (error) throw new Error(`Delete failed: ${error.message}`);
}

// Team-only: budget, status, follow-up completion, hosting fee. RLS's
// "admin all events" policy is the actual enforcement point.
export async function updateEventDetails(
  event: Pick<PartnerEvent, "id"> &
    Partial<
      Pick<
        PartnerEvent,
        | "firm_id"
        | "fund_name_freetext"
        | "budget_allocated_cents"
        | "budget_currency"
        | "status"
        | "follow_up_completed_at"
        | "hosting_fee_amount_cents"
        | "hosting_fee_currency"
        | "hosting_fee_status"
      >
    >,
): Promise<void> {
  const { id, ...changes } = event;
  const { error } = await client().from("partner_events").update(changes).eq("id", id);
  if (error) throw new Error(`Update event failed: ${error.message}`);
}

/* ---------- event attendees ---------- */

export async function loadEventAttendees(eventId: number): Promise<PartnerEventAttendee[]> {
  if (!supabaseEnabled) return [];
  const { data, error } = await client()
    .from("partner_event_attendees")
    .select("*")
    .eq("event_id", eventId)
    .order("created_at", { ascending: true });
  if (error) return [];
  return (data ?? []) as PartnerEventAttendee[];
}

// Partner (or team) side: name/email only. RLS's "partner logs own
// attendees" check refuses anything else for a non-team caller.
export async function addEventAttendee(
  attendee: Pick<PartnerEventAttendee, "event_id" | "name" | "email">,
): Promise<void> {
  const { error } = await client().from("partner_event_attendees").insert({
    event_id: attendee.event_id,
    name: attendee.name,
    email: attendee.email ?? null,
  });
  if (error) throw new Error(`Add attendee failed: ${error.message}`);
}

// Team-only: qualification, investor source, attendee fee, success fee.
export async function updateEventAttendee(
  attendee: Pick<PartnerEventAttendee, "id"> &
    Partial<
      Pick<
        PartnerEventAttendee,
        | "is_qualified_investor"
        | "investor_source"
        | "attendee_fee_amount_cents"
        | "attendee_fee_currency"
        | "attendee_fee_status"
        | "success_fee_pct"
        | "success_fee_amount_cents"
        | "success_fee_currency"
        | "success_fee_status"
      >
    >,
): Promise<void> {
  const { id, ...changes } = attendee;
  const { error } = await client().from("partner_event_attendees").update(changes).eq("id", id);
  if (error) throw new Error(`Update attendee failed: ${error.message}`);
}

export async function deleteEventAttendee(id: number): Promise<void> {
  const { error } = await client().from("partner_event_attendees").delete().eq("id", id);
  if (error) throw new Error(`Delete attendee failed: ${error.message}`);
}

// Admin: create an introduction on a partner's behalf (allocate).
export async function adminAddIntro(
  intro: Pick<PartnerIntro, "partner_id" | "kind" | "name" | "contact_email" | "contact_note" | "status">,
): Promise<void> {
  const { error } = await client().from("partner_intros").insert({
    partner_id: intro.partner_id,
    kind: intro.kind,
    name: intro.name,
    contact_email: intro.contact_email ?? null,
    contact_note: intro.contact_note ?? null,
    status: intro.status,
  });
  if (error) throw new Error(`Add failed: ${error.message}`);
}

/* ---------- collateral ---------- */

export interface Collateral {
  id?: number;
  name: string;
  description?: string;
  path: string;
  size?: number;
  content_type?: string;
  partner_visible: boolean;
  uploaded_by?: string;
  created_at?: string;
}

export async function loadCollateral(): Promise<Collateral[]> {
  if (!supabaseEnabled) return [];
  const { data, error } = await client()
    .from("collateral")
    .select("*")
    .order("created_at", { ascending: false });
  if (error) return [];
  return (data ?? []) as Collateral[];
}

export async function uploadCollateral(
  file: File,
  meta: { name: string; description?: string; partner_visible: boolean; uploaded_by: string },
): Promise<void> {
  const prefix = meta.partner_visible ? "partner" : "internal";
  const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = `${prefix}/${Date.now()}-${safe}`;
  const up = await client().storage.from("collateral").upload(path, file, {
    contentType: file.type || undefined,
    upsert: false,
  });
  if (up.error) throw new Error(`Upload failed: ${up.error.message}`);
  const { error } = await client().from("collateral").insert({
    name: meta.name,
    description: meta.description ?? null,
    path,
    size: file.size,
    content_type: file.type || null,
    partner_visible: meta.partner_visible,
    uploaded_by: meta.uploaded_by,
  });
  if (error) throw new Error(`Save collateral failed: ${error.message}`);
}

export async function collateralUrl(path: string): Promise<string | null> {
  if (!supabaseEnabled) return null;
  const { data, error } = await client().storage.from("collateral").createSignedUrl(path, 3600);
  if (error) return null;
  return data.signedUrl;
}

export async function deleteCollateral(item: Collateral): Promise<void> {
  await client().storage.from("collateral").remove([item.path]);
  const { error } = await client().from("collateral").delete().eq("id", item.id);
  if (error) throw new Error(`Delete failed: ${error.message}`);
}
