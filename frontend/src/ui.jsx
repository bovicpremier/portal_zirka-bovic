import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { WorkspaceCtx } from "./session";
import { RETRY_EVENT } from "./api";

// ------------------------------------------------------------------ icons (inline, stroke-based)
const P = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  briefcase: "M3 7h18v13H3zM8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18",
  check: "M20 6 9 17l-5-5",
  checks: "M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11",
  folder: "M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75",
  chart: "M3 3v18h18M7 15l4-4 3 3 5-6",
  calendar: "M3 5h18v16H3zM16 3v4M8 3v4M3 10h18",
  chat: "M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z",
  file: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z",
  bell: "M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3",
  sun: "M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM12 1v2M12 21v2M4.2 4.2l1.4 1.4M18.4 18.4l1.4 1.4M1 12h2M21 12h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4",
  moon: "M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z",
  plus: "M12 5v14M5 12h14",
  x: "M18 6 6 18M6 6l12 12",
  upload: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12",
  download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3",
  link: "M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  menu: "M3 6h18M3 12h18M3 18h18",
  chevron: "m6 9 6 6 6-6",
  left: "m15 18-6-6 6-6",
  right: "m9 18 6-6-6-6",
  send: "M22 2 11 13M22 2l-7 20-4-9-9-4z",
  play: "m6 3 14 9-14 9z",
  megaphone: "M3 11v2a1 1 0 0 0 1 1h2l5 4V6L6 10H4a1 1 0 0 0-1 1zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13",
  globe: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2",
  alert: "M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01",
  layers: "m12 2 10 5-10 5L2 7zM2 17l10 5 10-5M2 12l10 5 10-5",
  edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  report: "M9 17v-6M13 17V7M17 17v-3M3 3h18v18H3z",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4M12 15v2",
  ban: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM5.6 5.6l12.8 12.8",
  wifi: "M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M2 9a15 15 0 0 1 20 0M12 20h.01",
  wifiOff: "M2 2l20 20M8.5 16a5 5 0 0 1 7 0M5 12.5a10 10 0 0 1 5.2-2.7M16.7 10.8A10 10 0 0 1 19 12.5M2 9a15 15 0 0 1 4.3-2.8M10.7 5.1A15 15 0 0 1 22 9M12 20h.01",
  snowflake: "M12 2v20M4.9 6l14.2 12M4.9 18 19.1 6M9.5 3.5 12 6l2.5-2.5M9.5 20.5 12 18l2.5 2.5M3 9.3l3.3.9-.9 3.3M21 14.7l-3.3-.9.9-3.3M3 14.7l3.3-.9-.9-3.3M21 9.3l-3.3.9.9 3.3",
  tree: "M12 2 6 10h3l-4 6h5v4h4v-4h5l-4-6h3z",
  camera: "M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  refresh: "M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  eyeOff: "M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-2.9 3.8M6.6 6.6C3.7 8.4 2 12 2 12s3.6 7 10 7a9.8 9.8 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01",
  flame: "M12 22c4 0 7-2.7 7-6.8 0-3.2-2-5.6-3.6-7.4-.3 1.6-1.2 2.8-2.4 3.4C13.5 7.6 11.8 4.4 9 2c.4 3.3-1.4 5.7-3 7.6C4.6 11.3 5 12.7 5 15.2 5 19.3 8 22 12 22z",
  heart: "M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21.2l8.8-8.8a5.5 5.5 0 0 0 0-7.8z",
  trending: "M23 6l-9.5 9.5-5-5L1 18M17 6h6v6",
  minus: "M5 12h14",
  external: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3",
  pause: "M6 4h4v16H6zM14 4h4v16h-4z",
  phone: "M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z",
  mail: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM22 6l-10 7L2 6",
  pin: "M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5",
  sparkle: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8zM5 2l.6 1.4L7 4l-1.4.6L5 6l-.6-1.4L3 4l1.4-.6z",
  store: "M3 9l1.5-5h15L21 9M3 9v11h18V9M3 9h18M9 20v-6h6v6M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0",
  star: "M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  walk: "M13 4a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM9.5 22l2-7 2.5 2v5M7 10.5l3-3.5 3.5 1.5 2 3.5 3 1M10 7l-1.5 6.5",
  note: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5",
  columns: "M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z",
};

