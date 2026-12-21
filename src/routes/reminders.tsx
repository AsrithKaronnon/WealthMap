import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlarmClock, Pencil, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { toast } from '../lib/useToastStore';
import { confirm } from '../lib/useConfirmStore';
import { useAppRefresh } from '../lib/refresh';
import { Card, CardContent } from '../components/ui/Card';
import { Button } from '../components/ui/Button';
import { Dialog } from '../components/ui/Dialog';
import { Skeleton } from '../components/ui/Skeleton';
import { MobilePageHeader, mobileHeaderIconBtn } from '../components/ui/MobilePageHeader';
import {
  DEFAULT_REMINDER_TZ,
  fetchRemindersSafe,
  loadTelegramSettings,
  reminderIsLive,
  utcIsoToZonedParts,
  zonedLocalToUtcIso,
  type RecurrenceInterval,
} from '../lib/reminders';

const emptyForm = (timeZone = DEFAULT_REMINDER_TZ) => {
  const soon = new Date(Date.now() + 30 * 60 * 1000);
  const parts = utcIsoToZonedParts(soon.toISOString(), timeZone);
  return {
    id: '',
    title: '',
    notes: '',
    date: parts.date,
    time: parts.time,
    is_recurring: false,
    recurrence_interval: 'daily' as RecurrenceInterval,
  };
};

const inp =
  'w-full px-3 py-2 rounded-lg border border-border bg-background text-xs focus:outline-none focus:ring-2 focus:ring-primary/45';

