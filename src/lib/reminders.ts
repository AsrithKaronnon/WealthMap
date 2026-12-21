import { supabase } from './supabaseClient';

export const DEFAULT_REMINDER_TZ = 'Asia/Kolkata';
export const TELEGRAM_BOT_USERNAME = 'WealthMap_bot';

export type RecurrenceInterval = 'daily' | 'weekly' | 'monthly';

export function telegramBotUrl(startCode?: string) {
  const base = `https://t.me/${TELEGRAM_BOT_USERNAME}`;
  return startCode ? `${base}?start=${encodeURIComponent(startCode)}` : base;
}

export function makeLinkCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/** Convert a local date+time in `timeZone` to a UTC ISO string. */
export function zonedLocalToUtcIso(dateStr: string, timeStr: string, timeZone: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = (timeStr || '09:00').split(':').map(Number);
  const asUtc = Date.UTC(y, m - 1, d, hh || 0, mm || 0, 0);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || DEFAULT_REMINDER_TZ,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(asUtc))
      .map((p) => [p.type, p.value])
  ) as Record<string, string>;
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  const asZone = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    hour,
    Number(parts.minute),
    Number(parts.second)
  );
  return new Date(asUtc - (asZone - asUtc)).toISOString();
}

export function utcIsoToZonedParts(iso: string, timeZone: string) {
  const d = new Date(iso);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || DEFAULT_REMINDER_TZ,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(d)
      .map((p) => [p.type, p.value])
  ) as Record<string, string>;
  let hour = parts.hour;
  if (hour === '24') hour = '00';
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${hour}:${parts.minute}`,
  };
}

/** Green while it will still fire; red after a one-time send or when the time has passed. */
export function reminderIsLive(r: any, now = Date.now()): boolean {
  if (!r || r.is_deleted) return false;
  if (r.status === 'completed') return false;
  if (r.is_recurring) return true;
  if (r.last_sent_at) return false;
  return new Date(r.remind_at).getTime() >= now;
}

export async function fetchRemindersSafe(): Promise<{ reminders: any[]; available: boolean }> {
  try {
    const { data, error } = await supabase
      .from('reminders')
      .select('*')
      .eq('is_deleted', false)
      .order('remind_at', { ascending: true });
    if (error) {
      console.warn('[reminders]', error.message);
      return { reminders: [], available: false };
    }
    return { reminders: data || [], available: true };
  } catch (err) {
    console.warn('[reminders]', err);
    return { reminders: [], available: false };
  }
}

export async function loadTelegramSettings(): Promise<{
  telegram_chat_id: string | null;
  telegram_username: string | null;
  telegram_link_code: string | null;
  reminder_timezone: string;
  available: boolean;
}> {
  const fallback = {
    telegram_chat_id: null,
    telegram_username: null,
    telegram_link_code: null,
    reminder_timezone: DEFAULT_REMINDER_TZ,
    available: false,
  };
  try {
    const { data, error } = await supabase
      .from('user_settings')
      .select('telegram_chat_id, telegram_username, telegram_link_code, reminder_timezone')
      .maybeSingle();
    if (error) {
      console.warn('[telegram]', error.message);
      return fallback;
    }
    return {
      telegram_chat_id: data?.telegram_chat_id || null,
      telegram_username: data?.telegram_username || null,
      telegram_link_code: data?.telegram_link_code || null,
      reminder_timezone: data?.reminder_timezone || DEFAULT_REMINDER_TZ,
      available: true,
    };
  } catch (err) {
    console.warn('[telegram]', err);
    return fallback;
  }
}

export async function saveTelegramFields(fields: Record<string, any>) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');
  const { data: existing } = await supabase.from('user_settings').select('id').maybeSingle();
  if (existing?.id) {
    const { error } = await supabase.from('user_settings').update(fields).eq('id', existing.id);
    if (error) throw error;
    return;
  }
  const { error } = await supabase.from('user_settings').insert([{ ...fields, created_by: user.id }]);
  if (error) throw error;
}
