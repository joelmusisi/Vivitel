import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import ViviLogo from "../components/ViviLogo";
import { canForPath, getApiKey, login, registerDemoAccount, requestPasswordReset } from "../utils/api";
import { phonePostLoginPath, POST_LOGIN_PATH_KEY, requiresMandatoryLogin, shouldUsePhoneMode } from "../utils/phoneMode";
import { isRegionId, readActiveRegion, rememberActiveRegion, REGION_IDS, REGION_SERVERS, type RegionId } from "../utils/regionServers";
import { APP_VERSION } from "../appVersion";
import LanguageSelect from "../components/LanguageSelect";
import { MaintenanceLoginNotice } from "../components/MaintenanceNotice";
import { useI18n } from "../i18n/useI18n";

function InputIcon({ children }: { children: React.ReactNode }) {
  return <span className="auth-input-icon" aria-hidden="true">{children}</span>;
}

function MailIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M4 6h16v12H4z" />
      <path d="M4 7l8 6 8-6" />
    </svg>
  );
}

function LockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M7 11V8a5 5 0 0 1 10 0v3" />
      <rect x="6" y="11" width="12" height="10" rx="2" />
    </svg>
  );
}

function EyeIcon({ open }: { open: boolean }) {
  return open ? (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
      <path d="M2 12s4-7 10-7c2.4 0 4.5 1 6.2 2.3" />
      <path d="M22 12s-4 7-10 7c-2.4 0-4.5-1-6.2-2.3" />
      <path d="M3 3l18 18" />
    </svg>
  );
}

function BackArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 5L4 9l4 4" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  );
}

function AndroidAppIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3.5" width="18" height="5" rx="1.5" />
      <rect x="3" y="9.5" width="18" height="5" rx="1.5" />
      <rect x="3" y="15.5" width="18" height="5" rx="1.5" />
      <path d="M6.5 6h.01M6.5 12h.01M6.5 18h.01" />
    </svg>
  );
}

function AndroidLogoIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M6 18a1 1 0 0 0 1 1h1v3a1.5 1.5 0 0 0 3 0v-3h2v3a1.5 1.5 0 0 0 3 0v-3h1a1 1 0 0 0 1-1V8H6v10zM3.5 8A1.5 1.5 0 0 0 2 9.5v7a1.5 1.5 0 0 0 3 0v-7A1.5 1.5 0 0 0 3.5 8zm17 0A1.5 1.5 0 0 0 19 9.5v7a1.5 1.5 0 0 0 3 0v-7A1.5 1.5 0 0 0 20.5 8zM15.53 2.16l1.3-1.3a.5.5 0 0 0-.7-.7l-1.48 1.47A5.96 5.96 0 0 0 12 1c-.96 0-1.86.23-2.66.63L7.85.15a.5.5 0 0 0-.7.7l1.31 1.31A5.98 5.98 0 0 0 6 7h12a5.98 5.98 0 0 0-2.47-4.84zM10 5H9V4h1v1zm5 0h-1V4h1v1z" />
    </svg>
  );
}

/**
 * Black satin awareness ribbon. Each part is a thick stroke along a centre line (loop, back tail,
 * front tail); the tails are cut at a slant and the front tail casts a soft shadow where it crosses.
 */
function MourningRibbon() {
  return (
    <svg className="auth-showcase__ribbon" viewBox="0 0 240 460" aria-hidden="true">
      <defs>
        {/* One satin sheen shared by the loop and the front tail, so they read as a single strand. */}
        <linearGradient id="auth-ribbon-satin" gradientUnits="userSpaceOnUse" x1="30" y1="0" x2="230" y2="460">
          <stop offset="0" stopColor="#34353b" />
          <stop offset="0.16" stopColor="#0b0b0e" />
          <stop offset="0.3" stopColor="#303137" />
          <stop offset="0.42" stopColor="#0c0c0f" />
          <stop offset="0.56" stopColor="#4b4c54" />
          <stop offset="0.68" stopColor="#111115" />
          <stop offset="0.84" stopColor="#2c2d33" />
          <stop offset="1" stopColor="#060607" />
        </linearGradient>
        {/* Back tail: mostly in shadow. */}
        <linearGradient id="auth-ribbon-back" gradientUnits="userSpaceOnUse" x1="40" y1="300" x2="110" y2="330">
          <stop offset="0" stopColor="#1d1e22" />
          <stop offset="0.5" stopColor="#08080a" />
          <stop offset="1" stopColor="#141518" />
        </linearGradient>
        <clipPath id="auth-ribbon-back-cut">
          <polygon points="0,0 240,0 240,460 92,460 20,412 0,412" />
        </clipPath>
        <clipPath id="auth-ribbon-front-cut">
          <polygon points="0,0 240,0 240,402 168,452 0,452" />
        </clipPath>
        <filter id="auth-ribbon-shadow" x="-30%" y="-10%" width="160%" height="130%">
          <feDropShadow dx="-5" dy="7" stdDeviation="6" floodColor="#000000" floodOpacity="0.55" />
        </filter>
      </defs>
      <g fill="none" strokeWidth="46" strokeLinejoin="round">
        <path
          d="M120 205 C90 243 62 320 40 470"
          stroke="url(#auth-ribbon-back)"
          clipPath="url(#auth-ribbon-back-cut)"
        />
        <path
          d="M120 205 C88 165 66 122 70 80 C74 44 98 26 120 26 C142 26 166 44 170 80 C174 122 152 165 120 205"
          stroke="url(#auth-ribbon-satin)"
        />
        <g filter="url(#auth-ribbon-shadow)">
          <path
            d="M104 184 C109 191 114 198 120 205 C150 243 178 320 200 470"
            stroke="url(#auth-ribbon-satin)"
            clipPath="url(#auth-ribbon-front-cut)"
          />
        </g>
      </g>
    </svg>
  );
}

