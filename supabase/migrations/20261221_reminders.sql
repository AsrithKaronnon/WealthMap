-- Telegram reminders. Idempotent.

alter table public.user_settings
  add column if not exists telegram_chat_id text,
  add column if not exists telegram_username text,
  add column if not exists telegram_link_code text,
  add column if not exists reminder_timezone text default 'Asia/Kolkata';

create unique index if not exists idx_user_settings_telegram_link_code
  on public.user_settings (telegram_link_code)
  where telegram_link_code is not null;

create table if not exists public.reminders (
  id                   uuid        default gen_random_uuid() primary key,
  created_by           uuid        references auth.users(id) on delete cascade not null,
  title                text        not null,
  notes                text,
  remind_at            timestamptz not null,
  timezone             text        default 'Asia/Kolkata',
  is_recurring         boolean     default false,
  recurrence_interval  text        check (recurrence_interval is null or recurrence_interval in ('daily', 'weekly', 'monthly')),
  status               text        check (status in ('active', 'completed')) default 'active',
  last_sent_at         timestamptz,
  created_at           timestamptz default now(),
  updated_at           timestamptz default now(),
  is_deleted           boolean     default false
);

alter table public.reminders enable row level security;

drop policy if exists "reminders_own" on public.reminders;
create policy "reminders_own" on public.reminders
  using (created_by = auth.uid())
  with check (created_by = auth.uid());

create index if not exists idx_reminders_due
  on public.reminders (remind_at)
  where is_deleted = false and status = 'active';

create table if not exists public.telegram_bot_state (
  id              int primary key default 1,
  last_update_id  bigint default 0
);

alter table public.telegram_bot_state enable row level security;

insert into public.telegram_bot_state (id, last_update_id)
values (1, 0)
on conflict (id) do nothing;
