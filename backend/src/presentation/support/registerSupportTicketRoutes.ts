import type { Express } from "express";
import {
  addInternalNote,
  closeTicket,
  sendAgentReply,
  type AgentIdentity,
  type SupportDeskConfig
} from "../../shared/supportTickets/supportDesk";
import type { PollerStatus } from "../../shared/supportTickets/imapPoller";
import { TICKET_PRIORITIES, TICKET_STATUSES, type TicketPriority, type TicketStatus, type TicketStore } from "../../shared/supportTickets/ticketStore";

interface Deps {
  app: Express;
  store: TicketStore;
  config: SupportDeskConfig;
  poller: { status: PollerStatus; pollNow: () => Promise<PollerStatus> };
  /** Worker service key only: the Worker has already checked the agent is Own Support or an admin. */
  requireApiKey: (req: any, res: any) => boolean;
}

/** Agent identity the Worker attached after authenticating the session. */
function readAgent(req: any): AgentIdentity | null {
  const raw = String(req.header("x-vivi-support-agent") ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    const id = String(parsed?.id ?? "").trim();
    const name = String(parsed?.name ?? "").trim();
    const email = String(parsed?.email ?? "").trim().toLowerCase();
    if (!id && !name) return null;
    return { id, name: name || email || "Support agent", email };
  } catch {
    return null;
  }
}

export function registerSupportTicketRoutes(deps: Deps): void {
  const { app, store, config, poller, requireApiKey } = deps;
  const guard = (req: any, res: any) => {
    if (!requireApiKey(req, res)) {
      if (!res.headersSent) res.status(401).json({ error: "Unauthorized" });
      return null;
    }
    const agent = readAgent(req);
    if (!agent) {
      res.status(400).json({ error: "Support agent identity is required." });
      return null;
    }
    return agent;
  };

  app.get("/operational/support/status", (req, res) => {
    if (!guard(req, res)) return;
    res.json({
      mailbox: config.supportAddress,
      imap: poller.status,
      sending: { from: config.supportAddress, resendConfigured: Boolean(String(process.env.RESEND_API_KEY ?? "").trim()) }
    });
  });

  app.post("/operational/support/poll", async (req, res) => {
    if (!guard(req, res)) return;
    res.json({ imap: await poller.pollNow() });
  });

  app.get("/operational/support/tickets", (req, res) => {
    if (!guard(req, res)) return;
    const result = store.listTickets({
      status: String(req.query.status ?? ""),
      q: String(req.query.q ?? ""),
      assigneeId: String(req.query.assignee ?? ""),
      limit: Number(req.query.limit ?? 50),
      offset: Number(req.query.offset ?? 0)
    });
    res.json(result);
  });

  app.get("/operational/support/tickets/:id", (req, res) => {
    if (!guard(req, res)) return;
    const ticket = store.getTicket(String(req.params.id));
    if (!ticket) return res.status(404).json({ error: "Ticket not found." });
    res.json({ ticket, messages: store.readMessages(ticket.id) });
  });

  app.patch("/operational/support/tickets/:id", (req, res) => {
    const agent = guard(req, res);
    if (!agent) return;
    const body = req.body ?? {};
    const patch: Parameters<TicketStore["updateTicket"]>[1] = {};
    if (body.status !== undefined) {
      if (!TICKET_STATUSES.includes(body.status)) return res.status(400).json({ error: "Unknown status." });
      patch.status = body.status as TicketStatus;
    }
    if (body.priority !== undefined) {
      if (!TICKET_PRIORITIES.includes(body.priority)) return res.status(400).json({ error: "Unknown priority." });
      patch.priority = body.priority as TicketPriority;
    }
    if (body.assigneeId !== undefined) {
      patch.assigneeId = body.assigneeId ? String(body.assigneeId) : null;
      patch.assigneeName = body.assigneeId ? String(body.assigneeName ?? "").trim() || null : null;
    }
    const before = store.getTicket(String(req.params.id));
    if (!before) return res.status(404).json({ error: "Ticket not found." });
    const nowIso = new Date().toISOString();
    const ticket = store.updateTicket(before.id, patch, nowIso)!;
    const changes: string[] = [];
    if (patch.status && patch.status !== before.status) changes.push(`status ${before.status} → ${patch.status}`);
    if (patch.priority && patch.priority !== before.priority) changes.push(`priority ${before.priority} → ${patch.priority}`);
    if (patch.assigneeId !== undefined && patch.assigneeId !== before.assigneeId) {
      changes.push(patch.assigneeId ? `assigned to ${patch.assigneeName || patch.assigneeId}` : "unassigned");
    }
    if (changes.length) {
      store.insertMessage({
        ticketId: ticket.id,
        kind: "system",
        fromEmail: agent.email,
        fromName: agent.name,
        bodyText: `${agent.name} changed ${changes.join(", ")}.`,
        authorUserId: agent.id || null,
        createdAt: nowIso,
        deliveryStatus: "internal"
      });
    }
    res.json({ ticket: store.getTicket(ticket.id) });
  });

  app.post("/operational/support/tickets/:id/reply", async (req, res) => {
    const agent = guard(req, res);
    if (!agent) return;
    const body = req.body ?? {};
    const status = body.status && TICKET_STATUSES.includes(body.status) ? (body.status as TicketStatus) : undefined;
    const cc = Array.isArray(body.cc) ? body.cc.map((v: unknown) => String(v)) : undefined;
    const result = await sendAgentReply(store, config, { ticketId: String(req.params.id), body: String(body.body ?? ""), cc, status, agent });
    if (!result.ok) return res.status(result.status).json({ error: result.error, ticket: (result as any).ticket ?? null });
    res.json({ ticket: result.ticket, messages: store.readMessages(result.ticket.id) });
  });

  app.post("/operational/support/tickets/:id/close", async (req, res) => {
    const agent = guard(req, res);
    if (!agent) return;
    const result = await closeTicket(store, config, {
      ticketId: String(req.params.id),
      comment: String(req.body?.comment ?? ""),
      agent
    });
    if (!result.ok) return res.status(result.status).json({ error: result.error, ticket: (result as any).ticket ?? null });
    res.json({ ticket: result.ticket, messages: store.readMessages(result.ticket.id) });
  });

  app.post("/operational/support/tickets/:id/note", (req, res) => {
    const agent = guard(req, res);
    if (!agent) return;
    const result = addInternalNote(store, { ticketId: String(req.params.id), body: String(req.body?.body ?? ""), agent });
    if (!result.ok) return res.status(result.status).json({ error: result.error });
    res.json({ ticket: result.ticket, messages: store.readMessages(result.ticket.id) });
  });

  app.get("/operational/support/attachments/:id", (req, res) => {
    if (!guard(req, res)) return;
    const file = store.readAttachment(String(req.params.id));
    if (!file) return res.status(404).json({ error: "Attachment not found." });
    if (!file.content) return res.status(413).json({ error: "Attachment was too large to keep. Open it in the support@ mailbox." });
    const safeName = file.filename.replace(/[^\w.\- ()]+/g, "_");
    res.setHeader("content-type", file.contentType);
    res.setHeader("content-disposition", `attachment; filename="${safeName}"`);
    res.setHeader("x-content-type-options", "nosniff");
    res.send(file.content);
  });
}