type BackdropDot = { x: number; y: number; r: number; o: number };

/**
 * Dots laid out on spokes fanning out from a corner. Each ring is turned a little
 * further than the last, so the spokes bend into the sweeping lines of the artwork;
 * dots shrink and fade with distance from the corner.
 */
function radialDots(options: {
  cx: number;
  cy: number;
  innerRadius: number;
  outerRadius: number;
  ringGap: number;
  fromDeg: number;
  toDeg: number;
  stepDeg: number;
  twistDeg: number;
  maxDot: number;
  width: number;
  height: number;
}): BackdropDot[] {
  const dots: BackdropDot[] = [];
  const span = options.outerRadius - options.innerRadius;
  for (let ring = 0, radius = options.innerRadius; radius <= options.outerRadius; ring++, radius += options.ringGap) {
    const fade = 1 - (radius - options.innerRadius) / span;
    const dotRadius = 0.5 + (options.maxDot - 0.5) * fade;
    for (let deg = options.fromDeg; deg <= options.toDeg; deg += options.stepDeg) {
      const angle = ((deg + ring * options.twistDeg) * Math.PI) / 180;
      const x = options.cx + radius * Math.cos(angle);
      const y = options.cy + radius * Math.sin(angle);
      if (x < 0 || y < 0 || x > options.width || y > options.height) continue;
      dots.push({
        x: Math.round(x * 10) / 10,
        y: Math.round(y * 10) / 10,
        r: Math.round(dotRadius * 100) / 100,
        o: Math.round((0.15 + 0.8 * fade) * 100) / 100
      });
    }
  }
  return dots;
}

const TOP_DOTS = radialDots({
  cx: 700,
  cy: -90,
  innerRadius: 130,
  outerRadius: 680,
  ringGap: 17,
  fromDeg: 80,
  toDeg: 200,
  stepDeg: 2.6,
  twistDeg: 0.9,
  maxDot: 2.6,
  width: 620,
  height: 520
});

const BOTTOM_DOTS = radialDots({
  cx: -90,
  cy: 540,
  innerRadius: 120,
  outerRadius: 540,
  ringGap: 15,
  fromDeg: -100,
  toDeg: 20,
  stepDeg: 2.6,
  twistDeg: -0.9,
  maxDot: 2,
  width: 460,
  height: 460
});

const ANDROID_APP_URL ="https://vivitel-mobile-app.s3.ca-east-006.backblazeb2.com/mobile-app/vivitel-mobile-direct.apk";

const serverLoginUrl =(region: RegionId) => `https://${REGION_SERVERS[region].host}/login?server=${region}`;

const stayOnThisHost = (region: RegionId) => {
  if (typeof window === "undefined") return true;
  const host = String(window.location.hostname ?? "").trim().toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;
  return host === REGION_SERVERS[region].host;
};

