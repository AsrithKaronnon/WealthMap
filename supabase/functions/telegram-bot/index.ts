import { serve } from "https://deno.land/std@0.177.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.11.0"

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const TELEGRAM_TOKEN = Deno.env.get("TELEGRAM_TOKEN") || "";
const CRON_SECRET = Deno.env.get("CRON_SECRET") || "";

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
  if (!data?.ok) throw new Error(data?.description || `Telegram ${method} failed`);
  return data.result;
}

async function telegramWebhookSecret() {
  const cronSecret = CRON_SECRET || "wealthmap";
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(cronSecret));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function startPayload(text: string | undefined): string | null {
  if (!text) return null;
  const m = text.trim().match(/^\/start(?:@\w+)?(?:\s+(.+))?$/i);
  if (!m) return null;
  return (m[1] || "").trim();
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const APP_URL = "https://asrithkaronnon.github.io/WealthMap/#/settings";

async function sendPretty(chatId: number | string, text: string) {
  await telegram("sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [[{ text: "Open WealthMap", url: APP_URL }]],
    },
  });
}

serve(async (req) => {
  if (req.method === "GET") {
    return new Response(JSON.stringify({ ok: true }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  try {
    if (!TELEGRAM_TOKEN) {
      return new Response(JSON.stringify({ error: "TELEGRAM_TOKEN not configured" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }

    const expected = await telegramWebhookSecret();
    const got = req.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
    if (got !== expected) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const update = await req.json();
    const msg = update?.message;
    const chatId = msg?.chat?.id;
    if (!chatId) {
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    const firstName = escapeHtml(String(msg?.from?.first_name || "there"));
    const payload = startPayload(msg?.text);
    if (payload === null) {
      await sendPretty(
        chatId,
        [
          `<b>WealthMap</b>`,
          ``,
          `Hi ${firstName}. This chat is for your reminders.`,
          ``,
          `Set them in the app, and I will ping you here at the time you choose.`,
        ].join("\n"),
      );
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    if (!payload) {
      await sendPretty(
        chatId,
        [
          `<b>Welcome to WealthMap</b>`,
          ``,
          `Hi ${firstName}. Let’s connect this chat so reminders can reach you.`,
          ``,
          `<b>How to link</b>`,
          `1. Open WealthMap`,
          `2. Go to Settings → Telegram reminders`,
          `3. Tap <b>Connect Telegram</b>`,
          ``,
          `After that, every reminder lands here — on time.`,
        ].join("\n"),
      );
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    const { data: settings } = await supabase
      .from("user_settings")
      .select("id")
      .eq("telegram_link_code", payload)
      .maybeSingle();

    if (!settings) {
      await sendPretty(
        chatId,
        [
          `<b>Could not link this chat</b>`,
          ``,
          `That connect code is no longer valid.`,
          `Open Settings and tap <b>Connect Telegram</b> again to get a fresh link.`,
        ].join("\n"),
      );
      return new Response(JSON.stringify({ ok: true }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    await supabase
      .from("user_settings")
      .update({
        telegram_chat_id: String(chatId),
        telegram_username: msg?.from?.username || msg?.chat?.username || null,
      })
      .eq("id", settings.id);

    await sendPretty(
      chatId,
      [
        `<b>You’re connected</b> ✨`,
        ``,
        `Hi ${firstName}. WealthMap will send your reminders to this chat.`,
        ``,
        `Create one from the Home screen, pick a time, and I’ll take care of the rest.`,
      ].join("\n"),
    );

    return new Response(JSON.stringify({ ok: true }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (error: any) {
    console.error("telegram-bot webhook:", error.message);
    return new Response(JSON.stringify({ error: error.message }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
});
