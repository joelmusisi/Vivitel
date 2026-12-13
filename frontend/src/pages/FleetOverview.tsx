import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import SortableColumnHeader from "../components/SortableColumnHeader";
import { useColumnSort } from "../hooks/useColumnSort";
import "../index.css";
import {
  ChatConversation,
  getSupportAgents,
  getSupportChatInbox,
  postSupportAgentHeartbeat,
  readPrincipalIdentity,
  type SupportAgent
} from "../utils/api";
import { getSharedRealtimeClient, type RealtimeWsClient } from "../utils/realtimeWs";
import { useLocation, useNavigate } from "react-router-dom";
import SupportTicketsPanel from "../components/SupportTicketsPanel";
import { useSupportDesk } from "../hooks/useSupportDesk";
import { useSupportDeskIdentity } from "../hooks/useSupportDeskStaff";
import { usePageRefresh } from "../utils/pageRefresh";

type SupportTab = "tickets" | "chat" | "agents";
const SUPPORT_TABS: Array<{ key: SupportTab; label: string }> = [
  { key: "tickets", label: "Email tickets" },
  { key: "chat", label: "Live chat" },
  { key: "agents", label: "Agents" }
];

// Category keys are what the API stores; these are only the names people see.
const CATEGORY_LABELS: Record<string, string> = {
  "Support Vide Telematics": "Support Video Telematics",
  "Support Maintenace": "Support Maintenance"
};
const categoryLabel = (key: string) => CATEGORY_LABELS[key] ?? key;