/** Password field with a show/hide (eye) toggle. Accepts the same props as <input>. */
export function PasswordInput({ className = "", ...props }) {
  const [show, setShow] = useState(false);
  return (
    <span className="pw-wrap">
      <input {...props} className={`input ${className}`} type={show ? "text" : "password"} />
      <button type="button" className="pw-toggle" onMouseDown={(e) => e.preventDefault()} onClick={(e) => { e.preventDefault(); setShow((s) => !s); }}
        aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} title={show ? "Hide password" : "Show password"}>
        <Icon name={show ? "eyeOff" : "eye"} size={18} />
      </button>
    </span>
  );
}

export function Icon({ name, size, ...rest }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      width={size} height={size} aria-hidden="true" {...rest}>
      <path d={P[name] || P.file} />
    </svg>
  );
}

// ------------------------------------------------------------------ formatting
export const toDate = (d) => {
  if (!d) return null;
  const s = String(d);
  if (s.length === 10) return new Date(s + "T00:00:00");
  return new Date(/[zZ]|[+-]\d\d:\d\d$/.test(s) ? s : s + "Z");
};
export const fmtDate = (d, opts) => (d ? toDate(d).toLocaleDateString(undefined, opts || { day: "numeric", month: "short", year: "numeric" }) : "—");
export const fmtDateTime = (d) => (d ? toDate(d).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");
export function relTime(d) {
  if (!d) return "—";
  const diff = (toDate(d).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (abs < 60) return "just now";
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), "day");
  return fmtDate(d);
}
export const fmtBytes = (n) => (n == null ? "" : n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
export const pct = (v) => (v == null ? "—" : `${Math.round(v)}%`);
export const titleCase = (s) => (s || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

// ------------------------------------------------------------------ status & priority
export const JOB_STATUS = {
  new: ["New", ""],
  assigned: ["Assigned", "info"],
  acknowledged: ["Acknowledged", "info"],
  in_progress: ["In progress", "violet"],
  under_review: ["Under review", "warn"],
  revision_required: ["Revision required", "warn"],
  approved: ["Approved", "ok"],
  completed: ["Completed", "ok"],
  cancelled: ["Cancelled", ""],
  overdue: ["Overdue", "bad"],
};
export const SUB_STATUS = {
  pending: ["Awaiting review", "warn"],
  approved: ["Approved", "ok"],
  rejected: ["Rejected", "bad"],
  revision_requested: ["Revisions requested", "warn"],
  superseded: ["Superseded", ""],
};
export function StatusPill({ status, map = JOB_STATUS }) {
  const [label, tone] = map[status] || [titleCase(status), ""];
  return <span className={`pill ${tone}`}>{label}</span>;
}
export function Priority({ value }) {
  const n = { low: 1, medium: 2, high: 3, urgent: 4 }[value] || 0;
  return (
    <span className={`prio p-${value}`} title={`${titleCase(value)} priority`}>
      <i>{[1, 2, 3, 4].map((i) => <b key={i} className={i <= n ? "on" : ""} />)}</i>
      {titleCase(value)}
    </span>
  );
}
export const JOB_TYPES = {
  general: "General", video: "Video editing", social_media: "Social media", web_development: "Web development", administrative: "Administrative",
};

// ------------------------------------------------------------------ avatar
const AV = ["#3B5B8C", "#7A4E8E", "#2E7D6B", "#A15C2F", "#4E6E2E", "#8E3B4E", "#355E7A", "#6A5A2E"];
export function Avatar({ user, size, src }) {
  const photo = src ?? user?.avatar_url;
  const [broken, setBroken] = useState(null);
  if (!user) return null;
  const initials = (user.full_name || user.email || "?").split(/\s+/).map((s) => s[0]).slice(0, 2).join("").toUpperCase();
  const bg = AV[(user.id || initials.charCodeAt(0)) % AV.length];
  if (photo && broken !== photo) {
    return (
      <span className={`avatar has-photo ${size || ""}`} style={{ background: bg }} title={user.full_name}>
        <img src={photo} alt="" loading="lazy" draggable="false" onError={() => setBroken(photo)} />
      </span>
    );
  }
  return <span className={`avatar ${size || ""}`} style={{ background: bg }} title={user.full_name}>{initials}</span>;
}
export function AvatarStack({ users = [], max = 4 }) {
  return (
    <span className="avatars">
      {users.slice(0, max).map((u) => <Avatar key={u.id} user={u} />)}
      {users.length > max && <span className="avatar" style={{ background: "var(--text-3)" }}>+{users.length - max}</span>}
    </span>
  );
}

// ------------------------------------------------------------------ structure
export function PageHead({ eyebrow, title, sub, children }) {
  return (
    <div className="page-head">
      <div>
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className="row wrap">{children}</div>}
    </div>
  );
}
export function Card({ title, sub, actions, children, flush, className = "", style }) {
  return (
    <section className={`card ${className}`} style={style}>
      {(title || actions) && (
        <div className="card-head">
          <div><h3>{title}</h3>{sub && <div className="sub">{sub}</div>}</div>
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      <div className={`card-body ${flush ? "flush" : ""}`}>{children}</div>
    </section>
  );
}
export function Empty({ title, children }) {
  return <div className="empty"><h4>{title}</h4>{children && <div className="small">{children}</div>}</div>;
}
// ---- loading & load errors -------------------------------------------------
// useAsync reports failed loads here; <Loading/> turns into a friendly error
// with a retry button instead of spinning forever.
const LOAD_ERROR_EVENT = "portal:load-error";
let lastLoadError = { at: 0, error: null };
function reportLoadError(error) {
  lastLoadError = { at: Date.now(), error };
  window.dispatchEvent(new CustomEvent(LOAD_ERROR_EVENT, { detail: lastLoadError }));
}
export function retryLoads() {
  window.dispatchEvent(new CustomEvent(RETRY_EVENT));
}

export function LoadError({ error, onRetry = retryLoads, compact = false }) {
  const net = error?.network;
  const denied = error?.status === 403;
  const missing = error?.status === 404;
  const title = net ? (navigator.onLine ? "Can't reach the portal" : "You're offline")
    : denied ? "You don't have access to this" : missing ? "Not found" : "This page didn't load";
  return (
    <div className={`load-error ${compact ? "compact" : ""}`} role="alert">
      <span className={`load-error-ico ${net ? "net" : ""}`}><Icon name={net ? "wifiOff" : denied ? "lock" : "alert"} size={22} /></span>
      <h4>{title}</h4>
      <p>{error?.message || "Something went wrong. Please try again."}</p>
      {!denied && !missing && <button className="btn" onClick={onRetry}><Icon name="refresh" />Try again</button>}
    </div>
  );
}

export function Loading({ rows = 3, label = "Loading" }) {
  const [mountedAt] = useState(() => Date.now());
  const [error, setError] = useState(null);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const onErr = (e) => { if (e.detail.at >= mountedAt) setError(e.detail.error); };
    const onRetry = () => setError(null);
    window.addEventListener(LOAD_ERROR_EVENT, onErr);
    window.addEventListener(RETRY_EVENT, onRetry);
    const t = setTimeout(() => setSlow(true), 8000);
    return () => { window.removeEventListener(LOAD_ERROR_EVENT, onErr); window.removeEventListener(RETRY_EVENT, onRetry); clearTimeout(t); };
  }, [mountedAt]);
  if (error) return <LoadError error={error} />;
  return (
    <div className="skeleton-wrap" role="status" aria-label={label} aria-busy="true">
      {Array.from({ length: rows }, (_, i) => (
        <div className="skeleton-row" key={i} style={{ "--i": i }}>
          <span className="sk sk-avatar" />
          <span className="grow"><span className="sk sk-line" style={{ width: `${70 - i * 12}%` }} /><span className="sk sk-line short" /></span>
        </div>
      ))}
      {slow && <div className="small muted skeleton-slow"><span className="spinner sm" /> Still loading… your connection may be slow.</div>}
    </div>
  );
}

/** Full-screen splash while the session is restored on first load. */
export function AppSplash() {
  return (
    <div className="app-splash" role="status" aria-label="Loading the portal">
      <div className="app-splash-marks"><img src="/logos/zirka-mark.png" alt="" /><img src="/logos/bovic-mark.png" alt="" /></div>
      <div className="app-splash-bar"><i /></div>
      <div className="small muted">Loading your workspace…</div>
    </div>
  );
}
export function Field({ label, help, children, className = "" }) {
  return <label className={`field ${className}`}><span>{label}</span>{children}{help && <small className="help">{help}</small>}</label>;
}
export function Tabs({ tabs, value, onChange }) {
  if (tabs.length < 2) return null;
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button key={t.value} role="tab" aria-selected={value === t.value} className={value === t.value ? "active" : ""} onClick={() => onChange(t.value)}>
          {t.label}{t.count != null && <span className="n">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
export function Segmented({ options, value, onChange }) {
  return (
    <div className="seg">
      {options.map((o) => <button key={o.value} className={value === o.value ? "on" : ""} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}
export function Modal({ title, onClose, children, footer, wide, icon, sub, className = "" }) {
  useEffect(() => {
    const k = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? "wide" : ""} ${className}`} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          {icon ? (
            <div className="modal-title"><span className="modal-icon"><Icon name={icon} size={20} /></span><div><h2>{title}</h2>{sub && <p>{sub}</p>}</div></div>
          ) : <h2>{title}</h2>}
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
export function Progress({ total, done, review = 0, late = 0 }) {
  if (!total) return <div className="progress" />;
  return (
    <div className="progress" role="img" aria-label={`${done} of ${total} complete`}>
      {done > 0 && <i className="done" style={{ width: `${(done / total) * 100}%` }} />}
      {review > 0 && <i className="review" style={{ width: `${(review / total) * 100}%` }} />}
      {late > 0 && <i className="late" style={{ width: `${(late / total) * 100}%` }} />}
    </div>
  );
}
// ------------------------------------------------------------------ worker-facing status
const TRACK = ["Assigned", "Working", "Submitted", "Reviewed", "Done"];

/** Where a job is, in the five plain steps a worker cares about, plus the tone of the current step. */
export function trackState(job) {
  const s = job.status;
  const last = job.latest_submission;
  if (s === "cancelled") return { idx: -1, tone: "bad", label: "Cancelled" };
  if (s === "completed") return { idx: 5, tone: "ok", label: "Done" };
  if (s === "approved") return { idx: 5, tone: "ok", label: "Approved, nice work" };
  if (s === "under_review") return { idx: 2, tone: "info", label: "Waiting for review" };
  if (s === "revision_required") return { idx: 1, tone: "warn", label: "Changes requested" };
  if (last?.status === "rejected") return { idx: 1, tone: "bad", label: "Not approved, try again" };
  if (s === "overdue") return { idx: 1, tone: "bad", label: "Overdue" };
  if (["new", "assigned"].includes(s) && job.acknowledged === false) return { idx: 0, tone: "info", label: "New, please acknowledge" };
  if (last?.stage === "draft" && last.status === "approved") return { idx: 1, tone: "ok", label: "Draft approved, upload the final" };
  return { idx: 1, tone: "info", label: s === "in_progress" ? "In progress" : "Ready to start" };
}

export function StatusTracker({ job, compact = false }) {
  const { idx, tone, label } = trackState(job);
  if (idx < 0) return <span className="pill bad">Cancelled</span>;
  const fill = Math.min(100, (Math.min(idx, TRACK.length - 1) / (TRACK.length - 1)) * 100);
  return (
    <div className={`tracker tone-${tone} ${compact ? "compact" : ""}`} role="img" aria-label={`Status: ${label}`}>
      <div className="tracker-line"><i style={{ width: `${fill}%` }} /></div>
      <ol>
        {TRACK.map((t, i) => (
          <li key={t} className={i < idx || idx === 5 ? "done" : i === idx ? "now" : ""}>
            <span className="dot">{i < idx || idx === 5 ? <Icon name="check" size={11} /> : null}</span>
            <span className="t">{t}</span>
          </li>
        ))}
      </ol>
      {!compact && <div className={`tracker-label tone-${tone}`}>{label}</div>}
    </div>
  );
}

export function Stars({ value, size = 14 }) {
  if (!value) return null;
  return (
    <span className="stars" role="img" aria-label={`${value} out of 5`} style={{ fontSize: size }}>
      {[1, 2, 3, 4, 5].map((n) => <span key={n} className={n <= Math.round(value) ? "on" : ""}>★</span>)}
    </span>
  );
}

/** "Due in 3 days" / "Overdue by 2 days" with a colour that matches the urgency. */
export function DueChip({ deadline, done }) {
  if (!deadline) return <span className="due">No deadline</span>;
  const ms = toDate(deadline) - new Date();
  const days = Math.round(Math.abs(ms) / 864e5);
  const hours = Math.round(Math.abs(ms) / 36e5);
  const span = days >= 1 ? `${days} day${days > 1 ? "s" : ""}` : `${Math.max(1, hours)} hour${hours > 1 ? "s" : ""}`;
  if (done) return <span className="due">Deadline {fmtDate(deadline)}</span>;
  if (ms < 0) return <span className="due late"><Icon name="alert" size={13} />Overdue by {span}</span>;
  return <span className={`due ${ms < 48 * 36e5 ? "soon" : ""}`}><Icon name="clock" size={13} />Due in {span}</span>;
}

export function FileChip({ file, onOpen, onPreview }) {
  const ext = (file.filename.split(".").pop() || "").slice(0, 4);
  const downloadsBlocked = !!useContext(WorkspaceCtx)?.protection?.block_downloads;
  return (
    <div className="file">
      <span className="ico">{ext}</span>
      <div className="grow">
        <div className="cell-title" style={{ fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{file.filename}</div>
        <div className="cell-sub">{fmtBytes(file.size_bytes)} · {fmtDate(file.created_at)}</div>
      </div>
      {onPreview && <button className="btn sm ghost" onClick={onPreview}><Icon name="play" />Preview</button>}
      {downloadsBlocked
        ? !onPreview && <span className="small faint">Download disabled</span>
        : <button className="btn sm" onClick={onOpen}><Icon name="download" />Download</button>}
    </div>
  );
}

// ------------------------------------------------------------------ hooks
export function useAsync(fn, deps) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const run = useCallback(async (silent) => {
    if (!silent) setState((s) => ({ ...s, loading: true }));
    try {
      const data = await fnRef.current();
      setState({ loading: false, data, error: null });
    } catch (e) {
      setState((s) => (silent && s.data ? { ...s, loading: false } : { loading: false, data: null, error: e }));
      if (e?.status !== 401 && !(silent && stateRef.current.data)) reportLoadError(e);
    }
  }, []);
  const stateRef = useRef(state);
  stateRef.current = state;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { run(); }, deps);
  // When the connection comes back (or the user taps "Try again"), retry failed loads
  // and quietly refresh the ones that already have data.
  useEffect(() => {
    const onRetry = () => run(!!stateRef.current.data);
    window.addEventListener(RETRY_EVENT, onRetry);
    return () => window.removeEventListener(RETRY_EVENT, onRetry);
  }, [run]);
  return { ...state, reload: () => run(true), setData: (d) => setState((s) => ({ ...s, data: typeof d === "function" ? d(s.data) : d })) };
}

// ------------------------------------------------------------------ motion helpers
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Animates a number from its previous value to `value` (ease-out). */
export function CountUp({ value, duration = 900, format = (n) => n }) {
  const [shown, setShown] = useState(() => (reducedMotion() || typeof value !== "number" ? value : 0));
  const from = useRef(typeof value === "number" && !reducedMotion() ? 0 : value);
  useEffect(() => {
    if (typeof value !== "number" || reducedMotion()) { setShown(value); from.current = value; return; }
    const start = performance.now();
    const a = typeof from.current === "number" ? from.current : 0;
    let raf;
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      setShown(Math.round(a + (value - a) * eased));
      if (t < 1) raf = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <>{typeof shown === "number" ? format(shown) : shown}</>;
}

const CELEBRATE_EVENT = "portal:celebrate";
/** Shows a short success animation: celebrate("Work submitted", "Your manager has been notified"). */
export function celebrate(title, sub, tone = "ok") {
  window.dispatchEvent(new CustomEvent(CELEBRATE_EVENT, { detail: { title, sub, tone, id: Math.random() } }));
}
export function Celebration() {
  const [c, setC] = useState(null);
  useEffect(() => {
    let t;
    const on = (e) => { setC(e.detail); clearTimeout(t); t = setTimeout(() => setC(null), 2200); };
    window.addEventListener(CELEBRATE_EVENT, on);
    return () => { window.removeEventListener(CELEBRATE_EVENT, on); clearTimeout(t); };
  }, []);
  if (!c) return null;
  return (
    <div className={`celebrate tone-${c.tone}`} key={c.id} role="status" aria-live="polite" onClick={() => setC(null)}>
      <div className="celebrate-card">
        <svg className="celebrate-check" viewBox="0 0 52 52" aria-hidden="true">
          <circle cx="26" cy="26" r="24" fill="none" />
          <path fill="none" d="M15 27 l7 7 l15 -16" />
        </svg>
        {c.tone === "ok" && <div className="confetti" aria-hidden="true">{Array.from({ length: 14 }, (_, i) => <i key={i} style={{ "--k": i }} />)}</div>}
        <h3>{c.title}</h3>
        {c.sub && <p>{c.sub}</p>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ toasts
const ToastCtx = createContext(() => {});
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((msg, kind = "info") => {
    const id = Math.random();
    setItems((xs) => [...xs, { id, msg, kind }]);
    setTimeout(() => setItems((xs) => xs.map((x) => (x.id === id ? { ...x, leaving: true } : x))), 3900);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" aria-live="polite">{items.map((t) => <div key={t.id} className={`toast ${t.kind} ${t.leaving ? "leaving" : ""}`}><Icon name={t.kind === "error" ? "alert" : "check"} size={16} /><span>{t.msg}</span></div>)}</div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn, success) => {
    setBusy(true);
    try {
      const r = await fn();
      if (success) toast(success);
      return r;
    } catch (e) {
      toast(e.message || "Something went wrong", "error");
      throw e;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return [run, busy];
}

/** Small "⋯" button that opens a menu of less common actions. */
export function MoreMenu({ label, children }) {
  const [open, setOpen] = useState(false);
  const ref = useRef();
  useEffect(() => {
    if (!open) return;
    const off = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="more-menu" ref={ref}>
      <button className={`btn icon-only ${open ? "on" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" fill="currentColor" /><circle cx="12" cy="12" r="1.8" fill="currentColor" /><circle cx="19" cy="12" r="1.8" fill="currentColor" /></svg>
      </button>
      {open && <div className="menu-pop" role="menu" onClick={() => setOpen(false)}>{children}</div>}
    </div>
  );
}

export const JOB_TYPE_ICON = { general: "layers", video: "play", social_media: "megaphone", web_development: "globe", administrative: "file" };
/** Colour family for a job status: bad | warn | ok | muted | "" (brand). */
export const jobTone = (s) => ({ overdue: "bad", revision_required: "warn", under_review: "warn", approved: "ok", completed: "ok", cancelled: "muted" }[s] || "");

/** Two-button switch between a card grid and a table. */
export function LayoutToggle({ value, onChange }) {
  const grid = <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9"><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></svg>;
  const list = <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round"><path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" /></svg>;
  return (
    <div className="layout-toggle" role="group" aria-label="Layout">
      <button className={value === "cards" ? "on" : ""} aria-pressed={value === "cards"} title="Cards" onClick={() => onChange("cards")}>{grid}</button>
      <button className={value === "table" ? "on" : ""} aria-pressed={value === "table"} title="Table" onClick={() => onChange("table")}>{list}</button>
    </div>
  );
}
/** A remembered choice (per browser), e.g. card or table layout. */
export function usePref(key, initial) {
  const [v, setV] = useState(() => { try { return localStorage.getItem(key) ?? initial; } catch { return initial; } });
  const set = useCallback((x) => { setV(x); try { localStorage.setItem(key, x); } catch { /* private mode */ } }, [key]);
  return [v, set];
}