export default function Login() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const [searchParams] = useSearchParams();
  const requestedServer = searchParams.get("server");
  const year = new Date().getFullYear();
  const [panel, setPanel] = useState<"signin" | "demo">("signin");
  const [name, setName] = useState("");
  const [organisation, setOrganisation] = useState("");
  const [dealer, setDealer] = useState("");
  const [databaseName, setDatabaseName] = useState("");
  const [siteName, setSiteName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [remember, setRemember] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Account locked after 3 failed sign-ins: offer Reset password / Contact support under the message.
  const [locked, setLocked] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);
  const [serverId, setServerId] = useState<RegionId>(() => (isRegionId(requestedServer) ? requestedServer : readActiveRegion()));

  const mandatoryLogin = requiresMandatoryLogin();
  const phoneLayout = shouldUsePhoneMode();

  const getPostLoginPath = () => {
    const phoneDefault = phonePostLoginPath();
    const nativeDefault = mandatoryLogin
      ? phoneDefault
      : canForPath("/Track/tracking/live", "view")
        ? "/Track/tracking/live"
        : phoneDefault;
    if (typeof window === "undefined") return "/";
    const stored = String(window.localStorage.getItem(POST_LOGIN_PATH_KEY) ?? "").trim();
    if (!stored.startsWith("/")) return mandatoryLogin ? nativeDefault : "/";
    if (stored === "/login" || stored === "/reset-password") {
      return mandatoryLogin ? nativeDefault : "/";
    }
    return stored || (mandatoryLogin ? nativeDefault : "/");
  };

  const consumePostLoginPath = () => {
    const target = getPostLoginPath();
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(POST_LOGIN_PATH_KEY);
    }
    return target;
  };

  useEffect(() => {
    if (!getApiKey()) return;
    navigate(consumePostLoginPath(), { replace: true });
  }, [navigate]);

  useEffect(() => {
    if (!isRegionId(requestedServer)) return;
    if (!stayOnThisHost(requestedServer)) {
      window.location.replace(serverLoginUrl(requestedServer));
      return;
    }
    rememberActiveRegion(requestedServer);
  }, [requestedServer]);

  const onSelectServer = (value: string) => {
    if (!isRegionId(value)) return;
    setError(null);
    if (!stayOnThisHost(value)) {
      window.location.assign(serverLoginUrl(value));
      return;
    }
    setServerId(value);
    rememberActiveRegion(value);
  };

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    const e = email.trim();
    const p = password;
    const region = isRegionId(serverId) ? serverId : undefined;
    if (region) rememberActiveRegion(region);
    if (panel === "demo") {
      const displayName = name.trim();
      const hierarchy = {
        organisation: organisation.trim(),
        dealer: dealer.trim(),
        database: databaseName.trim(),
        site: siteName.trim()
      };
      if (!displayName || !e || !p || !hierarchy.organisation || !hierarchy.dealer || !hierarchy.database || !hierarchy.site) {
        setError(t("Enter your name, email, password, and the organisation, dealer, database, and site."));
        return;
      }
      if (p.length < 8) {
        setError(t("Password must be at least 8 characters."));
        return;
      }
      setBusy(true);
      try {
        const created = await registerDemoAccount({
          name: displayName,
          email: e,
          password: p,
          ...hierarchy,
          region: isRegionId(serverId) ? serverId : undefined
        });
        if (!created.ok) {
          setError(created.error ?? t("Could not create the demo account."));
          return;
        }
        const result = await login(e, p, region);
        if (!result.ok) {
          setNotice(created.message ?? t("Demo account created. Your 14 days have started. Sign in to begin."));
          setPanel("signin");
          return;
        }
        if (getApiKey()) navigate(consumePostLoginPath(), { replace: true });
        else setError(t("Login token was not saved."));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (!e || !p) {
      setError(t("Enter email and password."));
      return;
    }
    setBusy(true);
    try {
      setLocked(false);
      const result = await login(e, p, region);
      if (!result.ok) {
        setLocked(Boolean(result.locked));
        setError(result.error ?? t("Login failed."));
        return;
      }
      // If token is stored successfully, go to last visited page (or home).
      if (getApiKey()) navigate(consumePostLoginPath(), { replace: true });
      else setError(t("Login token was not saved."));
    } finally {
      setBusy(false);
    }
  };

  const onForgotPassword = async () => {
    setError(null);
    setNotice(null);
    const e = email.trim();
    if (!e) {
      setError(t("Enter your email first."));
      return;
    }
    setResetBusy(true);
    try {
      const result = await requestPasswordReset(e);
      if (!result.ok) {
        setError(result.error ?? t("Could not request a password reset."));
        return;
      }
      if (result.resetUrl && typeof window !== "undefined") {
        const parsed = new URL(result.resetUrl, window.location.origin);
        navigate(`${parsed.pathname}${parsed.search}${parsed.hash}`);
        return;
      }
      setNotice(result.message ?? t("If an account exists for this email, reset instructions will be sent."));
    } finally {
      setResetBusy(false);
    }
  };

  return (
    <div className={`auth-page auth-page--hero${phoneLayout ? " auth-page--phone" : ""}`}>
      <div className="auth-backdrop" aria-hidden="true">
        <svg className="auth-backdrop__dots auth-backdrop__dots--top" viewBox="0 0 620 520">
          {TOP_DOTS.map((dot, i) => (
            <circle key={i} cx={dot.x} cy={dot.y} r={dot.r} fill="#ffffff" opacity={dot.o} />
          ))}
        </svg>
        <svg className="auth-backdrop__dots auth-backdrop__dots--bottom" viewBox="0 0 460 460">
          {BOTTOM_DOTS.map((dot, i) => (
            <circle key={i} cx={dot.x} cy={dot.y} r={dot.r} fill="#ffffff" opacity={dot.o} />
          ))}
        </svg>
        <svg className="auth-backdrop__wave auth-backdrop__wave--top" viewBox="0 0 600 260" preserveAspectRatio="none">
          <defs>
            <linearGradient id="auth-wave-top" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#9ad63a" />
              <stop offset="1" stopColor="#2f7d12" />
            </linearGradient>
          </defs>
          <path d="M0 0H600C430 34 250 26 0 190Z" fill="rgba(255,255,255,0.07)" />
          <path d="M0 0H330C230 18 110 58 0 150Z" fill="url(#auth-wave-top)" />
        </svg>
        <svg className="auth-backdrop__wave auth-backdrop__wave--bottom" viewBox="0 0 1440 260" preserveAspectRatio="none">
          <defs>
            <linearGradient id="auth-wave-lime" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#3fa516" />
              <stop offset="0.5" stopColor="#8fcf2e" />
              <stop offset="1" stopColor="#5fa828" />
            </linearGradient>
            <linearGradient id="auth-wave-deep" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor="#1f6a14" />
              <stop offset="1" stopColor="#0a330c" />
            </linearGradient>
          </defs>
          <path d="M0 110C260 230 520 250 800 150C1040 70 1250 40 1440 60V260H0Z" fill="url(#auth-wave-lime)" />
          <path d="M0 190C300 280 560 250 840 185C1080 130 1280 110 1440 120V260H0Z" fill="url(#auth-wave-deep)" />
        </svg>
      </div>

      <div className="auth-layout">
        <section className="auth-showcase">
          <ViviLogo variant="dark" className="auth-showcase__logo" />
          <h2 className="auth-showcase__tagline">
            <span>{t("Unify Your Operations,")}</span>
            <em>{t("Unlock Your Potential.")}</em>
          </h2>
          <p className="auth-showcase__text">
            {t(
              "Intelligent fleet management, vehicle tracking, video telematics, asset monitoring and connectivity solutions — all in one platform."
            )}
          </p>
        </section>

        {/* Centre column on wide screens, between the brand block and the sign-in card. */}
        <div className="auth-ribbon-stage">
          <MourningRibbon />
        </div>

        <section className="auth-card" aria-label={t("Sign in")}>
          <MaintenanceLoginNotice />

          <div className="auth-card__header">
            <div className="auth-card__title-row">
              <h1 className="auth-card__title">
                {panel === "demo" ? t("Start a 14-day demo") : t("Welcome back")}
              </h1>
              <div className="auth-card__tools">
                {!mandatoryLogin && (
                  <Link to="/" className="auth-icon-btn" aria-label={t("Back to website")} title={t("Back to website")}>
                    <BackArrowIcon />
                  </Link>
                )}
                <a
                  className="auth-icon-btn"
                  href={ANDROID_APP_URL}
                  aria-label={t("VIVi Mobile (Android Version)")}
                  title={t("VIVi Mobile (Android Version)")}
                >
                  <AndroidAppIcon />
                </a>
                <LanguageSelect className="auth-language-select" compact />
              </div>
            </div>
            {panel === "demo" && (
              <p className="auth-card__lead">{t("Basic User access for 14 continuous days")}</p>
            )}
            {mandatoryLogin && (
              <p className="auth-card__sublead">
                {t("Use the same email and password as on desktop to access your fleet.")}
              </p>
            )}
          </div>

          <>
          <form onSubmit={onSubmit} className="auth-form">
            {panel === "demo" && (
              <>
              <label className="auth-field">
                <div className="auth-label">{t("Your name")}</div>
                <div className="auth-input-wrap">
                  <InputIcon>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                      <circle cx="12" cy="8" r="3" />
                      <path d="M5 19c1.4-3 3.8-4.5 7-4.5S17.6 16 19 19" />
                    </svg>
                  </InputIcon>
                  <input
                    className="auth-input"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    autoComplete="name"
                    placeholder="Ada Mensah"
                  />
                </div>
              </label>
              <label className="auth-field">
                <div className="auth-label">{t("Organisation")}</div>
                <div className="auth-input-wrap">
                  <input className="auth-input" value={organisation} onChange={(e) => setOrganisation(e.target.value)} placeholder="Northstar Logistics" />
                </div>
              </label>
              <label className="auth-field">
                <div className="auth-label">{t("Dealer")}</div>
                <div className="auth-input-wrap">
                  <input className="auth-input" value={dealer} onChange={(e) => setDealer(e.target.value)} placeholder="Harbour Motors" />
                </div>
              </label>
              <label className="auth-field">
                <div className="auth-label">{t("Database")}</div>
                <div className="auth-input-wrap">
                  <input className="auth-input" value={databaseName} onChange={(e) => setDatabaseName(e.target.value)} placeholder="Fleet East" />
                </div>
              </label>
              <label className="auth-field">
                <div className="auth-label">{t("Site")}</div>
                <div className="auth-input-wrap">
                  <input className="auth-input" value={siteName} onChange={(e) => setSiteName(e.target.value)} placeholder="Mombasa Yard" />
                </div>
              </label>
              </>
            )}
            <label className="auth-field">
              <div className="auth-label">{t("Server")}</div>
              <div className="auth-input-wrap">
                <select
                  className="auth-input auth-select"
                  value={serverId}
                  onChange={(e) => onSelectServer(e.target.value)}
                  aria-label={t("Server")}
                >
                  {REGION_IDS.map((id) => (
                    <option key={id} value={id}>
                      {REGION_SERVERS[id].label}
                    </option>
                  ))}
                </select>
              </div>
            </label>
            <label className="auth-field">
              <div className="auth-label">{t("Work Email")}</div>
              <div className="auth-input-wrap">
                <InputIcon>
                  <MailIcon />
                </InputIcon>
                <input
                  className="auth-input"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  autoComplete="username"
                  placeholder="name@vivitelematics.com"
                />
              </div>
            </label>

            <label className="auth-field">
              <div className="auth-label-row">
                <div className="auth-label">{t("Password")}</div>
                <button
                  type="button"
                  className="auth-link"
                  onClick={onForgotPassword}
                  disabled={resetBusy || busy}
                >
                  {resetBusy ? t("Requesting…") : t("Forgot password?")}
                </button>
              </div>
              <div className="auth-input-wrap">
                <InputIcon>
                  <LockIcon />
                </InputIcon>
                <input
                  className="auth-input"
                  type={showPassword ? "text" : "password"}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  placeholder="••••••••"
                />
                <button
                  type="button"
                  className="auth-input-toggle"
                  aria-label={showPassword ? t("Hide password") : t("Show password")}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  <EyeIcon open={showPassword} />
                </button>
              </div>
            </label>

            <label className="auth-check">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              <span>{t("Remember device")}</span>
            </label>

            {error && (
              <div className="auth-error" role="alert">
                {error}
                {locked ? (
                  <div className="auth-locked-actions">
                    <button type="button" className="auth-link" onClick={onForgotPassword} disabled={resetBusy}>
                      {resetBusy ? t("Requesting…") : t("Reset password")}
                    </button>
                    <span aria-hidden="true">·</span>
                    <a className="auth-link" href="mailto:support@vivitelematics.com?subject=Account%20locked">
                      {t("Contact support")}
                    </a>
                  </div>
                ) : null}
              </div>
            )}
            {notice && (
              <div className="auth-notice" role="status">
                {notice}
              </div>
            )}

            <button type="submit" className="auth-btn auth-btn--primary" disabled={busy}>
              {busy
                ? panel === "demo"
                  ? t("Creating demo…")
                  : t("Signing in…")
                : panel === "demo"
                  ? t("Create demo and sign in")
                  : t("Access Ground Dashboard →")}
            </button>

            <div className="auth-actions">
              <button
                type="button"
                className="auth-link"
                onClick={() => {
                  setError(null);
                  setNotice(null);
                  setPanel((current) => (current === "demo" ? "signin" : "demo"));
                }}
              >
                {panel === "demo" ? t("Back to sign in") : t("Start a 14-day demo")}
              </button>
              {panel === "signin" && (
                <a className="auth-btn auth-btn--android" href={ANDROID_APP_URL}>
                  <AndroidLogoIcon />
                  <span>{t("VIVi Mobile (Android Version)")}</span>
                </a>
              )}
            </div>

            <div className="auth-legal">
              {t("vivi Telematics Platform v{version} · System Status", { version: APP_VERSION })}
            </div>
          </form>
          </>
        </section>
      </div>

      <footer className="auth-footer">
        {t("© {year} Vivitel. All rights reserved.", { year })}
      </footer>
    </div>
  );
}