export default function FleetOverview() {
  const [agentCategories, setAgentCategories] = useState<Record<string, SupportAgent[]>>({});
  const [agentError, setAgentError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [inbox, setInbox] = useState<ChatConversation[]>([]);
  const [inboxLoading, setInboxLoading] = useState(false);
  const [wsSupportOpen, setWsSupportOpen] = useState(false);
  const wsSupportOpenRef = useRef(false);
  const agentsPollTimer = useRef<number | null>(null);
  const wsClientRef = useRef<RealtimeWsClient | null>(null);
  const navigate = useNavigate();
  const location = useLocation();
  // Tickets, live chat and the agent list are for the Own Support / Admin team; the server decides.
  const deskIdentity = useSupportDeskIdentity();
  const staffCheck = deskIdentity ? deskIdentity.staff : null;
  const isSupportAgent = staffCheck === true;
  const principal = readPrincipalIdentity();
  // The id the server puts on tickets for you ("admin" for the platform admin login).
  const deskAgent = deskIdentity?.agent ?? null;
  const tabParam = new URLSearchParams(location.search).get("tab");
  const activeTab: SupportTab = SUPPORT_TABS.some((t) => t.key === tabParam) ? (tabParam as SupportTab) : "tickets";
  const setActiveTab = (tab: SupportTab) => {
    const sp = new URLSearchParams(location.search);
    sp.set("tab", tab);
    navigate(`${location.pathname}?${sp.toString()}`, { replace: true });
  };

  const supportRoster = useMemo(() => {
    const preferred = [
      ...(agentCategories["Technical Support Telematics"] ?? []),
      ...(agentCategories.Admins ?? [])
    ];
    const byId = new Map<string, SupportAgent>();
    for (const agent of preferred) {
      const id = String(agent?.id ?? "").trim();
      if (!id) continue;
      byId.set(id, agent);
    }
    // Include any other categories in case Own Support was filed elsewhere.
    for (const list of Object.values(agentCategories)) {
      for (const agent of list ?? []) {
        const id = String(agent?.id ?? "").trim();
        if (!id || byId.has(id)) continue;
        byId.set(id, agent);
      }
    }
    return Array.from(byId.values()).sort((left, right) =>
      String(left.name ?? "").localeCompare(String(right.name ?? ""))
    );
  }, [agentCategories]);

  const getInboxSortValue = useCallback((conversation: ChatConversation, key: string) => {
    const last = conversation.messages[conversation.messages.length - 1];
    if (key === "customer") return conversation.user?.name || conversation.user?.email || "Customer";
    if (key === "lastMessage") return last?.text ?? "";
    if (key === "assignedAgent") return conversation.assignedAgent?.name ?? "Unassigned";
    return "";
  }, []);
  const inboxSort = useColumnSort({ rows: inbox, getValue: getInboxSortValue });

  const getSupportAgentSortValue = useCallback((agent: SupportAgent, key: string) => {
    const isYou = String(agent.id) === principal.userId;
    const online = Boolean(agent.online) || (isYou && wsSupportOpen);
    if (key === "status") return online ? "Online" : "Offline";
    if (key === "agent") return String(agent.name ?? "");
    if (key === "category") return String(agent.category ?? "");
    return "";
  }, [principal.userId, wsSupportOpen]);
  const supportRosterSort = useColumnSort({ rows: supportRoster, getValue: getSupportAgentSortValue });

  const loadAgents = async () => {
    if (!isSupportAgent) return;
    setLoading(true);
    setAgentError(null);
    const response = await getSupportAgents();
    if (!response) {
      setAgentError("Unable to load live agents.");
      setLoading(false);
      return;
    }
    setAgentCategories(response.categories ?? {});
    setLoading(false);
  };

  const loadInbox = async () => {
    if (!isSupportAgent) return;
    setInboxLoading(true);
    const conversations = await getSupportChatInbox(50);
    setInbox(conversations);
    setInboxLoading(false);
  };
  // Footer Refresh on the Live chat / Agents tabs (Email tickets has its own).
  usePageRefresh(() => {
    void loadAgents();
    void loadInbox();
  }, isSupportAgent && activeTab !== "tickets");

  useEffect(() => {
    if (!isSupportAgent) return;
    const client = getSharedRealtimeClient();
    wsClientRef.current = client;
    const unsub = client.subscribe({
      channels: ["support"],
      userId: principal.userId,
      onStatus: (status) => {
        const open = status === "open";
        wsSupportOpenRef.current = open;
        setWsSupportOpen(open);
      },
      onMessage: (message) => {
        if (message.type !== "support.snapshot") return;
        const payload = (message.payload ?? {}) as {
          categories?: Record<string, SupportAgent[]>;
          conversations?: ChatConversation[];
        };
        if (payload.categories) {
          setAgentCategories(payload.categories);
          setAgentError(null);
          setLoading(false);
        }
        if (isSupportAgent && Array.isArray(payload.conversations)) {
          setInbox(payload.conversations);
          setInboxLoading(false);
        }
      }
    });
    return () => {
      unsub();
      wsClientRef.current = null;
      wsSupportOpenRef.current = false;
      setWsSupportOpen(false);
    };
  }, [isSupportAgent, principal.userId]);

  useEffect(() => {
    void loadAgents();
    void loadInbox();
    if (agentsPollTimer.current) window.clearInterval(agentsPollTimer.current);
    agentsPollTimer.current = window.setInterval(() => {
      // Background tabs skip the poll; the next visible tick (or the socket) catches up.
      if (wsSupportOpenRef.current || document.hidden) return;
      void loadAgents();
      void loadInbox();
    }, 10_000);
    return () => {
      if (agentsPollTimer.current) window.clearInterval(agentsPollTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSupportAgent, wsSupportOpen]);

  useEffect(() => {
    if (!isSupportAgent || !principal.userId) return;
    const sendHeartbeat = () => {
      if (wsSupportOpenRef.current && wsClientRef.current) {
        wsClientRef.current.heartbeat(principal.userId);
        return;
      }
      void postSupportAgentHeartbeat(principal.userId);
    };
    sendHeartbeat();
    const timer = window.setInterval(sendHeartbeat, 30_000);
    return () => window.clearInterval(timer);
  }, [isSupportAgent, principal.userId, wsSupportOpen]);

  const openSupportConversation = (conversationId: string) => {
    try {
      window.localStorage.setItem("vivi.chat.conversationId", conversationId);
    } catch {
      // ignore
    }
    const sp = new URLSearchParams(location.search);
    sp.set("chat", "1");
    navigate(`${location.pathname}?${sp.toString()}`, { replace: true });
  };

  const supportTabs = isSupportAgent ? (
    <div className="support-tabs" role="tablist" aria-label="Central Support">
      {SUPPORT_TABS.map((tab) => (
        <button
          key={tab.key}
          type="button"
          role="tab"
          aria-selected={activeTab === tab.key}
          className={activeTab === tab.key ? "active" : ""}
          onClick={() => setActiveTab(tab.key)}
        >
          {tab.label}
          {tab.key === "chat" && inbox.length ? <span className="support-tab-count">{inbox.length}</span> : null}
        </button>
      ))}
    </div>
  ) : null;
  const desk = useSupportDesk(isSupportAgent);
  const deskPicker = desk.apps.length > 1 ? (
    <select className="support-desk-picker" aria-label="Support page" value={desk.app} onChange={(event) => desk.choose(event.target.value)}>
      {desk.apps.map((entry) => (
        <option key={entry.id} value={entry.id}>{entry.label}</option>
      ))}
    </select>
  ) : null;
  // On Email tickets the tabs share one row with the status filters (inside the ticket toolbar).
  const ticketsTab = isSupportAgent && activeTab === "tickets";

  return (
    <main className={`page overview-page${ticketsTab ? " support-tickets-tab" : ""}`}>
      {!ticketsTab ? (
      <div className="overview-header">
        <div>
          {/* Staff go straight to the tabs; only the customer view keeps a heading. */}
          {staffCheck === false ? <h1>Contact support</h1> : null}
          {isSupportAgent ? (
            <p className="overview-lead">
              {activeTab === "chat"
                  ? "Respond to open in-app chat conversations. Your status shows as online while this page is open."
                  : "Who from Own Support / Admin is online right now."}
              {wsSupportOpen ? " · Live" : ""}
            </p>
          ) : null}
          {supportTabs}
        </div>
        {isSupportAgent && activeTab !== "tickets" ? (
          <div className="overview-actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => {
                void loadAgents();
                void loadInbox();
              }}
              disabled={loading || inboxLoading}
            >
              {loading || inboxLoading ? "Refreshing..." : "Refresh"}
            </button>
          </div>
        ) : null}
      </div>
      ) : null}

      {ticketsTab && (
        <SupportTicketsPanel
          key={desk.app}
          leading={<>{deskPicker}{supportTabs}</>}
          agents={desk.isOwn ? supportRoster : desk.agents}
          currentUserId={desk.isOwn ? deskAgent?.id || principal.userId : desk.agent?.id ?? ""}
          currentUserName={desk.isOwn ? deskAgent?.name || "" : desk.agent?.name ?? ""}
        />
      )}

      {isSupportAgent && activeTab === "chat" && (
        <section className="panel overview-card">
          <div className="overview-card-header">
            <h3>Open conversations</h3>
            <span>{inbox.length} active</span>
          </div>
          <div className="overview-table">
            <div className="overview-row overview-head" style={{ gridTemplateColumns: "1.2fr 1.4fr 1fr 0.8fr" }}>
              <SortableColumnHeader as="span" label="Customer" {...inboxSort.getHeaderProps("customer")} />
              <SortableColumnHeader as="span" label="Last message" {...inboxSort.getHeaderProps("lastMessage")} />
              <SortableColumnHeader as="span" label="Assigned agent" {...inboxSort.getHeaderProps("assignedAgent")} />
              <span>Open</span>
            </div>
            {inboxLoading ? (
              <div className="overview-row" style={{ gridTemplateColumns: "1fr" }}>
                <span style={{ color: "#64748b" }}>Loading conversations...</span>
              </div>
            ) : inboxSort.sortedRows.length ? (
              inboxSort.sortedRows.map((conversation) => {
                const last = conversation.messages[conversation.messages.length - 1];
                return (
                  <div key={conversation.id} className="overview-row" style={{ gridTemplateColumns: "1.2fr 1.4fr 1fr 0.8fr" }}>
                    <span style={{ fontWeight: 700 }}>
                      {conversation.user?.name || conversation.user?.email || "Customer"}
                    </span>
                    <span style={{ color: "#64748b", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {last?.text || "—"}
                    </span>
                    <span>{conversation.assignedAgent?.name || "Unassigned"}</span>
                    <span>
                      <button type="button" className="btn ghost" onClick={() => openSupportConversation(conversation.id)}>
                        Reply
                      </button>
                    </span>
                  </div>
                );
              })
            ) : (
              <div className="overview-row" style={{ gridTemplateColumns: "1fr" }}>
                <span style={{ color: "#64748b" }}>No open conversations right now.</span>
              </div>
            )}
          </div>
        </section>
      )}

      {isSupportAgent && activeTab === "agents" && (
        <section className="panel overview-card">
          <div className="overview-card-header">
            <h3>Own Support &amp; Admin agents</h3>
            <span>
              {supportRoster.filter((agent) => agent.online).length} online · {supportRoster.length} total
            </span>
          </div>
          <div className="overview-table">
            <div className="overview-row overview-head" style={{ gridTemplateColumns: "0.9fr 1.6fr 1.1fr 0.9fr" }}>
              <SortableColumnHeader as="span" label="Status" {...supportRosterSort.getHeaderProps("status")} />
              <SortableColumnHeader as="span" label="Agent" {...supportRosterSort.getHeaderProps("agent")} />
              <SortableColumnHeader as="span" label="Category" {...supportRosterSort.getHeaderProps("category")} />
              <span>Actions</span>
            </div>
            {loading && !supportRoster.length ? (
              <div className="overview-row" style={{ gridTemplateColumns: "1fr" }}>
                <span style={{ color: "#64748b" }}>Loading agents…</span>
              </div>
            ) : supportRosterSort.sortedRows.length ? (
              supportRosterSort.sortedRows.map((agent) => {
                const isYou = String(agent.id) === principal.userId;
                // While this page is open over websocket, treat the current agent as online immediately.
                const online = Boolean(agent.online) || (isYou && wsSupportOpen);
                return (
                  <div key={String(agent.id)} className="overview-row" style={{ gridTemplateColumns: "0.9fr 1.6fr 1.1fr 0.9fr" }}>
                    <span className={online ? "overview-pill online" : "overview-pill critical"}>
                      {online ? "Online" : "Offline"}
                    </span>
                    <span style={{ fontWeight: 800 }}>{String(agent.name ?? "")}</span>
                    <span>{categoryLabel(String(agent.category ?? ""))}</span>
                    <span style={{ color: "#64748b", fontWeight: 700 }}>{isYou ? "You" : "—"}</span>
                  </div>
                );
              })
            ) : (
              <div className="overview-row" style={{ gridTemplateColumns: "1fr" }}>
                <span style={{ color: "#64748b", whiteSpace: "normal" }}>
                  No Own Support or Admin agents found yet. Assign the Own Support role under Control / User admin / Users → Access.
                </span>
              </div>
            )}
          </div>
        </section>
      )}

      {agentError && (!isSupportAgent || activeTab === "agents") && (
        <div className="panel overview-empty">
          <h3>Unable to load agents</h3>
          <p>{agentError}</p>
        </div>
      )}

      {staffCheck === false && (
        <section className="panel overview-card support-contact-card">
          <h3>Contact Vivi Telematics Customer Service</h3>
          <p>
            Email <a href="mailto:support@vivitelematics.com">support@vivitelematics.com</a> with a short description of the
            issue. You will receive a support case number straight away, and a member of our team will connect with you shortly.
          </p>
          <p>To add more information later, reply to that email so it stays on the same case.</p>
        </section>
      )}

      {staffCheck === null && (
        <section className="panel overview-card support-contact-card">
          <p>Loading…</p>
        </section>
      )}
    </main>
  );
}
