import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { addInternalNote, ingestInboundEmail, sendAgentReply, type InboundEmail, type OutboundMail, type SupportDeskConfig } from "./supportDesk";
import { cleanSubject, extractTicketNumber, stripQuotedReply } from "./threading";
import { createTicketStore, type TicketStore } from "./ticketStore";

let store: TicketStore;
let sent: OutboundMail[];
let failSend: boolean;
let config: SupportDeskConfig;
let seq = 0;

const mail = (over: Partial<InboundEmail> = {}): InboundEmail => ({
  messageId: `<m${++seq}@customer.test>`,
  inReplyTo: "",
  references: [],
  subject: "Tracker offline",
  from: { email: "ann@customer.test", name: "Ann Lee" },
  replyTo: null,
  to: ["support@vivitelematics.com"],
  cc: [],
  date: new Date().toISOString(),
  text: "Our truck stopped reporting.",
  html: "",
  headers: {},
  attachments: [],
  ...over
});

beforeEach(() => {
  store = createTicketStore(Database, ":memory:");
  sent = [];
  failSend = false;
  config = {
    supportAddress: "support@vivitelematics.com",
    supportName: "Vivi Telematics Support",
    staffDomains: ["vivitelematics.com", "vivitelematics.ca"],
    ownAddresses: ["support@vivitelematics.com", "no-reply@vivitelematics.ca"],
    sendMail: async (m) => {
      if (failSend) throw new Error("Resend 500");
      sent.push(m);
    }
  };
});

describe("threading helpers", () => {
  it("reads and strips ticket tags and reply prefixes", () => {
    expect(extractTicketNumber("Re: [#VT-1042] Tracker offline")).toBe(1042);
    expect(extractTicketNumber("Tracker offline")).toBeNull();
    expect(cleanSubject("RE: Fwd: [#VT-1042] Tracker offline")).toBe("Tracker offline");
    expect(stripQuotedReply("Thanks!\n\nOn Mon, 1 Jan 2026, Support wrote:\n> old")).toBe("Thanks!");
  });
});

