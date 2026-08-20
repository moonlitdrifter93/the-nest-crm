// Parse FUM strings like "$500M AUM", "$1.2B", "$50m" into millions (AUD).
export function parseFumMillions(fum?: string): number | null {
  if (!fum) return null;
  const m = fum.replace(/,/g, "").match(/\$?\s*([\d.]+)\s*(b|bn|billion|m|mn|million|k)?/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (Number.isNaN(n)) return null;
  const unit = (m[2] || "m").toLowerCase();
  if (unit.startsWith("b")) return n * 1000;
  if (unit === "k") return n / 1000;
  return n;
}

export function fmtFum(fum?: string): string {
  const m = parseFumMillions(fum);
  if (m === null) return fum?.trim() || "—";
  if (m >= 1000) return `$${(m / 1000).toFixed(m % 1000 === 0 ? 0 : 1)}B`;
  return `$${Math.round(m)}M`;
}

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}

// Days from today to an ISO date; negative = in the past.
export function daysUntil(iso?: string): number | null {
  if (!iso) return null;
  const d = new Date(iso + "T00:00:00");
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - now.getTime()) / 86400000);
}

export function fmtDate(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso + "T00:00:00");
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

// One-tap touchpoint: stamps last_contact today and prepends a timestamped
// line to the intel notes.
export type TouchKind = "call" | "email" | "meeting" | "linkedin";

export function touchFirm<
  T extends { last_contact?: string; note?: string; contact_count?: number },
>(firm: T, kind: TouchKind, who: string, detail?: string): T {
  const today = todayISO();
  const d = detail?.trim();
  const line = `${fmtDate(today)} — ${kind} — ${who.split(" ")[0]}${d ? `: ${d}` : ""}`;
  // Base the new count on whatever the app currently shows for this firm
  // (stored count, or the estimate from notes) so logging never resets it.
  const prior = firm.contact_count ?? estimateContactsFromNote(firm.note);
  return {
    ...firm,
    last_contact: today,
    contact_count: prior + 1,
    note: firm.note?.trim() ? `${line}\n${firm.note}` : line,
  };
}

// Mirror of contact.ts estimate, kept here to avoid an import cycle.
function estimateContactsFromNote(note?: string): number {
  const n = note ?? "";
  const logged = (n.match(/^\d{1,2} \w+ \d{4} — (call|email|meeting|linkedin) —/gim) ?? []).length;
  if (logged > 0) return logged;
  const prose = (
    n.match(
      /\b(called|calling|phoned|emailed|e-mailed|spoke|speaking|met with|meeting|reached out|followed up|follow[- ]up|caught up|catch up|sent (?:an? )?(?:email|note|message|follow)|contacted|chased|touch base|touched base|rang)\b/gi,
    ) ?? []
  ).length;
  return Math.min(prose, 10);
}

// Amounts introduced in upgrade-006 (event fees) are cents + an explicit
// currency, unlike partner_intros.fee_amount (a bare AUD-implied numeric) —
// format them with the right symbol so an SGD figure never reads as AUD.
export function fmtMoney(cents?: number | null, currency: "AUD" | "SGD" = "AUD"): string {
  if (cents == null) return "—";
  const symbol = currency === "SGD" ? "S$" : "A$";
  return `${symbol}${(cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtRelative(iso?: string): string {
  const days = daysUntil(iso);
  if (days === null) return "—";
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  if (days < 0) return `${-days}d overdue`;
  return `in ${days}d`;
}
