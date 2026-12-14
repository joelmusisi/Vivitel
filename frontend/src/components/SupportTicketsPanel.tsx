import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "./SupportTicketsPanel.css";
import { usePageRefresh } from "../utils/pageRefresh";
import {
  addSupportTicketNote,
  closeSupportTicket,
  downloadSupportTicketAttachment,
  getSupportDeskStatus,
  getSupportTicket,
  listSupportTickets,
  pollSupportMailboxNow,
  replyToSupportTicket,
  updateSupportTicket,
  type SupportAgent,
  type SupportDeskStatus,
  type SupportTicket,
  type SupportTicketMessage,
  type SupportTicketPriority,
  type SupportTicketStatus
} from "../utils/api";

const STATUS_FILTERS: Array<{ key: string; label: string; countKeys: string[] }> = [
  { key: "active", label: "Open & pending", countKeys: ["open", "pending"] },
  { key: "open", label: "Open", countKeys: ["open"] },
  { key: "pending", label: "Pending", countKeys: ["pending"] },
  { key: "resolved", label: "Resolved", countKeys: ["resolved"] },
  { key: "closed", label: "Closed", countKeys: ["closed"] },
  { key: "all", label: "All", countKeys: ["open", "pending", "resolved", "closed"] }
];

const STATUS_LABELS: Record<SupportTicketStatus, string> = {
  open: "Open",
  pending: "Pending",
  resolved: "Resolved",
  closed: "Closed"
};
const PRIORITIES: SupportTicketPriority[] = ["low", "medium", "high", "urgent"];
const NARROW_QUERY = "(max-width: 700px)";

function timeAgo(iso: string) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diff = Math.max(0, Date.now() - ms);
  const min = Math.round(diff / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return new Date(ms).toLocaleDateString();
}

function formatWhen(iso: string) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : iso;
}

/** Split a message into the new text and the quoted history mail clients append. */
function splitQuoted(text: string): { main: string; quoted: string } {
  const lines = String(text ?? "").replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const next = lines[i + 1] ?? "";
    const startsQuote =
      /^\s*>/.test(line) ||
      /^\s*On .{3,200}wrote:\s*$/i.test(line) ||
      (/^\s*On .{3,200}$/i.test(line) && /^\s*.{0,120}wrote:\s*$/i.test(next)) ||
      /^\s*-{2,}\s*Original Message\s*-{2,}/i.test(line) ||
      (/^\s*From:\s.+/i.test(line) && /^\s*(Sent|Date):\s.+/i.test(next)) ||
      /^_{20,}\s*$/.test(line);
    if (startsQuote && i > 0) {
      return { main: lines.slice(0, i).join("\n").trim(), quoted: lines.slice(i).join("\n").trim() };
    }
  }
  return { main: String(text ?? "").trim(), quoted: "" };
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function MessageBubble({ message }: { message: SupportTicketMessage }) {
  const [showQuoted, setShowQuoted] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  if (message.kind === "system") {
    return (
      <div className={`support-msg-system${message.deliveryStatus === "failed" ? " failed" : ""}`}>
        {message.bodyText} · {formatWhen(message.createdAt)}
      </div>
    );
  }
  const { main, quoted } = splitQuoted(message.bodyText);
  const label =
    message.kind === "note" ? "Internal note" : message.kind === "agent" ? "Agent reply" : "Customer";
  return (
    <article className={`support-msg support-msg-${message.kind}`}>
      <header className="support-msg-head">
        <strong>{message.fromName || message.fromEmail || label}</strong>
        {message.fromEmail && message.fromName ? <span className="support-msg-email">&lt;{message.fromEmail}&gt;</span> : null}
        <span className="support-msg-kind">{label}</span>
        <time title={formatWhen(message.createdAt)}>{timeAgo(message.createdAt)}</time>
      </header>
      {message.cc.length ? <div className="support-msg-meta">CC: {message.cc.join(", ")}</div> : null}
      <div className="support-msg-body">{main || <em>(empty message)</em>}</div>
      {quoted ? (
        <button type="button" className="support-link-btn" onClick={() => setShowQuoted((v) => !v)}>
          {showQuoted ? "Hide quoted text" : "Show quoted text"}
        </button>
      ) : null}
      {showQuoted ? <div className="support-msg-quoted">{quoted}</div> : null}
      {message.attachments.length ? (
        <div className="support-msg-attachments">
          {message.attachments.map((file) => (
            <button
              key={file.id}
              type="button"
              className="support-attachment"
              onClick={async () => setDownloadError(await downloadSupportTicketAttachment(file.id, file.filename))}
            >
              📎 {file.filename} <span>{formatSize(file.size)}</span>
            </button>
          ))}
          {downloadError ? <span className="support-error-inline">{downloadError}</span> : null}
        </div>
      ) : null}
      {message.deliveryStatus === "failed" ? (
        <div className="support-error-inline">Not delivered: {message.deliveryError || "unknown error"}</div>
      ) : null}
    </article>
  );
}

