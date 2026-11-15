import crypto from "node:crypto";
import { formatTicketNumber, normalizeEmail, normalizeMessageId } from "./threading";

/**
 * Email support tickets, in their own SQLite file next to vivi.db.
 * Tickets are company-wide (the support@ inbox), not tenant data.
 */

export type TicketStatus = "open" | "pending" | "resolved" | "closed";
export type TicketPriority = "low" | "medium" | "high" | "urgent";
export type TicketMessageKind = "customer" | "agent" | "note" | "system";

export const TICKET_STATUSES: TicketStatus[] = ["open", "pending", "resolved", "closed"];
export const TICKET_PRIORITIES: TicketPriority[] = ["low", "medium", "high", "urgent"];

export type Ticket = {
  id: string;
  number: number;
  ref: string;
  subject: string;
  requesterEmail: string;
  requesterName: string;
  status: TicketStatus;
  priority: TicketPriority;
  assigneeId: string | null;
  assigneeName: string | null;
  cc: string[];
  createdAt: string;
  updatedAt: string;
  lastMessageAt: string;
  lastCustomerAt: string | null;
  lastAgentAt: string | null;
  messageCount: number;
  preview: string;
};

export type TicketAttachment = {
  id: string;
  messageId: string;
  filename: string;
  contentType: string;
  size: number;
};

export type TicketMessage = {
  id: string;
  ticketId: string;
  kind: TicketMessageKind;
  fromEmail: string;
  fromName: string;
  to: string[];
  cc: string[];
  subject: string;
  bodyText: string;
  messageId: string;
  authorUserId: string | null;
  createdAt: string;
  deliveryStatus: "received" | "sent" | "failed" | "internal";
  deliveryError: string | null;
  attachments: TicketAttachment[];
};

export type TicketListQuery = {
  status?: string;
  q?: string;
  assigneeId?: string;
  limit?: number;
  offset?: number;
};

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const json = (value: unknown) => JSON.stringify(value ?? []);
const parseList = (value: unknown): string[] => {
  try {
    const parsed = JSON.parse(String(value ?? "[]"));
    return Array.isArray(parsed) ? parsed.map((v) => String(v)).filter(Boolean) : [];
  } catch {
    return [];
  }
};

function rowToTicket(r: any): Ticket {
  return {
    id: String(r.id),
    number: Number(r.number),
    ref: formatTicketNumber(Number(r.number)),
    subject: String(r.subject ?? ""),
    requesterEmail: String(r.requester_email ?? ""),
    requesterName: String(r.requester_name ?? ""),
    status: (TICKET_STATUSES.includes(r.status) ? r.status : "open") as TicketStatus,
    priority: (TICKET_PRIORITIES.includes(r.priority) ? r.priority : "medium") as TicketPriority,
    assigneeId: r.assignee_id ? String(r.assignee_id) : null,
    assigneeName: r.assignee_name ? String(r.assignee_name) : null,
    cc: parseList(r.cc),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    lastMessageAt: String(r.last_message_at ?? r.updated_at),
    lastCustomerAt: r.last_customer_at ? String(r.last_customer_at) : null,
    lastAgentAt: r.last_agent_at ? String(r.last_agent_at) : null,
    messageCount: Number(r.message_count ?? 0),
    preview: String(r.preview ?? "")
  };
}

export type TicketStore = ReturnType<typeof createTicketStore>;