export const Reminders: React.FC = () => {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [reminders, setReminders] = useState<any[]>([]);
  const [available, setAvailable] = useState(true);
  const [telegramLinked, setTelegramLinked] = useState(false);
  const [timezone, setTimezone] = useState(DEFAULT_REMINDER_TZ);
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState(emptyForm());

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [{ reminders: rows, available: ok }, tg] = await Promise.all([
        fetchRemindersSafe(),
        loadTelegramSettings(),
      ]);
      setReminders(rows);
      setAvailable(ok);
      setTelegramLinked(!!tg.telegram_chat_id);
      setTimezone(tg.reminder_timezone || DEFAULT_REMINDER_TZ);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useAppRefresh(() => load(true));

  const sorted = useMemo(() => {
    return [...reminders].sort((a, b) => {
      const liveA = reminderIsLive(a) ? 0 : 1;
      const liveB = reminderIsLive(b) ? 0 : 1;
      if (liveA !== liveB) return liveA - liveB;
      return new Date(a.remind_at).getTime() - new Date(b.remind_at).getTime();
    });
  }, [reminders]);

  const openCreate = () => {
    setForm(emptyForm(timezone));
    setModalOpen(true);
  };

  const openEdit = (r: any) => {
    const parts = utcIsoToZonedParts(r.remind_at, r.timezone || timezone);
    setForm({
      id: r.id,
      title: r.title || '',
      notes: r.notes || '',
      date: parts.date,
      time: parts.time,
      is_recurring: !!r.is_recurring,
      recurrence_interval: (r.recurrence_interval || 'daily') as RecurrenceInterval,
    });
    setModalOpen(true);
  };

  const saveReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.title.trim()) {
      toast.error('Give the reminder a name');
      return;
    }
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) throw new Error('Not authenticated');
      const remindAt = zonedLocalToUtcIso(form.date, form.time, timezone);
      const payload: any = {
        title: form.title.trim(),
        notes: form.notes.trim() || null,
        remind_at: remindAt,
        timezone,
        is_recurring: form.is_recurring,
        recurrence_interval: form.is_recurring ? form.recurrence_interval : null,
        status: 'active',
        updated_at: new Date().toISOString(),
      };
      if (form.id) {
        const { error } = await supabase.from('reminders').update(payload).eq('id', form.id);
        if (error) throw error;
      } else {
        payload.created_by = user.id;
        const { error } = await supabase.from('reminders').insert([payload]);
        if (error) throw error;
      }
      setModalOpen(false);
      toast.success(form.id ? 'Reminder updated' : 'Reminder saved');
      load(true);
    } catch (err: any) {
      toast.error(err.message || 'Could not save reminder');
    }
  };

  const removeReminder = (r: any) => {
    confirm({
      title: 'Delete this reminder?',
      description: 'It will no longer be sent to Telegram.',
      confirmText: 'Delete',
      destructive: true,
      onConfirm: async () => {
        const { error } = await supabase
          .from('reminders')
          .update({ is_deleted: true, updated_at: new Date().toISOString() })
          .eq('id', r.id);
        if (error) {
          toast.error(error.message);
          return;
        }
        toast.success('Reminder deleted');
        load(true);
      },
    });
  };

  const formatWhen = (iso: string, tz?: string) =>
    new Date(iso).toLocaleString('en-IN', {
      timeZone: tz || timezone,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });

  return (
    <div className="flex flex-col gap-4 md:gap-6">
      <MobilePageHeader title="Reminders">
        <button
          type="button"
          onClick={openCreate}
          className="h-10 px-3 rounded-full bg-gradient-to-br from-indigo-500 to-purple-600 text-white text-[12px] font-semibold cursor-pointer clay-btn"
        >
          Remind
        </button>
      </MobilePageHeader>

      <div className="hidden md:flex justify-between items-center gap-3">
        <div>
          <h1 className="page-title text-foreground m-0">Reminders</h1>
          <p className="secondary-text mt-1">Sent to your Telegram at the time you pick.</p>
        </div>
        <Button size="sm" onClick={openCreate}>Add reminder</Button>
      </div>

      {!telegramLinked && (
        <Card>
          <CardContent className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground">
              Connect Telegram in Settings so reminders can reach you.
            </p>
            <Button size="sm" variant="outline" onClick={() => navigate({ to: '/settings' })}>
              Open Settings
            </Button>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="flex flex-col gap-3">
          {[1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
      ) : !available ? (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            Reminders will show up here once they are enabled for this account.
          </CardContent>
        </Card>
      ) : sorted.length === 0 ? (
        <Card>
          <CardContent className="p-8 flex flex-col items-center text-center gap-3">
            <div className="h-12 w-12 rounded-full bg-primary/10 flex items-center justify-center">
              <AlarmClock className="h-6 w-6 text-primary" />
            </div>
            <h2 className="text-base font-semibold text-foreground">No reminders yet</h2>
            <p className="text-sm text-muted-foreground max-w-sm">
              Set a one-time or repeating reminder. It is sent to Telegram at that time.
            </p>
            <Button size="sm" onClick={openCreate}>Add a reminder</Button>
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-2.5">
          {sorted.map((r) => {
            const live = reminderIsLive(r);
            return (
              <Card key={r.id} className={live ? 'border-emerald-500/40' : 'border-rose-500/40'}>
                <CardContent className="p-3.5 sm:p-4 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className={`text-[15px] font-semibold truncate ${live ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                        {r.title}
                      </h3>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-full ${
                        live
                          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                          : 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                      }`}>
                        {r.is_recurring ? 'Recurring' : live ? 'Active' : r.last_sent_at ? 'Sent' : 'Passed'}
                      </span>
                    </div>
                    <p className="text-[12px] text-muted-foreground mt-1">
                      {formatWhen(r.remind_at, r.timezone)}
                      {r.is_recurring ? ` · ${r.recurrence_interval || 'daily'}` : ''}
                    </p>
                    {r.notes && <p className="text-[12px] text-muted-foreground mt-1 truncate">{r.notes}</p>}
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button type="button" className={mobileHeaderIconBtn} aria-label="Edit" onClick={() => openEdit(r)}>
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" className={mobileHeaderIconBtn} aria-label="Delete" onClick={() => removeReminder(r)}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <Dialog isOpen={modalOpen} onClose={() => setModalOpen(false)} title={form.id ? 'Edit reminder' : 'New reminder'}>
        <form onSubmit={saveReminder} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <label className="text-xs font-bold text-muted-foreground">Reminder</label>
            <input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={inp} placeholder="e.g. Pay credit card" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-muted-foreground">Date</label>
              <input type="date" required value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={inp} />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-muted-foreground">Time</label>
              <input type="time" required value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} className={inp} />
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={form.is_recurring}
            onClick={() => setForm({ ...form, is_recurring: !form.is_recurring })}
            className="flex items-center justify-between gap-3 rounded-xl border border-border p-3 text-left cursor-pointer"
          >
            <div>
              <div className="text-[13px] font-semibold text-foreground">Repeat</div>
              <div className="text-[11px] text-muted-foreground mt-0.5">
                {form.is_recurring ? 'Sends again on the schedule below.' : 'Sends once at this date and time.'}
              </div>
            </div>
            <span className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${form.is_recurring ? 'bg-primary' : 'bg-muted-foreground/30'}`}>
              <span className={`absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${form.is_recurring ? 'translate-x-5' : ''}`} />
            </span>
          </button>
          {form.is_recurring && (
            <div className="flex flex-col gap-1">
              <label className="text-xs font-bold text-muted-foreground">Repeat every</label>
              <select
                value={form.recurrence_interval}
                onChange={(e) => setForm({ ...form, recurrence_interval: e.target.value as RecurrenceInterval })}
                className={inp}
              >
                <option value="daily">Day</option>
                <option value="weekly">Week</option>
                <option value="monthly">Month</option>
              </select>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <label className="text-xs font-bold text-muted-foreground">Note (optional)</label>
            <textarea value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} className={`${inp} h-16 resize-none`} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setModalOpen(false)}>Cancel</Button>
            <Button type="submit">Save</Button>
          </div>
        </form>
      </Dialog>
    </div>
  );
};
