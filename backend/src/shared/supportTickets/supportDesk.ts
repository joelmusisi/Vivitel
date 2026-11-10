import crypto from "node:crypto";
import {
  cleanSubject,
  extractTicketNumber,
  formatTicketNumber,
  htmlToText,
  isAutomatedEmail,
  isStaffEmail,
  normalizeEmail,
  normalizeMessageId,
  parseMessageIds,
  stripQuotedReply,
  ticketSubjectTag
} from "./threading";
import type { Ticket, TicketStatus, TicketStore } from "./ticketStore";

export type InboundEmail = {
  messageId: string;
  inReplyTo: string;
  references: string[];
  subject: string;
  from: { email: string; name: string };
  replyTo: { email: string; name: string } | null;
  to: string[];
  cc: string[];
  date: string;
  text: string;
  html: string;
  headers: Record<string, string | undefined>;
  attachments: Array<{ filename: string; contentType: string; content: Buffer }>;
};

export type OutboundMail = {
  from: string;
  to: string[];
  cc?: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
};

export type SupportDeskConfig = {
  /** Address customers write to and see replies from. */
  supportAddress: string;
  supportName: string;
  staffDomains: string[];
  /** Addresses we send from: mail from these is our own and is never ingested as a customer message. */
  ownAddresses: string[];
  sendMail: (mail: OutboundMail) => Promise<void>;
  log?: (message: string, extra?: unknown) => void;
};

export type IngestResult =
  | { action: "duplicate" }
  | { action: "ignored"; reason: string }
  | { action: "created" | "appended"; ticket: Ticket; acknowledged: boolean; ackError?: string };

const escapeHtml = (value: string) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