export default function SupportTicketsPanel({
  agents,
  currentUserId,
  currentUserName = "",
  leading = null
}: {
  /** Shown first on the toolbar row, before the status filters (the Support Centre tabs). */
  leading?: ReactNode;
  agents: SupportAgent[];
  currentUserId: string;
  /** Your name on the Support Centre; adds you to the agent list if you are not on the roster (platform admin). */
  currentUserName?: string;
}) {
  const [statusFilter, setStatusFilter] = useState("active");
  const [assigneeFilter, setAssigneeFilter] = useState("");
  const [search, setSearch] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [listError, setListError] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Phones and small tablets show the list or the open ticket, not both side by side.
  const [isNarrow, setIsNarrow] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(NARROW_QUERY).matches : false
  );
  const isNarrowRef = useRef(isNarrow);
  isNarrowRef.current = isNarrow;
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(NARROW_QUERY);
    const onChange = () => setIsNarrow(mq.matches);
    onChange();
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);
  const [detail, setDetail] = useState<{ ticket: SupportTicket; messages: SupportTicketMessage[] } | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [deskStatus, setDeskStatus] = useState<SupportDeskStatus | null>(null);
  const [composerMode, setComposerMode] = useState<"reply" | "note">("reply");
  const [draft, setDraft] = useState("");
  const [cc, setCc] = useState("");
  const [statusAfterSend, setStatusAfterSend] = useState<SupportTicketStatus>("pending");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [checkingMailbox, setCheckingMailbox] = useState(false);
  const threadRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const [closing, setClosing] = useState(false);
  const [closeComment, setCloseComment] = useState("");
  const [closeBusy, setCloseBusy] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [pushing, setPushing] = useState(false);
  const [pushTo, setPushTo] = useState("");
  const [pushNote, setPushNote] = useState("");
  const [pushBusy, setPushBusy] = useState(false);
  const [pushError, setPushError] = useState<string | null>(null);
  const startReply = () => {
    setComposerMode("reply");
    window.requestAnimationFrame(() => {
      composerRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      composerRef.current?.focus();
    });
  };
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;

  const loadList = useCallback(async () => {
    setListLoading(true);
    const result = await listSupportTickets({ status: statusFilter, q: appliedSearch, assignee: assigneeFilter });
    setListLoading(false);
    if (!result.ok) {
      setListError(result.error);
      return;
    }
    setListError(null);
    setTickets(result.data.tickets);
    // Open the newest ticket straight away so the conversation and Reply are on screen.
    // (On a phone the list stays in view until the agent picks a ticket.)
    if (!isNarrowRef.current && !selectedIdRef.current && result.data.tickets.length) setSelectedId(result.data.tickets[0].id);
    setCounts(result.data.counts ?? {});
  }, [statusFilter, appliedSearch, assigneeFilter]);

  const loadDetail = useCallback(async (id: string) => {
    const result = await getSupportTicket(id);
    if (selectedIdRef.current !== id) return;
    if (!result.ok) {
      setDetailError(result.error);
      return;
    }
    setDetailError(null);
    setDetail(result.data);
  }, []);

  const loadStatus = useCallback(async () => {
    const result = await getSupportDeskStatus();
    if (result.ok) setDeskStatus(result.data);
  }, []);

  useEffect(() => {
    void loadList();
    const timer = window.setInterval(() => { if (!document.hidden) void loadList(); }, 30_000);
    return () => window.clearInterval(timer);
  }, [loadList]);

  useEffect(() => {
    void loadStatus();
    const timer = window.setInterval(() => { if (!document.hidden) void loadStatus(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [loadStatus]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    setDetail(null);
    setDetailError(null);
    setDraft("");
    setSendError(null);
    setComposerMode("reply");
    setClosing(false);
    setPushing(false);
    void loadDetail(selectedId);
    const timer = window.setInterval(() => { if (!document.hidden) void loadDetail(selectedId); }, 30_000);
    return () => window.clearInterval(timer);
  }, [selectedId, loadDetail]);

  useEffect(() => {
    if (detail) setCc(detail.ticket.cc.join(", "));
    // Only when another ticket loads, not on every refresh (keeps what the agent typed).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.ticket.id]);

  useEffect(() => {
    // After layout settles, open on the newest message.
    const frame = window.requestAnimationFrame(() => {
      const el = threadRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [detail?.messages.length, detail?.ticket.id]);

  const applyTicket = (ticket: SupportTicket) => {
    setTickets((rows) => rows.map((row) => (row.id === ticket.id ? ticket : row)));
  };

  const patchTicket = async (
    patch: Partial<{ status: SupportTicketStatus; priority: SupportTicketPriority; assigneeId: string | null; assigneeName: string | null }>
  ) => {
    if (!detail) return;
    const result = await updateSupportTicket(detail.ticket.id, patch);
    if (!result.ok) {
      setDetailError(result.error);
      return;
    }
    applyTicket(result.data.ticket);
    await loadDetail(detail.ticket.id);
    void loadList();
  };

  const send = async () => {
    if (!detail || !draft.trim() || sending) return;
    setSending(true);
    setSendError(null);
    const ccList = cc
      .split(/[,;\s]+/)
      .map((v) => v.trim())
      .filter(Boolean);
    const result =
      composerMode === "note"
        ? await addSupportTicketNote(detail.ticket.id, draft)
        : await replyToSupportTicket(detail.ticket.id, { body: draft, cc: ccList, status: statusAfterSend });
    setSending(false);
    if (!result.ok) {
      setSendError(result.error);
      await loadDetail(detail.ticket.id);
      return;
    }
    setDraft("");
    setDetail(result.data);
    applyTicket(result.data.ticket);
    void loadList();
  };

  const openCloseDialog = () => {
    setCloseError(null);
    setCloseComment("");
    setClosing(true);
  };

  const confirmClose = async () => {
    if (!detail || closeBusy) return;
    setCloseBusy(true);
    setCloseError(null);
    const result = await closeSupportTicket(detail.ticket.id, closeComment);
    setCloseBusy(false);
    if (!result.ok) {
      // The server closes the ticket even if the email fails; reload to show what happened.
      setCloseError(result.error);
      await loadDetail(detail.ticket.id);
      void loadList();
      return;
    }
    setClosing(false);
    setDetail(result.data);
    applyTicket(result.data.ticket);
    void loadList();
  };

  /** Hand a ticket you are handling to a colleague (Own Support / Admin), with an optional handover note. */
  const confirmPush = async () => {
    if (!detail || !pushTo || pushBusy) return;
    const name = agentOptions.find(([id]) => id === pushTo)?.[1] ?? "";
    setPushBusy(true);
    setPushError(null);
    const note = pushNote.trim();
    if (note) {
      const noted = await addSupportTicketNote(detail.ticket.id, `Handover to ${name}: ${note}`);
      if (!noted.ok) {
        setPushBusy(false);
        setPushError(noted.error);
        return;
      }
    }
    const result = await updateSupportTicket(detail.ticket.id, { assigneeId: pushTo, assigneeName: name });
    setPushBusy(false);
    if (!result.ok) {
      setPushError(result.error);
      return;
    }
    setPushing(false);
    applyTicket(result.data.ticket);
    await loadDetail(detail.ticket.id);
    void loadList();
  };

  // Footer Refresh: reload the ticket list, the open ticket and the mailbox status.
  usePageRefresh(() => {
    void loadList();
    void loadStatus();
    if (selectedIdRef.current) void loadDetail(selectedIdRef.current);
  });

  const checkMailbox = async () => {
    setCheckingMailbox(true);
    const result = await pollSupportMailboxNow();
    setCheckingMailbox(false);
    if (result.ok && deskStatus && !Array.isArray(result.data.imap)) setDeskStatus({ ...deskStatus, imap: result.data.imap });
    void loadList();
  };

  const agentOptions = useMemo(() => {
    const byId = new Map<string, string>();
    for (const agent of agents) {
      const id = String(agent.id ?? "").trim();
      if (id) byId.set(id, String(agent.name ?? id));
    }
    // The platform admin login is not on the roster but can handle tickets too.
    if (currentUserId && !byId.has(currentUserId) && currentUserName) byId.set(currentUserId, currentUserName);
    if (detail?.ticket.assigneeId && !byId.has(detail.ticket.assigneeId)) {
      byId.set(detail.ticket.assigneeId, detail.ticket.assigneeName || detail.ticket.assigneeId);
    }
    return Array.from(byId.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [agents, currentUserId, currentUserName, detail?.ticket.assigneeId, detail?.ticket.assigneeName]);

  const mailboxWarning = (() => {
    if (!deskStatus) return null;
    if (!deskStatus.imap.configured) {
      return `The ${deskStatus.mailbox} mailbox is not connected yet, so new emails are not arriving here. Set the SUPPORT_IMAP_* settings on the VPS.`;
    }
    if (deskStatus.imap.lastError && !deskStatus.imap.lastError.startsWith("Mailbox polling runs on")) {
      return `Mailbox check failed: ${deskStatus.imap.lastError}`;
    }
    if (!deskStatus.sending.resendConfigured) return "Replies cannot be emailed: RESEND_API_KEY is not set on the VPS.";
    return null;
  })();

  const ticket = detail?.ticket ?? null;

  return (
    <div className="support-desk">
      <div className="support-desk-toolbar">
        <div className="support-toolbar-lead">
        {leading ? (
          <>
            {leading}
            <span className="support-toolbar-divider" aria-hidden="true" />
          </>
        ) : null}
        <div className="support-filter-chips" role="tablist" aria-label="Ticket status">
          {STATUS_FILTERS.map((filter) => {
            const count = filter.countKeys.reduce((sum, key) => sum + Number(counts[key] ?? 0), 0);
            return (
              <button
                key={filter.key}
                type="button"
                role="tab"
                aria-selected={statusFilter === filter.key}
                className={`support-chip${statusFilter === filter.key ? " active" : ""}`}
                onClick={() => setStatusFilter(filter.key)}
              >
                {filter.label} <span>{count}</span>
              </button>
            );
          })}
        </div>
        </div>
        <div className="support-desk-actions">
          <select value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)} aria-label="Filter by agent">
            <option value="">Everyone</option>
            {currentUserId ? <option value={currentUserId}>Assigned to me</option> : null}
            <option value="unassigned">Unassigned ({Number(counts.unassigned ?? 0)})</option>
          </select>
          <form
            className="support-search"
            onSubmit={(e) => {
              e.preventDefault();
              setAppliedSearch(search.trim());
            }}
          >
            <input
              type="search"
              value={search}
              placeholder="Search ticket #, subject or email"
              onChange={(e) => {
                setSearch(e.target.value);
                if (!e.target.value) setAppliedSearch("");
              }}
            />
          </form>
          <button type="button" className="btn ghost" onClick={() => void checkMailbox()} disabled={checkingMailbox}>
            {checkingMailbox ? "Checking…" : "Check mailbox"}
          </button>
        </div>
      </div>

      {mailboxWarning ? <div className="support-banner warning">{mailboxWarning}</div> : null}

      <div className={`support-desk-layout${isNarrow ? (selectedId ? " show-detail" : " show-list") : ""}`}>
        <section className="support-ticket-list panel" aria-label="Tickets">
          {listError ? <div className="support-banner error">{listError}</div> : null}
          {!listError && !tickets.length ? (
            <div className="support-empty">{listLoading ? "Loading tickets…" : "No tickets here."}</div>
          ) : null}
          {tickets.map((row) => (
            <button
              key={row.id}
              type="button"
              className={`support-ticket-row${row.id === selectedId ? " selected" : ""}${row.status === "open" && !row.assigneeId ? " unassigned" : ""}`}
              onClick={() => setSelectedId(row.id)}
            >
              <div className="support-ticket-row-top">
                <span className="support-ticket-ref">#{row.ref}</span>
                <span className={`support-status ${row.status}`}>{STATUS_LABELS[row.status]}</span>
                {row.priority === "high" || row.priority === "urgent" ? (
                  <span className={`support-priority ${row.priority}`}>{row.priority}</span>
                ) : null}
                <time>{timeAgo(row.lastMessageAt)}</time>
              </div>
              <div className="support-ticket-subject">{row.subject}</div>
              <div className="support-ticket-meta">{row.requesterName || row.requesterEmail}</div>
              {row.preview ? <div className="support-ticket-preview">{row.preview}</div> : null}
              {row.assigneeId ? (
                <span className={`support-handler${row.assigneeId === currentUserId ? " mine" : ""}`}>
                  Handled by {row.assigneeId === currentUserId ? "you" : row.assigneeName || "an agent"}
                </span>
              ) : row.status !== "closed" && row.status !== "resolved" ? (
                <span className="support-handler waiting">Waiting for an agent</span>
              ) : null}
            </button>
          ))}
        </section>

        <section className="support-ticket-detail panel" aria-label="Ticket">
          {!selectedId ? (
            <div className="support-empty">{tickets.length ? "" : "No ticket selected."}</div>
          ) : !ticket ? (
            <div className="support-empty">{detailError || "Loading ticket…"}</div>
          ) : (
            <>
              <header className="support-detail-head">
                <div className="support-detail-title">
                  {isNarrow ? (
                    <button type="button" className="support-back-btn" onClick={() => setSelectedId(null)}>
                      ← Back to tickets
                    </button>
                  ) : null}
                  <span className="support-ticket-ref">#{ticket.ref}</span>
                  <h2>{ticket.subject}</h2>
                  <div className="support-ticket-meta">
                    {ticket.requesterName ? `${ticket.requesterName} · ` : ""}
                    <a href={`mailto:${ticket.requesterEmail}`}>{ticket.requesterEmail}</a> · opened {formatWhen(ticket.createdAt)}
                  </div>
                  {ticket.assigneeId ? (
                    <span className={`support-handler${ticket.assigneeId === currentUserId ? " mine" : ""}`}>
                      Handled by {ticket.assigneeId === currentUserId ? "you" : ticket.assigneeName || "an agent"}
                    </span>
                  ) : ticket.status !== "closed" && ticket.status !== "resolved" ? (
                    <span className="support-handler waiting">Waiting for an agent</span>
                  ) : null}
                </div>
                <div className="support-detail-fields">
                  <label>
                    Status
                    <select
                      value={ticket.status}
                      onChange={(e) => {
                        const next = e.target.value as SupportTicketStatus;
                        // Closing always goes through Close ticket, so the customer gets the closure email.
                        if (next === "closed") openCloseDialog();
                        else void patchTicket({ status: next });
                      }}
                    >
                      {(Object.keys(STATUS_LABELS) as SupportTicketStatus[]).map((s) => (
                        <option key={s} value={s}>
                          {STATUS_LABELS[s]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Priority
                    <select value={ticket.priority} onChange={(e) => void patchTicket({ priority: e.target.value as SupportTicketPriority })}>
                      {PRIORITIES.map((p) => (
                        <option key={p} value={p}>
                          {p[0].toUpperCase() + p.slice(1)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Assigned to
                    <select
                      value={ticket.assigneeId ?? ""}
                      onChange={(e) => {
                        const id = e.target.value;
                        const name = agentOptions.find(([agentId]) => agentId === id)?.[1] ?? "";
                        void patchTicket({ assigneeId: id || null, assigneeName: id ? name : null });
                      }}
                    >
                      <option value="">Unassigned</option>
                      {agentOptions.map(([id, name]) => (
                        <option key={id} value={id}>
                          {id === currentUserId ? `${name} (me)` : name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {currentUserId && ticket.assigneeId !== currentUserId && agentOptions.some(([id]) => id === currentUserId) ? (
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() =>
                        void patchTicket({
                          assigneeId: currentUserId,
                          assigneeName: agentOptions.find(([id]) => id === currentUserId)?.[1] ?? null
                        })
                      }
                    >
                      Assign to me
                    </button>
                  ) : null}
                  <button type="button" className="btn primary" onClick={startReply}>
                    Reply
                  </button>
                  {ticket.status !== "closed" && ticket.assigneeId && ticket.assigneeId === currentUserId ? (
                    <button
                      type="button"
                      className="btn ghost"
                      onClick={() => {
                        setClosing(false);
                        setPushError(null);
                        setPushNote("");
                        setPushTo("");
                        setPushing(true);
                      }}
                    >
                      Push
                    </button>
                  ) : null}
                  {ticket.status !== "closed" ? (
                    <button
                      type="button"
                      className="btn support-close-btn"
                      onClick={() => {
                        setPushing(false);
                        openCloseDialog();
                      }}
                    >
                      Close ticket
                    </button>
                  ) : null}
                </div>
              </header>
              {pushing && ticket.status !== "closed" ? (
                <div className="support-close-panel support-push-panel" role="dialog" aria-label={`Push ticket ${ticket.ref} to a colleague`}>
                  <strong>Push #{ticket.ref} to a colleague</strong>
                  <label>
                    Colleague (Own Support / Admin)
                    <select value={pushTo} onChange={(e) => setPushTo(e.target.value)}>
                      <option value="">Choose a colleague…</option>
                      {agentOptions
                        .filter(([id]) => id !== currentUserId)
                        .map(([id, name]) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    Handover note (optional, saved on the ticket for the team)
                    <textarea
                      value={pushNote}
                      onChange={(e) => setPushNote(e.target.value)}
                      rows={2}
                      placeholder="What has been done so far and why you are handing it over…"
                    />
                  </label>
                  {pushError ? <div className="support-banner error">{pushError}</div> : null}
                  <div className="support-close-actions">
                    <button type="button" className="btn ghost" onClick={() => setPushing(false)} disabled={pushBusy}>
                      Cancel
                    </button>
                    <button type="button" className="btn primary" onClick={() => void confirmPush()} disabled={pushBusy || !pushTo}>
                      {pushBusy ? "Pushing…" : "Push ticket"}
                    </button>
                  </div>
                </div>
              ) : null}
              {closing && ticket.status !== "closed" ? (
                <div className="support-close-panel" role="dialog" aria-label={`Close ticket ${ticket.ref}`}>
                  <strong>Close ticket #{ticket.ref}</strong>
                  <p>
                    {ticket.requesterEmail} will be emailed that the request has been actioned and resolved and that the ticket is
                    closed, signed with your name.
                  </p>
                  <label>
                    Closing comments (saved on the ticket for the team)
                    <textarea
                      value={closeComment}
                      onChange={(e) => setCloseComment(e.target.value)}
                      rows={3}
                      placeholder="What was done to resolve it…"
                      autoFocus
                    />
                  </label>
                  {closeError ? <div className="support-banner error">{closeError}</div> : null}
                  <div className="support-close-actions">
                    <button type="button" className="btn ghost" onClick={() => setClosing(false)} disabled={closeBusy}>
                      Cancel
                    </button>
                    <button type="button" className="btn support-close-btn" onClick={() => void confirmClose()} disabled={closeBusy}>
                      {closeBusy ? "Closing…" : "Close ticket and email customer"}
                    </button>
                  </div>
                </div>
              ) : null}
              {detailError ? <div className="support-banner error">{detailError}</div> : null}

              <div className="support-thread" ref={threadRef}>
                {detail!.messages.map((message) => (
                  <MessageBubble key={message.id} message={message} />
                ))}
              </div>

              <div className={`support-composer ${composerMode}`}>
                <div className="support-composer-tabs" role="tablist">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={composerMode === "reply"}
                    className={composerMode === "reply" ? "active" : ""}
                    onClick={() => setComposerMode("reply")}
                  >
                    Reply to customer
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={composerMode === "note"}
                    className={composerMode === "note" ? "active" : ""}
                    onClick={() => setComposerMode("note")}
                  >
                    Internal note
                  </button>
                  <div className="support-composer-send">
                    {composerMode === "reply" ? (
                      <label>
                        Then set status
                        <select value={statusAfterSend} onChange={(e) => setStatusAfterSend(e.target.value as SupportTicketStatus)}>
                          <option value="pending">Pending (waiting on customer)</option>
                          <option value="open">Open</option>
                          <option value="resolved">Resolved</option>
                        </select>
                      </label>
                    ) : null}
                    <button type="button" className="btn primary" disabled={sending || !draft.trim()} onClick={() => void send()}>
                      {sending ? "Sending…" : composerMode === "reply" ? "Send reply" : "Add note"}
                    </button>
                  </div>
                </div>
                {composerMode === "reply" ? (
                  <div className="support-composer-fields">
                    <span>
                      To: <strong>{ticket.requesterEmail}</strong>
                    </span>
                    <label>
                      CC
                      <input value={cc} onChange={(e) => setCc(e.target.value)} placeholder="other@company.com, …" />
                    </label>
                  </div>
                ) : (
                  <div className="support-composer-fields">
                    <span>Only agents see internal notes. Nothing is emailed.</span>
                  </div>
                )}
                <textarea
                  ref={composerRef}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void send();
                    }
                  }}
                  placeholder={
                    composerMode === "reply"
                      ? `Write your reply. It is emailed from ${deskStatus?.sending.from || "support@vivitelematics.com"} with #${ticket.ref} in the subject.`
                      : "Add a note for the team…"
                  }
                  rows={3}
                />
                {sendError ? <div className="support-banner error">{sendError}</div> : null}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
