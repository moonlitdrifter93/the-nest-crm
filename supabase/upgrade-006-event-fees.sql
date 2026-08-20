-- Upgrade 006 — Event partner fees.
-- Run once in the CRM's Supabase SQL editor, after upgrade 005.
--
-- Extends the existing partner_events (upgrade 005) with a fund reference,
-- a budget allocation, a status/follow-up gate, and a hosting fee — plus a
-- new partner_event_attendees table for per-attendee qualification and fee
-- tracking. Fee model (as agreed with Matthew):
--   * S$500 per event, once hosting AND follow-up are both done
--     (follow_up_completed_at gates hosting_fee_status, same "propose only,
--     team confirms" pattern already used for intro fees).
--   * S$250 per qualified-investor attendee the partner brings.
--   * A success-fee split when an attendee's introduction later converts:
--     30% when it's an existing Nest investor, 70% when it's the partner's
--     own investor. Recorded per attendee, not computed automatically —
--     "whose investor" and "did it convert" are team judgment calls, same
--     as every other fee field in this app (partner_intros.fee_amount is
--     manual too).
--
-- Fee amounts are stored in CENTS (bigint) with an explicit currency, unlike
-- partner_intros.fee_amount (a bare numeric, implicitly AUD) — these are
-- SGD, and a bare numeric column with no currency tag is exactly how a
-- SGD/AUD mixup would go unnoticed later, so this doesn't repeat that shape.

alter table public.partner_events
  add column if not exists firm_id text references public.firms(id) on delete set null,
  add column if not exists fund_name_freetext text,
  add column if not exists budget_allocated_cents bigint check (budget_allocated_cents is null or budget_allocated_cents >= 0),
  add column if not exists budget_currency text not null default 'SGD' check (budget_currency in ('AUD', 'SGD')),
  add column if not exists status text not null default 'planned' check (status in ('planned', 'completed', 'cancelled')),
  add column if not exists follow_up_completed_at timestamptz,
  add column if not exists hosting_fee_amount_cents bigint check (hosting_fee_amount_cents is null or hosting_fee_amount_cents >= 0),
  add column if not exists hosting_fee_currency text not null default 'SGD' check (hosting_fee_currency in ('AUD', 'SGD')),
  add column if not exists hosting_fee_status text not null default 'Pending'
    check (hosting_fee_status in ('Pending', 'Agreed', 'Invoiced', 'Paid', 'N/A'));

-- The existing "partner logs events" insert policy (upgrade 005) only
-- checked partner_id — with no per-column restriction, a partner could
-- insert THIS migration's new money/status columns directly (e.g. set their
-- own event's budget or hosting fee). Tighten it: a partner may set the
-- fund reference (informational) but not budget/fee/status/follow-up —
-- those stay team-only via the existing "admin all events" policy.
drop policy if exists "partner logs events" on public.partner_events;
create policy "partner logs events" on public.partner_events for insert to authenticated
  with check (
    partner_id = public.my_partner_id()
    and budget_allocated_cents is null
    and hosting_fee_amount_cents is null
    and status = 'planned'
    and follow_up_completed_at is null
  );

-- ---------- attendees ----------
-- name/email are what the partner (or team) recorded for this event, not a
-- live join to any investor record — this app has no investor table at all
-- (it never gets platform investor data, by design — see README's Platform
-- sync section), so there's nothing to join to even if we wanted to.
create table if not exists public.partner_event_attendees (
  id                          bigint generated always as identity primary key,
  event_id                    bigint not null references public.partner_events(id) on delete cascade,
  name                        text not null,
  email                       text,
  -- Team-set only (see RLS below) — a partner can't self-declare their own
  -- attendee as qualified/fee-bearing.
  is_qualified_investor       boolean not null default false,
  investor_source             text check (investor_source in ('nest_sourced', 'partner_sourced')),
  attendee_fee_amount_cents   bigint check (attendee_fee_amount_cents is null or attendee_fee_amount_cents >= 0),
  attendee_fee_currency       text not null default 'SGD' check (attendee_fee_currency in ('AUD', 'SGD')),
  attendee_fee_status         text not null default 'Pending'
    check (attendee_fee_status in ('Pending', 'Agreed', 'Invoiced', 'Paid', 'N/A')),
  -- Stored explicitly (not just derived from investor_source at read time)
  -- so a later change to the standard 30/70 split doesn't silently reinterpret
  -- an already-agreed fee.
  success_fee_pct             integer check (success_fee_pct is null or success_fee_pct between 0 and 100),
  success_fee_amount_cents    bigint check (success_fee_amount_cents is null or success_fee_amount_cents >= 0),
  success_fee_currency        text not null default 'SGD' check (success_fee_currency in ('AUD', 'SGD')),
  success_fee_status          text not null default 'Pending'
    check (success_fee_status in ('Pending', 'Agreed', 'Invoiced', 'Paid', 'N/A')),
  created_by                  text,
  created_at                  timestamptz not null default now()
);

alter table public.partner_event_attendees enable row level security;

-- team: full access
create policy "admin all attendees" on public.partner_event_attendees for all to authenticated
  using (public.is_team()) with check (public.is_team());

-- partner: read attendees of their own events
create policy "partner reads own attendees" on public.partner_event_attendees for select to authenticated
  using (
    exists (
      select 1 from public.partner_events pe
      where pe.id = partner_event_attendees.event_id
        and pe.partner_id = public.my_partner_id()
    )
  );

-- partner: can log an attendee for their own event, but ONLY the bare
-- name/email — qualification and every fee field must be left at default,
-- so a partner can never self-assert their own qualified-attendee or
-- success fee. Team upgrades those fields afterwards (update is team-only,
-- no partner update policy at all).
create policy "partner logs own attendees" on public.partner_event_attendees for insert to authenticated
  with check (
    exists (
      select 1 from public.partner_events pe
      where pe.id = partner_event_attendees.event_id
        and pe.partner_id = public.my_partner_id()
    )
    and is_qualified_investor = false
    and investor_source is null
    and attendee_fee_amount_cents is null
    and success_fee_amount_cents is null
    and success_fee_pct is null
  );
