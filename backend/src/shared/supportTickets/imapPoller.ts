import os from "node:os";
import { ImapFlow } from "imapflow";
import { simpleParser, type AddressObject } from "mailparser";
import { ingestInboundEmail, type InboundEmail, type SupportDeskConfig } from "./supportDesk";
import type { TicketStore } from "./ticketStore";

/**
 * Reads new mail from the support@ mailbox (Jellyfish IMAP) and turns it into tickets.
 * The mailbox is opened read-only: nothing is deleted, moved or marked as read, so the
 * team can keep using the mailbox as before and it stays a full backup.
 *
 * Only one VPS process polls at a time (lease in the ticket database). Mail that was
 * already in the mailbox when polling first starts is skipped unless
 * SUPPORT_IMAP_BACKFILL_HOURS is set; backfilled mail never gets an automatic reply.
 */

export type ImapSettings = {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  mailbox: string;
  backfillHours: number;
  pollMs: number;
};

export function readImapSettings(env: NodeJS.ProcessEnv): ImapSettings | null {
  const host = String(env.SUPPORT_IMAP_HOST ?? "").trim();
  const user = String(env.SUPPORT_IMAP_USER ?? "").trim();
  const password = String(env.SUPPORT_IMAP_PASSWORD ?? "");
  if (!host || !user || !password) return null;
  const port = Number(env.SUPPORT_IMAP_PORT ?? 993) || 993;
  return {
    host,
    port,
    secure: String(env.SUPPORT_IMAP_SECURE ?? (port === 993 ? "true" : "false")).toLowerCase() !== "false",
    user,
    password,
    mailbox: String(env.SUPPORT_IMAP_MAILBOX ?? "INBOX").trim() || "INBOX",
    backfillHours: Math.max(0, Number(env.SUPPORT_IMAP_BACKFILL_HOURS ?? 0) || 0),
    pollMs: Math.max(30_000, Number(env.SUPPORT_IMAP_POLL_MS ?? 60_000) || 60_000)
  };
}

const MAX_SOURCE_BYTES = 30 * 1024 * 1024;

function addresses(value: AddressObject | AddressObject[] | undefined) {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.flatMap((group) => group.value ?? []).map((a) => ({ email: String(a.address ?? "").trim().toLowerCase(), name: String(a.name ?? "").trim() }));
}

export async function parseRawEmail(source: Buffer): Promise<InboundEmail> {
  const parsed = await simpleParser(source, { skipTextToHtml: true, skipImageLinks: true });
  const headers: Record<string, string | undefined> = {};
  for (const [key, value] of parsed.headers) {
    if (typeof value === "string") headers[key.toLowerCase()] = value;
    else if (value && typeof value === "object" && "value" in (value as any)) headers[key.toLowerCase()] = String((value as any).value ?? "");
    else if (value != null) headers[key.toLowerCase()] = String(value);
  }
  const from = addresses(parsed.from)[0] ?? { email: "", name: "" };
  const replyTo = addresses(parsed.replyTo)[0] ?? null;
  const refs = parsed.references ? (Array.isArray(parsed.references) ? parsed.references : [parsed.references]) : [];
  return {
    messageId: String(parsed.messageId ?? ""),
    inReplyTo: String(parsed.inReplyTo ?? ""),
    references: refs.map(String),
    subject: String(parsed.subject ?? ""),
    from,
    replyTo: replyTo && replyTo.email && replyTo.email !== from.email ? replyTo : null,
    to: addresses(parsed.to).map((a) => a.email),
    cc: addresses(parsed.cc).map((a) => a.email),
    date: parsed.date ? parsed.date.toISOString() : new Date().toISOString(),
    text: String(parsed.text ?? ""),
    html: typeof parsed.html === "string" ? parsed.html : "",
    headers,
    attachments: (parsed.attachments ?? [])
      .filter((a) => a.contentDisposition !== "inline" || !a.cid || !String(a.contentType ?? "").startsWith("image/"))
      .map((a) => ({
        filename: String(a.filename ?? "attachment"),
        contentType: String(a.contentType ?? "application/octet-stream"),
        content: Buffer.isBuffer(a.content) ? a.content : Buffer.from(a.content as any)
      }))
  };
}

export type PollerStatus = {
  configured: boolean;
  running: boolean;
  lastPollAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  lastImported: number;
};

