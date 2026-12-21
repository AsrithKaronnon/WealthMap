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

function nextRemindAt(iso: string, interval: string | null): string {
  const d = new Date(iso);
  const kind = (interval || "daily").toLowerCase();
  if (kind === "weekly") d.setUTCDate(d.getUTCDate() + 7);
  else if (kind === "monthly") d.setUTCMonth(d.getUTCMonth() + 1);
  else d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString();
}

async function telegramWebhookSecret() {
  const cronSecret = Deno.env.get("CRON_SECRET") || "wealthmap";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cronSecret));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ensureTelegramWebhook() {
  if (!TELEGRAM_TOKEN || !SUPABASE_URL) return;
  await telegram("setWebhook", {
    url: `${SUPABASE_URL}/functions/v1/telegram-bot`,
    secret_token: await telegramWebhookSecret(),
    allowed_updates: ["message"],
  });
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

    if (!TELEGRAM_TOKEN) {
      throw new Error("TELEGRAM_TOKEN not configured");
    }
    await ensureTelegramWebhook();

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

        const escapeHtml = (value: string) =>
          value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        const lines = [
          `💜  <b>${escapeHtml(String(reminder.title || "Reminder"))}</b>`,
          reminder.notes ? `\n💙  <i>${escapeHtml(String(reminder.notes))}</i>` : null,
        ].filter((line) => line !== null);

        await telegram("sendMessage", {
          chat_id: chatId,
          text: lines.join("\n"),
          parse_mode: "HTML",
          disable_web_page_preview: true,
          reply_markup: {
            inline_keyboard: [[{ text: "Open reminders", url: "https://asrithkaronnon.github.io/WealthMap/#/reminders" }]],
          },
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
        message: `Sent ${results.filter((r) => r.status === "sent").length}`,
      }).eq("id", logId);
    }

    return new Response(JSON.stringify({ processed: (due || []).length, results }), {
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
