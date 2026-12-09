import { run, which } from '../util/exec.js';
import { redact } from '../security/secrets.js';

/**
 * Notifications for approvals and finished runs. Channels: desktop,
 * phone push via ntfy, Slack, Discord and Telegram. Webhook URLs and bot
 * tokens are read from environment variables, never stored in config.
 * Every message is redacted before it leaves the machine.
 */
export function channels(cfg, env = process.env) {
  const n = cfg.notify || {};
  const out = [];
  if (n.desktop) out.push('desktop');
  if (n.ntfyTopic) out.push('ntfy');
  if (env[n.slackWebhookEnv || 'SIGIL_SLACK_WEBHOOK']) out.push('slack');
  if (env[n.discordWebhookEnv || 'SIGIL_DISCORD_WEBHOOK']) out.push('discord');
  if (env[n.telegramTokenEnv || 'SIGIL_TELEGRAM_TOKEN'] && env[n.telegramChatEnv || 'SIGIL_TELEGRAM_CHAT_ID']) out.push('telegram');
  return out;
}

async function post(url, body, headers = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.status;
}

async function desktop(title, message) {
  const t = title.replace(/["`$\\]/g, '');
  const m = message.replace(/["`$\\]/g, '').slice(0, 240);
  if (process.platform === 'darwin' && which('osascript')) {
    return run('osascript', ['-e', `display notification "${m}" with title "${t}"`], { timeoutMs: 5000 });
  }
  if (process.platform === 'win32') {
    const ps = `[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] > $null; $x = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02); $n = $x.GetElementsByTagName('text'); $n.Item(0).AppendChild($x.CreateTextNode('${t.replace(/'/g, "''")}')) > $null; $n.Item(1).AppendChild($x.CreateTextNode('${m.replace(/'/g, "''")}')) > $null; [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('sigil').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;
    return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeoutMs: 8000 });
  }
  if (which('notify-send')) return run('notify-send', [t, m], { timeoutMs: 5000 });
  return null;
}

/**
 * Send a notification on every configured channel.
 * @param {object} cfg
 * @param {{ title: string, message: string, url?: string, priority?: 'normal'|'high' }} note
 * @returns {Promise<{ channel: string, ok: boolean, error?: string }[]>}
 */
export async function notify(cfg, note, env = process.env) {
  if (cfg.offline) return [];
  const title = redact(note.title).slice(0, 120);
  const message = redact(note.message).slice(0, 1500);
  const n = cfg.notify || {};
  const results = [];
  for (const ch of channels(cfg, env)) {
    try {
      if (ch === 'desktop') await desktop(title, message);
      else if (ch === 'ntfy') {
        const server = (n.ntfyServer || 'https://ntfy.sh').replace(/\/+$/, '');
        const headers = { Title: title, Priority: note.priority === 'high' ? '4' : '3', Tags: 'sigil' };
        if (note.url) headers.Click = note.url;
        const res = await fetch(`${server}/${encodeURIComponent(n.ntfyTopic)}`, { method: 'POST', headers, body: message, signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`ntfy answered ${res.status}`);
      } else if (ch === 'slack') {
        await post(env[n.slackWebhookEnv || 'SIGIL_SLACK_WEBHOOK'], { text: `*${title}*\n${message}${note.url ? `\n${note.url}` : ''}` });
      } else if (ch === 'discord') {
        await post(env[n.discordWebhookEnv || 'SIGIL_DISCORD_WEBHOOK'], { content: `**${title}**\n${message}${note.url ? `\n${note.url}` : ''}`.slice(0, 1990), allowed_mentions: { parse: [] } });
      } else if (ch === 'telegram') {
        const token = env[n.telegramTokenEnv || 'SIGIL_TELEGRAM_TOKEN'];
        const chat = env[n.telegramChatEnv || 'SIGIL_TELEGRAM_CHAT_ID'];
        const base = env.SIGIL_TELEGRAM_API || 'https://api.telegram.org';
        await post(`${base}/bot${token}/sendMessage`, { chat_id: chat, text: `${title}\n${message}${note.url ? `\n${note.url}` : ''}`, disable_web_page_preview: true });
      }
      results.push({ channel: ch, ok: true });
    } catch (err) {
      results.push({ channel: ch, ok: false, error: redact(err.message) });
    }
  }
  return results;
}