export function startSupportImapPoller(store: TicketStore, config: SupportDeskConfig, settings: ImapSettings | null) {
  const status: PollerStatus = {
    configured: Boolean(settings),
    running: false,
    lastPollAt: null,
    lastSuccessAt: null,
    lastError: settings ? null : "SUPPORT_IMAP_HOST / SUPPORT_IMAP_USER / SUPPORT_IMAP_PASSWORD are not set on the VPS.",
    lastImported: 0
  };
  if (!settings) return { status, stop: () => undefined, pollNow: async () => status };

  const holder = `${os.hostname()}:${process.pid}`;
  const stateKey = `imap:${settings.user}:${settings.mailbox}`;
  let busy = false;
  let timer: NodeJS.Timeout | null = null;

  const pollOnce = async () => {
    if (busy) return status;
    if (!store.tryLease("imap-poller", holder, settings.pollMs * 3)) return status;
    busy = true;
    status.running = true;
    status.lastPollAt = new Date().toISOString();
    const client = new ImapFlow({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      auth: { user: settings.user, pass: settings.password },
      logger: false,
      socketTimeout: 60_000
    });
    client.on("error", (error: unknown) => {
      status.lastError = String((error as any)?.message ?? error);
    });
    let imported = 0;
    try {
      await client.connect();
      const mailbox = await client.mailboxOpen(settings.mailbox, { readOnly: true });
      const uidValidity = String(mailbox.uidValidity ?? "");
      const uidNext = Number(mailbox.uidNext ?? 1);
      let saved: { uidValidity?: string; lastUid?: number } = {};
      try {
        saved = JSON.parse(store.getState(stateKey) ?? "{}");
      } catch {
        saved = {};
      }

      let lastUid = Number(saved.lastUid ?? 0);
      let backfillSince: Date | null = null;
      if (!saved.uidValidity || saved.uidValidity !== uidValidity) {
        // First run (or the server renumbered the mailbox): start from "now", optionally importing recent mail.
        lastUid = Math.max(0, uidNext - 1);
        if (settings.backfillHours > 0) backfillSince = new Date(Date.now() - settings.backfillHours * 3600_000);
        store.setState(stateKey, JSON.stringify({ uidValidity, lastUid }));
      }

      const uids: number[] = [];
      if (backfillSince) {
        const found = await client.search({ since: backfillSince }, { uid: true });
        for (const uid of found || []) uids.push(Number(uid));
      }
      if (uidNext - 1 > lastUid) {
        const found = await client.search({ uid: `${lastUid + 1}:*` }, { uid: true });
        for (const uid of found || []) if (Number(uid) > lastUid) uids.push(Number(uid));
      }
      const ordered = Array.from(new Set(uids)).sort((a, b) => a - b);
      const backfilled = new Set(backfillSince ? ordered.filter((uid) => uid <= lastUid) : []);

      for (const uid of ordered) {
        const message = await client.fetchOne(String(uid), { source: true, size: true }, { uid: true });
        if (message && message.source && Number(message.size ?? message.source.length) <= MAX_SOURCE_BYTES) {
          try {
            const email = await parseRawEmail(message.source);
            const result = await ingestInboundEmail(store, config, email, { sendAcknowledgement: !backfilled.has(uid) });
            if (result.action === "created" || result.action === "appended") imported += 1;
          } catch (error) {
            // One unreadable message must not block the rest of the mailbox.
            config.log?.("[support-imap] could not import message", { uid, error: String((error as any)?.message ?? error) });
          }
        }
        if (uid > lastUid) {
          lastUid = uid;
          store.setState(stateKey, JSON.stringify({ uidValidity, lastUid }));
        }
      }
      status.lastSuccessAt = new Date().toISOString();
      status.lastError = null;
      status.lastImported = imported;
      if (imported) config.log?.("[support-imap] imported", { imported });
    } catch (error) {
      status.lastError = String((error as any)?.message ?? error);
      config.log?.("[support-imap] poll failed", { error: status.lastError });
    } finally {
      busy = false;
      status.running = false;
      try {
        await client.logout();
      } catch {
        client.close();
      }
    }
    return status;
  };

  const schedule = () => {
    timer = setTimeout(async () => {
      await pollOnce().catch(() => undefined);
      schedule();
    }, settings.pollMs);
    timer.unref?.();
  };
  void pollOnce().catch(() => undefined);
  schedule();

  return {
    status,
    stop: () => {
      if (timer) clearTimeout(timer);
    },
    pollNow: pollOnce
  };
}
