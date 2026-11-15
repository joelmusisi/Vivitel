/**
 * Email → ticket threading rules for the support@ inbox.
 *
 * One conversation keeps one ticket number:
 *   1. A "[#VT-1234]" tag in the subject wins (customer or agent replied to one of our emails).
 *   2. Otherwise In-Reply-To / References pointing at a message already on a ticket.
 *   3. Otherwise it is a new request and gets a new ticket, even when the subject matches
 *      an older ticket ("Help", "Invoice"...). Subject text alone never merges two requests.
 */

export const TICKET_PREFIX = "VT";

export function formatTicketNumber(num: number) {
  return `${TICKET_PREFIX}-${Math.floor(num)}`;
}

export function ticketSubjectTag(num: number) {
  return `[#${formatTicketNumber(num)}]`;
}

/** Ticket number from a "[#VT-1234]" / "#VT-1234" tag in a subject, or null. */
export function extractTicketNumber(subject: string): number | null {
  const match = String(subject ?? "").match(new RegExp(`\\[?#\\s*${TICKET_PREFIX}-(\\d{1,9})\\]?`, "i"));
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

/** Subject without reply/forward prefixes and without our ticket tag. */
export function cleanSubject(subject: string): string {
  let out = String(subject ?? "").replace(new RegExp(`\\[?#\\s*${TICKET_PREFIX}-\\d{1,9}\\]?`, "gi"), " ");
  // Strip any run of "Re:", "Fwd:", "FW:", "AW:", "SV:", "Antw:" (with optional [n]) at the start.
  const prefix = /^\s*(re|fw|fwd|aw|sv|wg|antw|tr|rif|r)\s*(\[\d+\])?\s*:\s*/i;
  while (prefix.test(out)) out = out.replace(prefix, "");
  out = out.replace(/\s+/g, " ").trim();
  return out || "(no subject)";
}

/** Message-ID values from In-Reply-To / References headers, normalised to "<id>" lower case. */
export function parseMessageIds(...values: Array<string | string[] | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const parts = Array.isArray(value) ? value : [value];
    for (const part of parts) {
      for (const match of String(part ?? "").matchAll(/<[^<>\s]+>/g)) {
        const id = match[0].toLowerCase();
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(id);
      }
    }
  }
  return out;
}

export function normalizeMessageId(value: string | null | undefined): string {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const ids = parseMessageIds(raw);
  if (ids.length) return ids[0];
  return `<${raw.replace(/^<|>$/g, "").toLowerCase()}>`;
}

export function normalizeEmail(value: string | null | undefined): string {
  return String(value ?? "").trim().toLowerCase();
}

/**
 * Out-of-office replies, bounces and mailing lists. They may join an existing ticket,
 * but never trigger an automatic reply (that is how mail loops start).
 */
export function isAutomatedEmail(input: {
  from: string;
  headers: Record<string, string | undefined>;
  subject?: string;
}): boolean {
  const from = normalizeEmail(input.from);
  if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|bounce[s]?)@/.test(from)) return true;
  const h = (name: string) => String(input.headers[name] ?? "").trim().toLowerCase();
  const autoSubmitted = h("auto-submitted");
  if (autoSubmitted && autoSubmitted !== "no") return true;
  if (/^(bulk|junk|list|auto_reply)$/.test(h("precedence"))) return true;
  if (h("x-autoreply") || h("x-autorespond") || h("x-auto-response-suppress").includes("all")) return true;
  if (h("list-id") || h("list-unsubscribe")) return true;
  if (/^(auto(matic)?[ -]?reply|out of (the )?office|undeliverable|delivery status notification|mail delivery failed)/i.test(String(input.subject ?? "").trim())) {
    return true;
  }
  return false;
}

/** Staff write from these domains (their company mailbox); their mail counts as an agent reply. */
export function parseStaffDomains(raw: string | undefined): string[] {
  const list = String(raw ?? "vivitelematics.com,vivitelematics.ca")
    .split(/[,;\s]+/)
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  return Array.from(new Set(list));
}

export function isStaffEmail(email: string, staffDomains: string[], staffEmails: string[] = []): boolean {
  const e = normalizeEmail(email);
  if (!e) return false;
  if (staffEmails.map(normalizeEmail).includes(e)) return true;
  const domain = e.split("@")[1] ?? "";
  return staffDomains.includes(domain);
}

/** Reply text without the quoted history most mail clients append. Used for previews only. */
export function stripQuotedReply(text: string): string {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*>/.test(line)) break;
    if (/^\s*On .{3,200}wrote:\s*$/i.test(line)) break;
    // "On Mon, 1 Jan 2026 at 10:00, Name <a@b>" + next line "wrote:" (Gmail wraps).
    if (/^\s*On .{3,200}$/i.test(line) && /^\s*.{0,120}wrote:\s*$/i.test(lines[i + 1] ?? "")) break;
    if (/^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line)) break;
    if (/^\s*From:\s.+/i.test(line) && /^\s*(Sent|Date):\s.+/i.test(lines[i + 1] ?? "")) break;
    if (/^_{20,}\s*$/.test(line)) break;
    out.push(line);
  }
  const trimmed = out.join("\n").trim();
  return trimmed || String(text ?? "").trim();
}

/** Plain text from an HTML body, for mail that has no text part. */
export function htmlToText(html: string): string {
  return String(html ?? "")
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "• ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
