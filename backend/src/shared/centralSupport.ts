/**
 * Central Support: one support page for Vivi Telematics, Files and Bwena IoT.
 *
 * The browser only ever talks to its own app. That app signs a server-to-server call with
 * CENTRAL_SUPPORT_SECRET (the same value on all three), and the app being opened decides for itself
 * whether this person may work at its desk. The same file lives in all three repositories.
 *
 * Settings on each app:
 *  - CENTRAL_SUPPORT_SECRET  shared secret, 32 characters or more
 *  - CENTRAL_SUPPORT_AGENTS  e-mails allowed to cross between apps, comma separated (nobody by default)
 *  - CENTRAL_SUPPORT_URLS    optional "files=https://…,bwena=https://…" to replace the addresses below
 */

export type SupportAppId = "vivitel" | "files" | "bwena";
export type SupportPerson = { email: string; name: string };
type SupportEnv = {
  CENTRAL_SUPPORT_SECRET?: string;
  CENTRAL_SUPPORT_AGENTS?: string;
  CENTRAL_SUPPORT_URLS?: string;
};

export const SUPPORT_APPS: Array<{ id: SupportAppId; label: string; url: string }> = [
  { id: "vivitel", label: "Vivi Telematics", url: "https://api.vivitelematics.ca/support/central" },
  { id: "files", label: "Files", url: "https://app.filesusa.com/api/support/central" },
  { id: "bwena", label: "Bwena IoT", url: "https://bwena-iot-systems.bwena.workers.dev/api/support/central" },
];

const MAX_AGE_MS = 2 * 60_000;
const HEADER = "x-central-support";
const encoder = new TextEncoder();

const DESK_CALLS: Array<[string, RegExp]> = [
  ["GET", /^(access|status|agents|tickets|tickets\/[\w-]{1,64}|attachments\/[\w-]{1,64})$/],
  ["POST", /^(poll|tickets\/[\w-]{1,64}|tickets\/[\w-]{1,64}\/(reply|note|close))$/],
];

/** Only these desk calls can cross between apps. */
export const isDeskCall = (method: string, path: string): boolean =>
  DESK_CALLS.some(([verb, shape]) => verb === method.toUpperCase() && shape.test(path));

const secretOf = (env: SupportEnv): string => {
  const secret = String(env.CENTRAL_SUPPORT_SECRET ?? "").trim();
  return secret.length >= 32 ? secret : "";
};

/** Whether this person was given Central Support across apps. Being an administrator is not enough. */
export function mayCrossApps(env: SupportEnv, email: string): boolean {
  const me = String(email ?? "").trim().toLowerCase();
  return (
    Boolean(me) &&
    String(env.CENTRAL_SUPPORT_AGENTS ?? "")
      .toLowerCase()
      .split(/[,;\s]+/)
      .includes(me)
  );
}

function addressOf(env: SupportEnv, app: SupportAppId): string {
  for (const pair of String(env.CENTRAL_SUPPORT_URLS ?? "").split(",")) {
    const at = pair.indexOf("=");
    if (at > 0 && pair.slice(0, at).trim() === app) return pair.slice(at + 1).trim().replace(/\/+$/, "");
  }
  return SUPPORT_APPS.find((entry) => entry.id === app)?.url ?? "";
}

const toBase64 = (bytes: Uint8Array): string => {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
};
const fromBase64 = (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

const signingKey = (secret: string, use: "sign" | "verify") =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [use]);

/** Everything that matters about the call is signed, so no part of it can be swapped on the way. */
const signedText = (claim: string, method: string, pathAndQuery: string, body: string) =>
  encoder.encode([claim, method.toUpperCase(), pathAndQuery, body].join("\n"));

