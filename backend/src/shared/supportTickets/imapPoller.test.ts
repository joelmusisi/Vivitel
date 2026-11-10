import { describe, expect, it } from "vitest";
import { parseRawEmail, readImapSettings } from "./imapPoller";

const raw = [
  "From: \"Ann Lee\" <Ann@Customer.test>",
  "To: support@vivitelematics.com",
  "Cc: ops@customer.test",
  "Subject: Re: [#VT-1001] Tracker offline",
  "Message-ID: <abc123@customer.test>",
  "In-Reply-To: <vt-1001.x@vivitelematics.com>",
  "References: <first@customer.test> <vt-1001.x@vivitelematics.com>",
  "Date: Tue, 10 Nov 2026 08:00:00 +0000",
  "MIME-Version: 1.0",
  "Content-Type: multipart/mixed; boundary=\"b1\"",
  "",
  "--b1",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Still offline after restart.",
  "--b1",
  "Content-Type: text/plain; name=\"log.txt\"",
  "Content-Disposition: attachment; filename=\"log.txt\"",
  "",
  "gps lost",
  "--b1--",
  ""
].join("\r\n");

describe("parseRawEmail", () => {
  it("reads addresses, threading headers, body and attachments", async () => {
    const email = await parseRawEmail(Buffer.from(raw));
    expect(email.from).toEqual({ email: "ann@customer.test", name: "Ann Lee" });
    expect(email.cc).toEqual(["ops@customer.test"]);
    expect(email.messageId).toBe("<abc123@customer.test>");
    expect(email.inReplyTo).toBe("<vt-1001.x@vivitelematics.com>");
    expect(email.references).toEqual(["<first@customer.test>", "<vt-1001.x@vivitelematics.com>"]);
    expect(email.text.trim()).toBe("Still offline after restart.");
    expect(email.attachments.map((a) => a.filename)).toEqual(["log.txt"]);
  });
});

describe("readImapSettings", () => {
  it("is off until host, user and password are all set", () => {
    expect(readImapSettings({ SUPPORT_IMAP_HOST: "mail.test", SUPPORT_IMAP_USER: "support@x.test" } as any)).toBeNull();
    const s = readImapSettings({ SUPPORT_IMAP_HOST: "mail.test", SUPPORT_IMAP_USER: "support@x.test", SUPPORT_IMAP_PASSWORD: "p" } as any)!;
    expect(s).toMatchObject({ port: 993, secure: true, mailbox: "INBOX", backfillHours: 0, pollMs: 60_000 });
  });
});
