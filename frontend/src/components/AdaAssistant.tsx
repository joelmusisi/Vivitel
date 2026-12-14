import { useEffect, useState, useSyncExternalStore } from "react";
import {
  clearAdaInsights,
  getAdaInsights,
  subscribeAdaInsights,
  type AdaInsight
} from "../utils/adaInsights";
import { subscribeScopeChange } from "../utils/tenantContext";
import { askAda, getStoredApiKey } from "../utils/api";

type AdaMessage = { role: "user" | "assistant"; content: string; insights?: AdaInsight[] };

const DATA_QUESTION = /fuel|sensor|calibrat|data|graph|chart|refill|drain|io6|tank|wrong|issue|problem/i;

let insightsSnapshot: AdaInsight[] = getAdaInsights();
const subscribeSnapshot = (onChange: () => void) =>
  subscribeAdaInsights(() => {
    insightsSnapshot = getAdaInsights();
    onChange();
  });
const readSnapshot = () => insightsSnapshot;

const insightSummary = (insights: AdaInsight[]): AdaMessage =>
  insights.length
    ? {
        role: "assistant",
        content: `I found ${insights.length} data problem${insights.length === 1 ? "" : "s"} worth fixing:`,
        insights
      }
    : { role: "assistant", content: "I have not spotted any data problems on the pages you opened so far." };

export function AdaAssistant() {
  const [isOpen, setIsOpen] = useState(false);
  const insights = useSyncExternalStore(subscribeSnapshot, readSnapshot, readSnapshot);
  const [seenKey, setSeenKey] = useState("");
  const [messages, setMessages] = useState<AdaMessage[]>([
    {
      role: "assistant",
      content: "I'm Ada Assistant, your AI guide for the fleet management system. How can I help you today?"
    }
  ]);
  const [inputValue, setInputValue] = useState("");
  const [thinking, setThinking] = useState(false);

  // Findings belong to one site; a site or organisation switch clears them.
  useEffect(() => subscribeScopeChange(() => clearAdaInsights()), []);

  // Opening Ada with new findings shows them straight away.
  const insightsKey = insights.map((insight) => `${insight.id}@${insight.atMs ?? 0}`).join("|");
  useEffect(() => {
    if (!isOpen || insightsKey === seenKey) return;
    setSeenKey(insightsKey);
    if (insights.length) setMessages((prev) => [...prev, insightSummary(insights)]);
  }, [isOpen, insights, insightsKey, seenKey]);

  const badgeCount = !isOpen && insightsKey !== seenKey ? insights.length : 0;

  const reply = async (question: string) => {
    if (thinking) return;
    const asked: AdaMessage[] = [...messages, { role: "user", content: question }];
    setMessages(asked);
    // Findings on the open pages answer data questions at once; Ada answers the rest.
    if (insights.length && DATA_QUESTION.test(question)) {
      setMessages((prev) => [...prev, insightSummary(insights)]);
      return;
    }
    setThinking(true);
    const account = getStoredApiKey();
    const answer = await askAda(
      asked.slice(-12).map(({ role, content }) => ({ role, content })),
      window.location.pathname,
      insights.map((insight) => `${insight.title}: ${insight.reason}`)
    );
    setThinking(false);
    // Someone else may have signed in while Ada was thinking.
    if (getStoredApiKey() !== account) return;
    setMessages((prev) => [...prev, { role: "assistant", content: answer ?? "Ada is not available right now." }]);
  };

  const handleSendMessage = () => {
    if (!inputValue.trim() || thinking) return;
    void reply(inputValue);
    setInputValue("");
  };

  return (
    <>
      {/* Header Button */}
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="ada-header-button"
        title={badgeCount ? `Ada has ${badgeCount} data finding${badgeCount === 1 ? "" : "s"}` : "Open Ada Assistant"}
        aria-label={badgeCount ? `Ada Assistant, ${badgeCount} new findings` : "Ada Assistant"}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
          <circle cx="9" cy="10" r="1"></circle>
          <circle cx="12" cy="10" r="1"></circle>
          <circle cx="15" cy="10" r="1"></circle>
        </svg>
        {badgeCount > 0 && <span className="ada-header-badge">{badgeCount}</span>}
      </button>

      {/* Assistant Panel */}
      {isOpen && (
        <div className="ada-assistant-panel">
          <div className="ada-assistant-header">
            <div className="ada-assistant-title">
              <div className="ada-assistant-avatar">A</div>
              <div>
                <h3>Ada Assistant</h3>
                <p>AI powered guidance</p>
              </div>
            </div>
            <button
              onClick={() => setIsOpen(false)}
              className="ada-assistant-close"
              aria-label="Close Ada Assistant"
            >
              ✕
            </button>
          </div>

          <div className="ada-assistant-messages">
            {messages.map((msg, idx) => (
              <div key={idx} className={`ada-message ada-message--${msg.role}`}>
                {msg.role === "assistant" && <div className="ada-message-icon">A</div>}
                <div className="ada-message-content">
                  {msg.content}
                  {msg.insights && (
                    <ul className="ada-insight-list">
                      {msg.insights.map((insight) => (
                        <li key={insight.id} className={`ada-insight is-${insight.severity}`}>
                          <div className="ada-insight-title">{insight.title}</div>
                          <div>{insight.reason}</div>
                          <div className="ada-insight-fix"><strong>Suggested fix:</strong> {insight.fix}</div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            ))}
            {thinking ? <div className="ada-message ada-message--assistant" role="status">…</div> : null}
          </div>

          <div className="ada-assistant-input-area">
            <input
              type="text"
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleSendMessage();
              }}
              placeholder="Ask Ada anything..."
              className="ada-assistant-input"
            />
            <button
              onClick={handleSendMessage}
              className="ada-assistant-send"
              disabled={thinking || !inputValue.trim()}
              aria-label="Send message"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <line x1="22" y1="2" x2="11" y2="13"></line>
                <polygon points="22 2 15 22 11 13 2 9 22 2"></polygon>
              </svg>
            </button>
          </div>

          <div className="ada-assistant-suggestions">
            <div className="ada-suggestions-label">Suggestions</div>
            <div className="ada-suggestions-grid">
              <button className="ada-suggestion-pill" onClick={() => void reply("What is wrong with the fuel data?")}>
                Data issues{insights.length ? ` (${insights.length})` : ""}
              </button>
              <button className="ada-suggestion-pill" onClick={() => void reply("Where do I see an overview of my fleet?")}>Fleet Overview</button>
              <button className="ada-suggestion-pill" onClick={() => void reply("How do I check the status of an asset?")}>Asset Status</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