describe("support inbox → tickets", () => {
  it("creates a numbered ticket and sends the customer an acknowledgement", async () => {
    const result = await ingestInboundEmail(store, config, mail());
    expect(result.action).toBe("created");
    if (result.action !== "created") return;
    expect(result.ticket.ref).toBe("VT-1001");
    expect(result.acknowledged).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["ann@customer.test"]);
    expect(sent[0].subject).toBe("[#VT-1001] Tracker offline");
    expect(sent[0].text).toBe(
      "Dear Ann,\n\n" +
        "Thank you for reaching out to the Vivi Telematics customer service team.\n" +
        "A support case number VT-1001 has been created and we are currently looking into it.\n\n" +
        "Issue Description - Our truck stopped reporting.\n\n" +
        "A member of our team will connect with you shortly. In the meantime, if you have any additional information that you think would assist, please feel free to share it by responding to this email.\n\n" +
        "Regards,\n\n" +
        "Vivi Telematics Customer Service\n"
    );
    expect(sent[0].headers["Auto-Submitted"]).toBe("auto-replied");
  });

  it("greets by the part before @ when the sender has no name, and drops quoted history from the issue", async () => {
    await ingestInboundEmail(
      store,
      config,
      mail({
        from: { email: "kizzajames@outlook.test", name: "" },
        text: "Please reboot device WJL 123.\n\nOn Mon, 1 Jan 2026, Someone wrote:\n> older thread"
      })
    );
    expect(sent[0].text.startsWith("Dear kizzajames,\n")).toBe(true);
    expect(sent[0].text).toContain("Issue Description - Please reboot device WJL 123.\n\n");
    expect(sent[0].text).not.toContain("older thread");
  });

  it("gives a new request its own ticket even when the subject is the same", async () => {
    const first = await ingestInboundEmail(store, config, mail());
    const second = await ingestInboundEmail(store, config, mail({ from: { email: "bob@other.test", name: "Bob" } }));
    const third = await ingestInboundEmail(store, config, mail());
    expect([first, second, third].map((r) => (r as any).ticket.ref)).toEqual(["VT-1001", "VT-1002", "VT-1003"]);
  });

  it("keeps one ticket number for the whole conversation (tag or reply headers)", async () => {
    const original = mail();
    const created = (await ingestInboundEmail(store, config, original)) as any;
    // Reply to our acknowledgement: tag in subject.
    const byTag = (await ingestInboundEmail(store, config, mail({ subject: "Re: [#VT-1001] Tracker offline", text: "Still offline" }))) as any;
    // Reply to the customer's own first mail from another device: no tag, In-Reply-To only.
    const byHeader = (await ingestInboundEmail(store, config, mail({ subject: "Re: Tracker offline", inReplyTo: original.messageId }))) as any;
    expect(byTag.action).toBe("appended");
    expect(byHeader.action).toBe("appended");
    expect(byTag.ticket.id).toBe(created.ticket.id);
    expect(byHeader.ticket.id).toBe(created.ticket.id);
    // Only the first message triggered an acknowledgement.
    expect(sent).toHaveLength(1);
    expect(store.listTickets({ status: "all" }).total).toBe(1);
  });

  it("does not store the same email twice", async () => {
    const original = mail();
    await ingestInboundEmail(store, config, original);
    expect((await ingestInboundEmail(store, config, original)).action).toBe("duplicate");
  });

  it("never auto-replies to auto-replies, and files out-of-office on the ticket", async () => {
    await ingestInboundEmail(store, config, mail());
    const ooo = await ingestInboundEmail(
      store,
      config,
      mail({ subject: "Automatic reply: [#VT-1001] Tracker offline", headers: { "auto-submitted": "auto-replied" } })
    );
    expect(ooo.action).toBe("appended");
    const bounce = await ingestInboundEmail(store, config, mail({ from: { email: "mailer-daemon@mx.test", name: "" }, subject: "Undeliverable" }));
    expect(bounce.action).toBe("created");
    expect((bounce as any).acknowledged).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("uses Reply-To from web forms as the requester", async () => {
    const result = (await ingestInboundEmail(
      store,
      config,
      mail({ from: { email: "forms@site.test", name: "Website" }, replyTo: { email: "kim@customer.test", name: "Kim" } })
    )) as any;
    expect(result.ticket.requesterEmail).toBe("kim@customer.test");
    expect(sent[0].to).toEqual(["kim@customer.test"]);
  });

  it("an agent answering from their company mailbox lands on the same ticket as an agent reply", async () => {
    const original = mail();
    const created = (await ingestInboundEmail(store, config, original)) as any;
    const fromAgent = (await ingestInboundEmail(
      store,
      config,
      mail({ from: { email: "joel@vivitelematics.com", name: "Joel" }, subject: "RE: Tracker offline", inReplyTo: original.messageId })
    )) as any;
    expect(fromAgent.ticket.id).toBe(created.ticket.id);
    expect(fromAgent.ticket.status).toBe("pending");
    const messages = store.readMessages(created.ticket.id);
    expect(messages.filter((m) => m.kind === "agent")).toHaveLength(1);
  });

  it("customer reply reopens a resolved ticket", async () => {
    const created = (await ingestInboundEmail(store, config, mail())) as any;
    store.updateTicket(created.ticket.id, { status: "resolved" }, new Date().toISOString());
    const reply = (await ingestInboundEmail(store, config, mail({ subject: "Re: [#VT-1001] Tracker offline" }))) as any;
    expect(reply.ticket.status).toBe("open");
  });
});

describe("agent replies from the Support Centre", () => {
  it("emails the requester on the ticket thread, assigns the agent and sets pending", async () => {
    const original = mail({ cc: ["ops@customer.test"] });
    const created = (await ingestInboundEmail(store, config, original)) as any;
    sent = [];
    const result = await sendAgentReply(store, config, {
      ticketId: created.ticket.id,
      body: "We restarted the device.",
      agent: { id: "u1", name: "Joel M", email: "joel@vivitelematics.com" }
    });
    expect(result.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toEqual(["ann@customer.test"]);
    expect(sent[0].cc).toEqual(["ops@customer.test"]);
    expect(sent[0].subject).toBe("[#VT-1001] Tracker offline");
    expect(sent[0].from).toBe("Joel M - Vivi Telematics Support <support@vivitelematics.com>");
    expect(sent[0].headers["In-Reply-To"]).toBe(original.messageId);
    const ticket = store.getTicket(created.ticket.id)!;
    expect(ticket.status).toBe("pending");
    expect(ticket.assigneeId).toBe("u1");
    // The customer's answer to the agent comes back to the same ticket.
    const answer = (await ingestInboundEmail(store, config, mail({ subject: "Re: [#VT-1001] Tracker offline", text: "Works now" }))) as any;
    expect(answer.ticket.id).toBe(ticket.id);
    expect(answer.ticket.status).toBe("open");
  });

  it("keeps a failed send on the ticket and reports it", async () => {
    const created = (await ingestInboundEmail(store, config, mail())) as any;
    failSend = true;
    const result = await sendAgentReply(store, config, {
      ticketId: created.ticket.id,
      body: "Hello",
      agent: { id: "u1", name: "Joel", email: "joel@vivitelematics.com" }
    });
    expect(result.ok).toBe(false);
    const last = store.readMessages(created.ticket.id).at(-1)!;
    expect(last.deliveryStatus).toBe("failed");
    expect(store.getTicket(created.ticket.id)!.status).toBe("open");
  });

  it("internal notes are never emailed", async () => {
    const created = (await ingestInboundEmail(store, config, mail())) as any;
    sent = [];
    addInternalNote(store, { ticketId: created.ticket.id, body: "Check SIM", agent: { id: "u1", name: "Joel", email: "" } });
    expect(sent).toHaveLength(0);
    expect(store.readMessages(created.ticket.id).some((m) => m.kind === "note")).toBe(true);
  });
});