export function createTicketStore(Database: any, dbPath: string) {
  const db = new Database(dbPath);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec(`CREATE TABLE IF NOT EXISTS support_tickets (
    id TEXT PRIMARY KEY,
    number INTEGER NOT NULL UNIQUE,
    subject TEXT NOT NULL,
    requester_email TEXT NOT NULL,
    requester_name TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    priority TEXT NOT NULL DEFAULT 'medium',
    assignee_id TEXT,
    assignee_name TEXT,
    cc TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_message_at TEXT NOT NULL,
    last_customer_at TEXT,
    last_agent_at TEXT,
    message_count INTEGER NOT NULL DEFAULT 0,
    preview TEXT NOT NULL DEFAULT ''
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS support_tickets_status ON support_tickets (status, last_message_at)`);
  db.exec(`CREATE INDEX IF NOT EXISTS support_tickets_requester ON support_tickets (requester_email)`);
  db.exec(`CREATE TABLE IF NOT EXISTS support_ticket_messages (
    id TEXT PRIMARY KEY,
    ticket_id TEXT NOT NULL REFERENCES support_tickets(id),
    kind TEXT NOT NULL,
    from_email TEXT NOT NULL DEFAULT '',
    from_name TEXT NOT NULL DEFAULT '',
    to_list TEXT NOT NULL DEFAULT '[]',
    cc_list TEXT NOT NULL DEFAULT '[]',
    subject TEXT NOT NULL DEFAULT '',
    body_text TEXT NOT NULL DEFAULT '',
    message_id TEXT,
    author_user_id TEXT,
    created_at TEXT NOT NULL,
    delivery_status TEXT NOT NULL DEFAULT 'received',
    delivery_error TEXT
  )`);
  // A Message-ID is stored once: re-polling the mailbox, or several VPS processes polling it, cannot duplicate mail.
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS support_ticket_messages_mid ON support_ticket_messages (message_id) WHERE message_id IS NOT NULL`);
  db.exec(`CREATE INDEX IF NOT EXISTS support_ticket_messages_ticket ON support_ticket_messages (ticket_id, created_at)`);
  db.exec(`CREATE TABLE IF NOT EXISTS support_ticket_attachments (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES support_ticket_messages(id),
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    content BLOB
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS support_ticket_attachments_msg ON support_ticket_attachments (message_id)`);
  db.exec(`CREATE TABLE IF NOT EXISTS support_state (k TEXT PRIMARY KEY, v TEXT NOT NULL, updated_at TEXT NOT NULL)`);

  const nextNumber = () => {
    const row = db.prepare("SELECT MAX(number) AS n FROM support_tickets").get() as { n: number | null };
    const base = Number(process.env.SUPPORT_TICKET_START ?? 1000) || 1000;
    return Math.max(Number(row?.n ?? 0), base) + 1;
  };

  const readMessages = (ticketId: string): TicketMessage[] => {
    const rows = db
      .prepare("SELECT * FROM support_ticket_messages WHERE ticket_id = ? ORDER BY created_at ASC, rowid ASC")
      .all(ticketId) as any[];
    const attachments = db
      .prepare(
        `SELECT a.id, a.message_id, a.filename, a.content_type, a.size FROM support_ticket_attachments a
         JOIN support_ticket_messages m ON m.id = a.message_id WHERE m.ticket_id = ?`
      )
      .all(ticketId) as any[];
    const byMessage = new Map<string, TicketAttachment[]>();
    for (const a of attachments) {
      const list = byMessage.get(a.message_id) ?? [];
      list.push({ id: a.id, messageId: a.message_id, filename: a.filename, contentType: a.content_type, size: Number(a.size) });
      byMessage.set(a.message_id, list);
    }
    return rows.map((r) => ({
      id: String(r.id),
      ticketId: String(r.ticket_id),
      kind: r.kind as TicketMessageKind,
      fromEmail: String(r.from_email ?? ""),
      fromName: String(r.from_name ?? ""),
      to: parseList(r.to_list),
      cc: parseList(r.cc_list),
      subject: String(r.subject ?? ""),
      bodyText: String(r.body_text ?? ""),
      messageId: String(r.message_id ?? ""),
      authorUserId: r.author_user_id ? String(r.author_user_id) : null,
      createdAt: String(r.created_at),
      deliveryStatus: r.delivery_status,
      deliveryError: r.delivery_error ? String(r.delivery_error) : null,
      attachments: byMessage.get(String(r.id)) ?? []
    }));
  };

  const getTicket = (id: string): Ticket | null => {
    const row = db.prepare("SELECT * FROM support_tickets WHERE id = ?").get(String(id ?? ""));
    return row ? rowToTicket(row) : null;
  };

  const getTicketByNumber = (num: number): Ticket | null => {
    const row = db.prepare("SELECT * FROM support_tickets WHERE number = ?").get(Math.floor(num));
    return row ? rowToTicket(row) : null;
  };

  /** Ticket that already holds one of these Message-IDs (In-Reply-To / References). */
  const findTicketByMessageIds = (ids: string[]): Ticket | null => {
    const list = ids.map(normalizeMessageId).filter(Boolean).slice(0, 50);
    if (!list.length) return null;
    const placeholders = list.map(() => "?").join(",");
    const row = db
      .prepare(
        `SELECT t.* FROM support_ticket_messages m JOIN support_tickets t ON t.id = m.ticket_id
         WHERE m.message_id IN (${placeholders}) ORDER BY m.created_at DESC LIMIT 1`
      )
      .get(...list);
    return row ? rowToTicket(row) : null;
  };

  const hasMessageId = (messageId: string) => {
    const id = normalizeMessageId(messageId);
    if (!id) return false;
    return Boolean(db.prepare("SELECT 1 FROM support_ticket_messages WHERE message_id = ?").get(id));
  };

  const insertMessage = db.transaction(
    (input: {
      ticketId: string;
      kind: TicketMessageKind;
      fromEmail?: string;
      fromName?: string;
      to?: string[];
      cc?: string[];
      subject?: string;
      bodyText: string;
      messageId?: string | null;
      authorUserId?: string | null;
      createdAt: string;
      deliveryStatus: TicketMessage["deliveryStatus"];
      deliveryError?: string | null;
      attachments?: Array<{ filename: string; contentType: string; content: Buffer }>;
      ticketPatch?: Partial<{ status: TicketStatus }>;
    }) => {
      const id = crypto.randomUUID();
      const mid = input.messageId ? normalizeMessageId(input.messageId) : null;
      db.prepare(
        `INSERT INTO support_ticket_messages
         (id, ticket_id, kind, from_email, from_name, to_list, cc_list, subject, body_text, message_id, author_user_id, created_at, delivery_status, delivery_error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.ticketId,
        input.kind,
        normalizeEmail(input.fromEmail),
        String(input.fromName ?? "").slice(0, 200),
        json(input.to),
        json(input.cc),
        String(input.subject ?? "").slice(0, 500),
        String(input.bodyText ?? ""),
        mid,
        input.authorUserId ?? null,
        input.createdAt,
        input.deliveryStatus,
        input.deliveryError ?? null
      );
      for (const file of input.attachments ?? []) {
        const tooBig = file.content.length > MAX_ATTACHMENT_BYTES;
        db.prepare(
          `INSERT INTO support_ticket_attachments (id, message_id, filename, content_type, size, content) VALUES (?, ?, ?, ?, ?, ?)`
        ).run(
          crypto.randomUUID(),
          id,
          String(file.filename || "attachment").slice(0, 200),
          String(file.contentType || "application/octet-stream").slice(0, 120),
          file.content.length,
          tooBig ? null : file.content
        );
      }
      const preview = input.kind === "note" || input.kind === "system" ? null : String(input.bodyText ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
      const sets = ["updated_at = @now", "message_count = message_count + 1"];
      if (input.kind !== "system") sets.push("last_message_at = @now");
      if (preview) sets.push("preview = @preview");
      if (input.kind === "customer") sets.push("last_customer_at = @now");
      if (input.kind === "agent") sets.push("last_agent_at = @now");
      if (input.ticketPatch?.status) sets.push("status = @status");
      db.prepare(`UPDATE support_tickets SET ${sets.join(", ")} WHERE id = @id`).run({
        id: input.ticketId,
        now: input.createdAt,
        preview,
        status: input.ticketPatch?.status ?? null
      });
      return id;
    }
  );

  const createTicket = db.transaction(
    (input: { subject: string; requesterEmail: string; requesterName: string; cc?: string[]; createdAt: string; status?: TicketStatus }) => {
      const id = crypto.randomUUID();
      const number = nextNumber();
      db.prepare(
        `INSERT INTO support_tickets (id, number, subject, requester_email, requester_name, status, priority, cc, created_at, updated_at, last_message_at)
         VALUES (?, ?, ?, ?, ?, ?, 'medium', ?, ?, ?, ?)`
      ).run(
        id,
        number,
        String(input.subject ?? "").slice(0, 500) || "(no subject)",
        normalizeEmail(input.requesterEmail),
        String(input.requesterName ?? "").slice(0, 200),
        input.status ?? "open",
        json(input.cc),
        input.createdAt,
        input.createdAt,
        input.createdAt
      );
      return getTicket(id)!;
    }
  );

  const updateTicket = (
    id: string,
    patch: Partial<{ status: TicketStatus; priority: TicketPriority; assigneeId: string | null; assigneeName: string | null; cc: string[] }>,
    nowIso: string
  ): Ticket | null => {
    const current = getTicket(id);
    if (!current) return null;
    const next = {
      status: patch.status && TICKET_STATUSES.includes(patch.status) ? patch.status : current.status,
      priority: patch.priority && TICKET_PRIORITIES.includes(patch.priority) ? patch.priority : current.priority,
      assigneeId: patch.assigneeId !== undefined ? patch.assigneeId || null : current.assigneeId,
      assigneeName: patch.assigneeName !== undefined ? patch.assigneeName || null : current.assigneeName,
      cc: patch.cc !== undefined ? patch.cc : current.cc
    };
    db.prepare(
      `UPDATE support_tickets SET status = ?, priority = ?, assignee_id = ?, assignee_name = ?, cc = ?, updated_at = ? WHERE id = ?`
    ).run(next.status, next.priority, next.assigneeId, next.assigneeName, json(next.cc), nowIso, id);
    return getTicket(id);
  };

  const listTickets = (query: TicketListQuery) => {
    const where: string[] = [];
    const params: any[] = [];
    const status = String(query.status ?? "").trim().toLowerCase();
    if (status === "active" || !status) where.push("status IN ('open','pending')");
    else if (status !== "all") {
      const list = status.split(",").filter((s) => TICKET_STATUSES.includes(s as TicketStatus));
      if (list.length) {
        where.push(`status IN (${list.map(() => "?").join(",")})`);
        params.push(...list);
      }
    }
    const assignee = String(query.assigneeId ?? "").trim();
    if (assignee === "unassigned") where.push("assignee_id IS NULL");
    else if (assignee) {
      where.push("assignee_id = ?");
      params.push(assignee);
    }
    const q = String(query.q ?? "").trim().toLowerCase();
    if (q) {
      const num = Number(q.replace(/^#?vt-?/i, ""));
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(
        `(lower(subject) LIKE ? ESCAPE '\\' OR requester_email LIKE ? ESCAPE '\\' OR lower(requester_name) LIKE ? ESCAPE '\\'${
          Number.isSafeInteger(num) && num > 0 ? " OR number = ?" : ""
        })`
      );
      params.push(like, like, like);
      if (Number.isSafeInteger(num) && num > 0) params.push(num);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const limit = Math.max(1, Math.min(200, Number(query.limit ?? 50) || 50));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);
    const rows = db
      .prepare(`SELECT * FROM support_tickets ${clause} ORDER BY last_message_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, offset) as any[];
    const total = (db.prepare(`SELECT COUNT(*) AS c FROM support_tickets ${clause}`).get(...params) as any)?.c ?? 0;
    const countRows = db.prepare(`SELECT status, COUNT(*) AS c FROM support_tickets GROUP BY status`).all() as any[];
    const counts: Record<string, number> = { open: 0, pending: 0, resolved: 0, closed: 0, unassigned: 0 };
    for (const r of countRows) counts[String(r.status)] = Number(r.c);
    counts.unassigned = Number(
      (db.prepare(`SELECT COUNT(*) AS c FROM support_tickets WHERE assignee_id IS NULL AND status IN ('open','pending')`).get() as any)?.c ?? 0
    );
    return { tickets: rows.map(rowToTicket), total: Number(total), counts };
  };

  const readAttachment = (id: string) => {
    const row = db
      .prepare("SELECT filename, content_type, size, content FROM support_ticket_attachments WHERE id = ?")
      .get(String(id ?? "")) as any;
    if (!row) return null;
    return {
      filename: String(row.filename),
      contentType: String(row.content_type),
      size: Number(row.size),
      content: row.content ? Buffer.from(row.content) : null
    };
  };

  const getState = (key: string): string | null => {
    const row = db.prepare("SELECT v FROM support_state WHERE k = ?").get(key) as { v?: string } | undefined;
    return row?.v ?? null;
  };
  const setState = (key: string, value: string) => {
    db.prepare(
      `INSERT INTO support_state (k, v, updated_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, updated_at = excluded.updated_at`
    ).run(key, value, new Date().toISOString());
  };

  /** Single-poller lease shared by every VPS process on this database file. */
  const tryLease = (name: string, holder: string, ttlMs: number) => {
    const now = Date.now();
    return db.transaction(() => {
      const raw = getState(`lease:${name}`);
      let current: { holder?: string; until?: number } = {};
      try {
        current = raw ? JSON.parse(raw) : {};
      } catch {
        current = {};
      }
      if (current.holder && current.holder !== holder && Number(current.until ?? 0) > now) return false;
      setState(`lease:${name}`, JSON.stringify({ holder, until: now + ttlMs }));
      return true;
    })();
  };

  return {
    db,
    getTicket,
    getTicketByNumber,
    findTicketByMessageIds,
    hasMessageId,
    createTicket,
    insertMessage,
    updateTicket,
    listTickets,
    readMessages,
    readAttachment,
    getState,
    setState,
    tryLease
  };
}
