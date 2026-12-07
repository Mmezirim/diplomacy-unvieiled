-- Diplomacy Unveiled: orders schema for Supabase.
-- Run this once in the Supabase dashboard: SQL Editor > New query > paste > Run.
--
-- Security model: the table has row-level security switched on and no policies,
-- so the public anon key and signed-in users can read nothing. Only the server,
-- using the service-role key, can touch orders. Never put that key in the browser.

create table if not exists public.orders (
  reference         text primary key,
  name              text not null,
  email             text not null,
  amount            numeric(12, 2) not null,
  amount_subunits   integer not null,
  currency          text not null,
  status            text not null default 'pending' check (status in ('pending', 'paid')),
  created_at        timestamptz not null default now(),
  paid_at           timestamptz,
  receipt_no        text unique,
  channel           text,
  paystack_id       text,
  mock_outcome      text,
  download_token    text unique,
  downloads_left    integer,
  link_expires_at   timestamptz,
  emailed_at        timestamptz,
  email_attempts    integer not null default 0,
  admin_notified_at timestamptz,
  last_resend_at    timestamptz,
  last_download_at  timestamptz,
  note              text
);

create index if not exists orders_paid_email_idx
  on public.orders (email) where status = 'paid';
create index if not exists orders_unsent_idx
  on public.orders (paid_at) where status = 'paid' and emailed_at is null;

alter table public.orders enable row level security;
revoke all on public.orders from anon, authenticated;
grant all on public.orders to service_role;

-- Receipt numbers: DU-000001, DU-000002, ...
create sequence if not exists public.receipt_seq;
revoke all on sequence public.receipt_seq from anon, authenticated;

-- Marks an order paid exactly once and assigns its receipt number.
-- Calling it again (webhook and thank-you page racing) returns the same order.
create or replace function public.mark_order_paid(
  p_reference text, p_channel text, p_paystack_id text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o public.orders;
begin
  update public.orders
     set status      = 'paid',
         paid_at     = now(),
         receipt_no  = 'DU-' || lpad(nextval('public.receipt_seq')::text, 6, '0'),
         channel     = p_channel,
         paystack_id = p_paystack_id
   where reference = p_reference and status = 'pending'
   returning * into o;

  if not found then
    select * into o from public.orders where reference = p_reference;
  end if;
  return to_jsonb(o);
end;
$$;

-- Atomically checks a download link and uses up one download.
-- outcome is one of: ok, invalid, expired, exhausted.
create or replace function public.claim_download(p_token text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o public.orders;
begin
  select * into o from public.orders where download_token = p_token for update;
  if not found then
    return jsonb_build_object('outcome', 'invalid');
  end if;
  if o.link_expires_at is not null and o.link_expires_at < now() then
    return jsonb_build_object('outcome', 'expired');
  end if;
  if coalesce(o.downloads_left, 0) <= 0 then
    return jsonb_build_object('outcome', 'exhausted');
  end if;

  update public.orders
     set downloads_left = downloads_left - 1, last_download_at = now()
   where reference = o.reference
   returning * into o;
  return jsonb_build_object('outcome', 'ok', 'order', to_jsonb(o));
end;
$$;

-- Gives a download back when the file could not be prepared.
create or replace function public.restore_download(p_reference text)
returns void
language sql security definer set search_path = public as $$
  update public.orders set downloads_left = downloads_left + 1 where reference = p_reference;
$$;

revoke all on function public.mark_order_paid(text, text, text) from public, anon, authenticated;
revoke all on function public.claim_download(text) from public, anon, authenticated;
revoke all on function public.restore_download(text) from public, anon, authenticated;
grant execute on function public.mark_order_paid(text, text, text) to service_role;
grant execute on function public.claim_download(text) to service_role;
grant execute on function public.restore_download(text) to service_role;

-- The ebook itself lives in a PRIVATE Storage bucket named "books":
--   Storage > New bucket > name "books" > leave "Public bucket" OFF,
--   then upload your manuscript as diplomacy-unveiled.pdf.
-- (Or run:  insert into storage.buckets (id, name, public) values ('books', 'books', false);)