/** Call another app's desk for a person this app has already checked. */
export async function callDesk(
  env: SupportEnv,
  from: SupportAppId,
  to: SupportAppId,
  person: SupportPerson,
  call: { method: string; path: string; search?: string; body?: string; timeoutMs?: number }
): Promise<Response> {
  const secret = secretOf(env);
  if (!secret) return Response.json({ ok: false, error: "Central Support is not connected." }, { status: 503 });
  const pathAndQuery = `${call.path}${call.search ?? ""}`;
  const body = call.method.toUpperCase() === "GET" ? "" : call.body || "{}";
  const claim = toBase64(
    encoder.encode(
      JSON.stringify({ from, to, email: person.email.trim().toLowerCase(), name: person.name, at: Date.now() })
    )
  );
  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingKey(secret, "sign"),
    signedText(claim, call.method, pathAndQuery, body)
  );
  try {
    const upstream = await fetch(`${addressOf(env, to)}/desk/${pathAndQuery}`, {
      method: call.method,
      headers: {
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
        [HEADER]: `${claim}.${toBase64(new Uint8Array(signature))}`,
      },
      body: body || undefined,
      redirect: "manual",
      signal: AbortSignal.timeout(call.timeoutMs ?? 45_000),
    });
    const headers = new Headers({ "cache-control": "no-store" });
    for (const name of ["content-type", "content-disposition"]) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch {
    return Response.json({ ok: false, error: "That support desk did not answer." }, { status: 502 });
  }
}

/** The person behind a signed call from another app, or null when it cannot be trusted. */
export async function readDeskCall(
  request: Request,
  env: SupportEnv,
  self: SupportAppId,
  pathAndQuery: string
): Promise<{ person: SupportPerson; from: SupportAppId; body: string } | null> {
  const secret = secretOf(env);
  const [claim, signature] = String(request.headers.get(HEADER) ?? "").split(".");
  if (!secret || !claim || !signature) return null;
  const body = request.method === "GET" ? "" : await request.text();
  try {
    const genuine = await crypto.subtle.verify(
      "HMAC",
      await signingKey(secret, "verify"),
      fromBase64(signature),
      signedText(claim, request.method, pathAndQuery, body)
    );
    if (!genuine) return null;
    const said = JSON.parse(new TextDecoder().decode(fromBase64(claim)));
    const from = SUPPORT_APPS.find((app) => app.id === said.from)?.id;
    if (!from || from === self || said.to !== self) return null;
    if (!(Math.abs(Date.now() - Number(said.at)) <= MAX_AGE_MS)) return null;
    const email = String(said.email ?? "").trim().toLowerCase();
    if (!email || !mayCrossApps(env, email)) return null;
    return { person: { email, name: String(said.name ?? "").trim() || email }, from, body };
  } catch {
    return null;
  }
}

/** The desks this person can open from here: their own, then each app that says yes. */
export async function listDesks(
  env: SupportEnv,
  self: SupportAppId,
  person: SupportPerson
): Promise<Array<{ id: SupportAppId; label: string }>> {
  const crosses = Boolean(secretOf(env)) && mayCrossApps(env, person.email);
  const open = await Promise.all(
    SUPPORT_APPS.map(async (app) => {
      if (app.id === self) return true;
      if (!crosses) return false;
      const answer = await callDesk(env, self, app.id, person, { method: "GET", path: "access", timeoutMs: 6_000 });
      const said: any = answer.ok ? await answer.json().catch(() => null) : null;
      return said?.staff === true;
    })
  );
  return SUPPORT_APPS.filter((_, index) => open[index]).map(({ id, label }) => ({ id, label }));
}

/**
 * Browser routes under <base>/: "apps" and "apps/<app>/<desk call>".
 * `person` must already have been checked as support staff of this app.
 */
export async function serveCentralSupport(
  request: Request,
  env: SupportEnv,
  self: SupportAppId,
  path: string,
  search: string,
  person: SupportPerson
): Promise<Response> {
  if (path === "apps" && request.method === "GET") {
    return Response.json({ current: self, apps: await listDesks(env, self, person) });
  }
  const [, app, call] = path.match(/^apps\/([a-z]+)\/(.+)$/) ?? [];
  const target = SUPPORT_APPS.find((entry) => entry.id === app)?.id;
  if (!target || target === self || !isDeskCall(request.method, call)) {
    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  }
  if (!mayCrossApps(env, person.email)) {
    return Response.json({ ok: false, error: "You do not have access to this support desk." }, { status: 403 });
  }
  return callDesk(env, self, target, person, {
    method: request.method,
    path: call,
    search,
    body: request.method === "GET" ? undefined : await request.text(),
  });
}
