import { serve } from "https://deno.land/std@0.177.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.11.0"

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const TELEGRAM_TOKEN = Deno.env.get("TELEGRAM_TOKEN") || "";

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function telegram(method: string, body: Record<string, unknown>) {
  const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data?.ok) {
    throw new Error(data?.description || `Telegram ${method} failed`);
  }
  return data.result;
}

function startPayload(text: string | undefined): string | null {
  if (!text) return null;
  const m = text.trim().match(/^\/start(?:@\w+)?(?:\s+(.+))?$/i);
  if (!m) return null;
  return (m[1] || "").trim() || "";
}

function nextRemindAt(iso: string, interval: string | null): string {
  const d = new Date(iso);
  const kind = (interval || "daily").toLowerCase();
  if (kind === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else if (kind === "monthly") d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

async function linkTelegramAccounts() {
  if (!TELEGRAM_TOKEN) return { linked: 0 };

  const { data: state } = await supabase
    .from("telegram_bot_state")
    .select("last_update_id")
    .eq("id", 1)
    .maybeSingle();

  const offset = Number(state?.last_update_id || 0) + 1;
  const updates = await telegram("getUpdates", {
    offset,
    timeout: 0,
    allowed_updates: ["message"],
  });

  let maxId = Number(state?.last_update_id || 0);
  let linked = 0;

  for (const update of updates || []) {
    const updateId = Number(update.update_id || 0);
    if (updateId > maxId) maxId = updateId;
    const msg = update.message;
    const chatId = msg?.chat?.id;
    if (!chatId) continue;

    const payload = startPayload(msg?.text);
    if (payload === null) continue;

    if (!payload) {
      await telegram("sendMessage", {
        chat_id: chatId,
        text: "Open WealthMap → Settings → Telegram reminders, then tap Connect Telegram so I know where to send reminders.",
      }).catch(() => {});
      continue;
    }

    const { data: settings } = await supabase
      .from("user_settings")
      .select("id, created_by")
      .eq("telegram_link_code", payload)
      .maybeSingle();

    if (!settings) {
      await telegram("sendMessage", {
        chat_id: chatId,
        text: "That connect code was not found. Open WealthMap Settings and tap Connect Telegram again.",
      }).catch(() => {});
      continue;
    }

    await supabase
      .from("user_settings")
      .update({
        telegram_chat_id: String(chatId),
        telegram_username: msg?.from?.username || msg?.chat?.username || null,
      })
      .eq("id", settings.id);

    await telegram("sendMessage", {
      chat_id: chatId,
      text: "WealthMap is linked. Your reminders will arrive here.",
    }).catch(() => {});
    linked += 1;
  }

  if (maxId > Number(state?.last_update_id || 0)) {
    await supabase.from("telegram_bot_state").upsert({ id: 1, last_update_id: maxId });
  }

  return { linked };
}

serve(async (req) => {
  try {
    const cronSecret = Deno.env.get("CRON_SECRET");
    if (!cronSecret) {
      return new Response(JSON.stringify({ error: "CRON_SECRET not configured" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (req.headers.get("x-cron-secret") !== cronSecret) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    let logId = null;
    try {
      const { data: log } = await supabase
        .from("automation_logs")
        .insert({ process_name: "process_reminders", status: "started", message: "Started reminder processing" })
        .select()
        .single();
      if (log) logId = log.id;
    } catch (_) {}

    const linkResult = TELEGRAM_TOKEN ? await linkTelegramAccounts() : { linked: 0 };

    const nowIso = new Date().toISOString();
    const { data: due, error: dueErr } = await supabase
      .from("reminders")
      .select("*")
      .eq("is_deleted", false)
      .eq("status", "active")
      .lte("remind_at", nowIso);

    if (dueErr) throw dueErr;

    const results: any[] = [];

    for (const reminder of due || []) {
      try {
        const ownerId = reminder.created_by;
        const { data: settings } = await supabase
          .from("user_settings")
          .select("telegram_chat_id")
          .eq("created_by", ownerId)
          .maybeSingle();

        const chatId = settings?.telegram_chat_id;
        if (!TELEGRAM_TOKEN) {
          results.push({ id: reminder.id, status: "skipped", reason: "TELEGRAM_TOKEN missing" });
          continue;
        }
        if (!chatId) {
          results.push({ id: reminder.id, status: "skipped", reason: "Telegram not linked" });
          continue;
        }

        const when = new Date(reminder.remind_at).toLocaleString("en-IN", {
          timeZone: reminder.timezone || "Asia/Kolkata",
          day: "numeric",
          month: "short",
          hour: "numeric",
          minute: "2-digit",
        });
        const lines = [
          `WealthMap reminder`,
          reminder.title,
          reminder.notes ? reminder.notes : null,
          when,
        ].filter(Boolean);

        await telegram("sendMessage", {
          chat_id: chatId,
          text: lines.join("\n"),
        });

        if (ownerId) {
          try {
            await supabase.from("notifications").insert({
              title: "Reminder sent",
              message: reminder.title,
              type: "automation",
              action_url: "/reminders",
              reference_id: reminder.id,
              reference_type: "reminder",
              user_id: ownerId,
            });
          } catch (_) {}
        }

        if (reminder.is_recurring) {
          let next = nextRemindAt(reminder.remind_at, reminder.recurrence_interval);
          while (new Date(next).getTime() <= Date.now()) {
            next = nextRemindAt(next, reminder.recurrence_interval);
          }
          await supabase
            .from("reminders")
            .update({
              remind_at: next,
              last_sent_at: nowIso,
              updated_at: nowIso,
            })
            .eq("id", reminder.id);
        } else {
          await supabase
            .from("reminders")
            .update({
              status: "completed",
              last_sent_at: nowIso,
              updated_at: nowIso,
            })
            .eq("id", reminder.id);
        }

        results.push({ id: reminder.id, status: "sent" });
      } catch (e: any) {
        console.error(`Reminder ${reminder.id}:`, e.message);
        results.push({ id: reminder.id, status: "error", error: e.message });
      }
    }

    if (logId) {
      await supabase.from("automation_logs").update({
        status: "completed",
        records_processed: results.filter((r) => r.status === "sent").length,
        message: `Linked ${linkResult.linked}, sent ${results.filter((r) => r.status === "sent").length}`,
      }).eq("id", logId);
    }

    return new Response(JSON.stringify({ linked: linkResult.linked, processed: (due || []).length, results }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error: any) {
    const errorMsg = `Error: ${error.message}`;
    console.error("Process reminders failed:", errorMsg);
    try {
      await supabase.from("automation_logs").insert({
        process_name: "process_reminders",
        status: "failed",
        message: errorMsg,
      });
    } catch (_) {}
    return new Response(JSON.stringify({ error: error.message }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
});