function textToHtml(text: string) {
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.55;color:#111827">${escapeHtml(text)
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 12px">${p.replace(/\n/g, "<br>")}</p>`)
    .join("")}</div>`;
}

function newMessageId(ticketNumber: number, supportAddress: string) {
  const domain = (supportAddress.split("@")[1] || "vivitelematics.com").toLowerCase();
  return `<${formatTicketNumber(ticketNumber).toLowerCase()}.${crypto.randomUUID()}@${domain}>`;
}

export function outgoingSubject(ticket: Pick<Ticket, "number" | "subject">) {
  return `${ticketSubjectTag(ticket.number)} ${cleanSubject(ticket.subject)}`;
}

/** Name for "Dear …": the sender's first name, else the part of their address before the @. */
export function greetingName(name: string, email: string) {
  const n = String(name ?? "").replace(/["']/g, "").trim();
  if (n && !n.includes("@")) {
    // "Lee, Ann" → "Ann"; "Ann Lee" → "Ann"
    const first = n.includes(",") ? n.split(",")[1]?.trim().split(/\s+/)[0] : n.split(/\s+/)[0];
    if (first) return first;
  }
  const local = String(email ?? "").split("@")[0]?.trim();
  return local || "Customer";
}

const MAX_ISSUE_CHARS = 4000;

export function buildAcknowledgement(ticket: Ticket, issueText = "") {
  const ref = formatTicketNumber(ticket.number);
  let issue = stripQuotedReply(String(issueText ?? "")).trim();
  if (issue.length > MAX_ISSUE_CHARS) issue = `${issue.slice(0, MAX_ISSUE_CHARS).trimEnd()}…`;
  const text =
    `Dear ${greetingName(ticket.requesterName, ticket.requesterEmail)},\n\n` +
    `Thank you for reaching out to the Vivi Telematics customer service team.\n` +
    `A support case number ${ref} has been created and we are currently looking into it.\n\n` +
    `Issue Description - ${issue || cleanSubject(ticket.subject)}\n\n` +
    `A member of our team will connect with you shortly. In the meantime, if you have any additional information that you think would assist, please feel free to share it by responding to this email.\n\n` +
    `Regards,\n\n` +
    `Vivi Telematics Customer Service\n`;
  return { subject: outgoingSubject(ticket), text };
}

function threadHeaders(store: TicketStore, ticketId: string, ownMessageId: string) {
  const messages = store.readMessages(ticketId).filter((m) => m.messageId && m.kind !== "note" && m.kind !== "system");
  const ids = messages.map((m) => m.messageId).filter(Boolean);
  const lastInbound = [...messages].reverse().find((m) => m.kind === "customer" || m.deliveryStatus === "received");
  const headers: Record<string, string> = { "Message-ID": ownMessageId };
  if (lastInbound?.messageId) headers["In-Reply-To"] = lastInbound.messageId;
  if (ids.length) headers.References = ids.slice(-20).join(" ");
  return headers;
}

/**
 * Store one email from the support@ inbox on the right ticket.
 * New requests from customers get an automatic acknowledgement with their ticket number.
 */
export async function ingestInboundEmail(
  store: TicketStore,
  config: SupportDeskConfig,
  email: InboundEmail,
  options: { sendAcknowledgement?: boolean } = {}
): Promise<IngestResult> {
  const messageId = normalizeMessageId(email.messageId) || `<generated.${crypto.randomUUID()}@vivi.local>`;
  if (store.hasMessageId(messageId)) return { action: "duplicate" };

  const fromEmail = normalizeEmail(email.from.email);
  if (!fromEmail) return { action: "ignored", reason: "no sender" };
  if (config.ownAddresses.map(normalizeEmail).includes(fromEmail) && !email.headers["x-vivi-forwarded"]) {
    // Our own acknowledgement or reply came back (e.g. the customer put support@ on CC).
    return { action: "ignored", reason: "own message" };
  }

  const automated = isAutomatedEmail({ from: fromEmail, headers: email.headers, subject: email.subject });
  const fromStaff = isStaffEmail(fromEmail, config.staffDomains);
  const body = (email.text || htmlToText(email.html) || "").trim();
  const nowIso = new Date().toISOString();
  const createdAt = Number.isFinite(Date.parse(email.date)) ? new Date(email.date).toISOString() : nowIso;
  const supportAddr = normalizeEmail(config.supportAddress);
  const otherRecipients = (list: string[]) =>
    Array.from(new Set(list.map(normalizeEmail).filter((e) => e && e !== supportAddr && !config.ownAddresses.map(normalizeEmail).includes(e))));

  // 1) Ticket tag in the subject, 2) reply headers. Subject text on its own never joins a ticket.
  const taggedNumber = extractTicketNumber(email.subject);
  let ticket: Ticket | null = taggedNumber ? store.getTicketByNumber(taggedNumber) : null;
  if (!ticket) ticket = store.findTicketByMessageIds(parseMessageIds(email.inReplyTo, email.references));

  if (ticket) {
    const kind = fromStaff ? "agent" : "customer";
    let status: TicketStatus | undefined;
    if (!automated) {
      if (kind === "customer" && ticket.status !== "open") status = "open";
      if (kind === "agent" && ticket.status === "open") status = "pending";
    }
    try {
      store.insertMessage({
        ticketId: ticket.id,
        kind,
        fromEmail,
        fromName: email.from.name,
        to: email.to,
        cc: email.cc,
        subject: email.subject,
        bodyText: body,
        messageId,
        createdAt,
        deliveryStatus: "received",
        attachments: email.attachments,
        ticketPatch: status ? { status } : undefined
      });
    } catch (error) {
      if (String((error as any)?.code ?? "").includes("CONSTRAINT")) return { action: "duplicate" };
      throw error;
    }
    // Anyone the customer copied in stays on the ticket's CC for agent replies.
    if (kind === "customer") {
      const extraCc = otherRecipients([...email.to, ...email.cc]).filter(
        (e) => e !== ticket!.requesterEmail && !isStaffEmail(e, config.staffDomains)
      );
      const merged = Array.from(new Set([...ticket.cc, ...extraCc])).slice(0, 10);
      if (merged.length !== ticket.cc.length) store.updateTicket(ticket.id, { cc: merged }, nowIso);
    }
    return { action: "appended", ticket: store.getTicket(ticket.id)!, acknowledged: false };
  }

  // New request. A web form sends from no-reply with the customer in Reply-To.
  const requester =
    email.replyTo?.email && !isStaffEmail(email.replyTo.email, config.staffDomains) ? email.replyTo : email.from;
  const requesterEmail = normalizeEmail(requester.email) || fromEmail;
  let created: Ticket;
  try {
    created = store.createTicket({
      subject: cleanSubject(email.subject),
      requesterEmail,
      requesterName: requester.name || "",
      cc: otherRecipients(email.cc).filter((e) => e !== requesterEmail && !isStaffEmail(e, config.staffDomains)).slice(0, 10),
      createdAt
    });
    store.insertMessage({
      ticketId: created.id,
      kind: "customer",
      fromEmail,
      fromName: email.from.name,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
      bodyText: body,
      messageId,
      createdAt,
      deliveryStatus: "received",
      attachments: email.attachments
    });
  } catch (error) {
    if (String((error as any)?.code ?? "").includes("CONSTRAINT") && store.hasMessageId(messageId)) return { action: "duplicate" };
    throw error;
  }

  const shouldAck =
    options.sendAcknowledgement !== false &&
    !automated &&
    !isStaffEmail(requesterEmail, config.staffDomains) &&
    !config.ownAddresses.map(normalizeEmail).includes(requesterEmail);
  if (!shouldAck) return { action: "created", ticket: store.getTicket(created.id)!, acknowledged: false };

  const ack = buildAcknowledgement(created, body);
  const ackMessageId = newMessageId(created.number, config.supportAddress);
  const headers: Record<string, string> = {
    "Message-ID": ackMessageId,
    "In-Reply-To": messageId,
    References: messageId,
    "Auto-Submitted": "auto-replied",
    "X-Auto-Response-Suppress": "All"
  };
  let ackError: string | undefined;
  try {
    await config.sendMail({
      from: `${config.supportName} <${config.supportAddress}>`,
      to: [requesterEmail],
      replyTo: config.supportAddress,
      subject: ack.subject,
      text: ack.text,
      html: textToHtml(ack.text),
      headers
    });
  } catch (error) {
    ackError = String((error as any)?.message ?? error);
    config.log?.("[support-desk] acknowledgement failed", { ticket: created.number, error: ackError });
  }
  store.insertMessage({
    ticketId: created.id,
    kind: "system",
    fromEmail: config.supportAddress,
    fromName: config.supportName,
    to: [requesterEmail],
    subject: ack.subject,
    bodyText: ackError
      ? `Automatic acknowledgement could not be sent: ${ackError}`
      : `Automatic acknowledgement sent to ${requesterEmail}.`,
    messageId: ackError ? null : ackMessageId,
    createdAt: new Date().toISOString(),
    deliveryStatus: ackError ? "failed" : "sent",
    deliveryError: ackError ?? null
  });
  return { action: "created", ticket: store.getTicket(created.id)!, acknowledged: !ackError, ackError };
}

export type AgentIdentity = { id: string; name: string; email: string };

/** Agent reply from the Support Centre: emailed to the requester (and CC) on the same ticket thread. */
export async function sendAgentReply(
  store: TicketStore,
  config: SupportDeskConfig,
  input: { ticketId: string; body: string; cc?: string[]; status?: TicketStatus; agent: AgentIdentity }
) {
  const ticket = store.getTicket(input.ticketId);
  if (!ticket) return { ok: false as const, status: 404, error: "Ticket not found." };
  const body = String(input.body ?? "").trim();
  if (!body) return { ok: false as const, status: 400, error: "Reply text is required." };
  const cc = Array.from(
    new Set([...(input.cc ?? ticket.cc)].map(normalizeEmail).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e !== ticket.requesterEmail))
  ).slice(0, 10);
  const ref = formatTicketNumber(ticket.number);
  const agentName = String(input.agent.name ?? "").trim() || "Vivi Telematics Support";
  const text = `${body}\n\n--\n${agentName}\nVivi Telematics Support\nTicket ${ref} · Reply to this email to continue the conversation.\n`;
  const ownMessageId = newMessageId(ticket.number, config.supportAddress);
  const headers = threadHeaders(store, ticket.id, ownMessageId);
  let deliveryError: string | null = null;
  try {
    await config.sendMail({
      from: `${agentName} - ${config.supportName} <${config.supportAddress}>`,
      to: [ticket.requesterEmail],
      cc,
      replyTo: config.supportAddress,
      subject: outgoingSubject(ticket),
      text,
      html: textToHtml(text),
      headers
    });
  } catch (error) {
    deliveryError = String((error as any)?.message ?? error);
  }
  const nowIso = new Date().toISOString();
  const nextStatus: TicketStatus = deliveryError ? ticket.status : input.status ?? "pending";
  store.insertMessage({
    ticketId: ticket.id,
    kind: "agent",
    fromEmail: config.supportAddress,
    fromName: agentName,
    to: [ticket.requesterEmail],
    cc,
    subject: outgoingSubject(ticket),
    bodyText: body,
    messageId: deliveryError ? null : ownMessageId,
    authorUserId: input.agent.id || null,
    createdAt: nowIso,
    deliveryStatus: deliveryError ? "failed" : "sent",
    deliveryError,
    ticketPatch: { status: nextStatus }
  });
  // Replying picks the ticket up if nobody owns it yet.
  if (!ticket.assigneeId && input.agent.id) {
    store.updateTicket(ticket.id, { assigneeId: input.agent.id, assigneeName: agentName, cc }, nowIso);
  } else if (cc.join(",") !== ticket.cc.join(",")) {
    store.updateTicket(ticket.id, { cc }, nowIso);
  }
  if (deliveryError) return { ok: false as const, status: 502, error: `Reply saved but the email was not sent: ${deliveryError}`, ticket: store.getTicket(ticket.id) };
  return { ok: true as const, ticket: store.getTicket(ticket.id)! };
}

export function addInternalNote(store: TicketStore, input: { ticketId: string; body: string; agent: AgentIdentity }) {
  const ticket = store.getTicket(input.ticketId);
  if (!ticket) return { ok: false as const, status: 404, error: "Ticket not found." };
  const body = String(input.body ?? "").trim();
  if (!body) return { ok: false as const, status: 400, error: "Note text is required." };
  store.insertMessage({
    ticketId: ticket.id,
    kind: "note",
    fromEmail: input.agent.email,
    fromName: input.agent.name,
    bodyText: body,
    authorUserId: input.agent.id || null,
    createdAt: new Date().toISOString(),
    deliveryStatus: "internal"
  });
  return { ok: true as const, ticket: store.getTicket(ticket.id)! };
}

/** Resend sender used on the VPS. Sending from support@vivitelematics.com needs that domain verified in Resend. */
export function createResendSender(apiKey: string) {
  return async (mail: OutboundMail) => {
    if (!apiKey) throw new Error("RESEND_API_KEY is not configured on the VPS.");
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: mail.from,
        to: mail.to,
        ...(mail.cc?.length ? { cc: mail.cc } : {}),
        ...(mail.replyTo ? { reply_to: [mail.replyTo] } : {}),
        subject: mail.subject,
        text: mail.text,
        html: mail.html,
        headers: mail.headers
      })
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Resend ${response.status}: ${detail || response.statusText}`);
    }
  };
}
