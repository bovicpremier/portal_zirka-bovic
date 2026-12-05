// Portal protection, switched on per company by the super administrator.
//
// A web page cannot stop an operating-system screenshot. What it can do:
// hide the content whenever the window loses focus (which is what happens when
// a snipping tool or another app opens), react to the screenshot keys the
// browser does see, block copy / print / save shortcuts, and stamp every
// screen with the viewer's identity so any capture that gets out is traceable.
// Every blocked attempt is reported to the audit log.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";

const EDITABLE = "input, textarea, select, [contenteditable=''], [contenteditable='true']";

function report(cid, kind) {
  api(`/companies/${cid}/protection/events`, { method: "POST", body: { kind } }).catch(() => {});
}

function watermarkUrl(lines, dark) {
  const ink = dark ? "rgba(255,255,255,0.10)" : "rgba(20,22,26,0.09)";
  const text = lines.map((l, i) => `<text x="0" y="${i * 20}">${l.replace(/[<>&"]/g, "")}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="220"><g transform="translate(30 130) rotate(-24)" fill="${ink}" font-family="system-ui,sans-serif" font-size="14" font-weight="600">${text}</g></svg>`;
  return `url("data:image/svg+xml;utf8,${encodeURIComponent(svg)}")`;
}

function useNow(ms) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

function Watermark({ user, company }) {
  const now = useNow(60000);
  const dark = document.documentElement.dataset.theme === "dark";
  const stamp = now.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const bg = useMemo(() => watermarkUrl([user.full_name, user.email, `${company.name} · ${stamp}`], dark), [user, company, stamp, dark]);
  return <div className="protect-watermark" aria-hidden="true" style={{ backgroundImage: bg }} />;
}

export function ProtectionLayer({ settings, user, company, onIdle }) {
  const cid = company.id;
  const [shield, setShield] = useState(null); // null | "focus" | "capture"
  const lastActivity = useRef(Date.now());
  const s = settings;

  // Body classes drive the CSS rules (no selection, blank print).
  useEffect(() => {
    const cls = { "protect-nocopy": s.disable_copy, "protect-noprint": s.disable_print };
    Object.entries(cls).forEach(([c, on]) => document.body.classList.toggle(c, !!on));
    return () => Object.keys(cls).forEach((c) => document.body.classList.remove(c));
  }, [s.disable_copy, s.disable_print]);

  useEffect(() => {
    const off = [];
    const on = (target, ev, fn, opts) => { target.addEventListener(ev, fn, opts); off.push(() => target.removeEventListener(ev, fn, opts)); };
    const inEditable = (e) => e.target instanceof Element && e.target.closest(EDITABLE);

    if (s.anti_screenshot) {
      const hide = () => setShield((x) => x || "focus");
      on(window, "blur", hide);
      on(document, "visibilitychange", () => document.hidden && hide());
      on(window, "focus", () => setShield((x) => (x === "focus" ? null : x)));
      const capture = () => {
        setShield("capture");
        report(cid, "screenshot_key");
        // Overwrite whatever the OS just put on the clipboard (works where the browser allows it).
        navigator.clipboard?.writeText?.("Screenshots of this portal are not permitted.").catch(() => {});
      };
      on(window, "keyup", (e) => { if (e.key === "PrintScreen") capture(); }, true);
      on(window, "keydown", (e) => {
        const k = e.key?.toLowerCase();
        const macShot = e.metaKey && e.shiftKey && ["3", "4", "5", "6"].includes(k);
        const winSnip = e.metaKey && e.shiftKey && k === "s";
        if (e.key === "PrintScreen" || macShot || winSnip) { e.preventDefault(); capture(); }
      }, true);
    }

    if (s.disable_copy) {
      const block = (kind) => (e) => { if (!inEditable(e)) { e.preventDefault(); report(cid, kind); } };
      on(document, "copy", block("copy"), true);
      on(document, "cut", block("copy"), true);
      on(document, "contextmenu", block("context_menu"), true);
      on(document, "dragstart", (e) => { if (!inEditable(e)) e.preventDefault(); }, true);
    }

    if (s.disable_print) {
      on(window, "beforeprint", () => report(cid, "print"));
    }

    on(window, "keydown", (e) => {
      const k = e.key?.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (s.disable_print && mod && k === "p") { e.preventDefault(); report(cid, "print"); }
      if (s.block_devtools) {
        const devtools = e.key === "F12" || (mod && e.shiftKey && ["i", "j", "c"].includes(k)) || (mod && e.altKey && ["i", "j", "c"].includes(k)) || (mod && k === "u");
        if (devtools) { e.preventDefault(); report(cid, "devtools_key"); }
        if (mod && k === "s") { e.preventDefault(); report(cid, "save_key"); }
      }
    }, true);

    if (s.idle_timeout_minutes > 0) {
      const bump = () => { lastActivity.current = Date.now(); };
      ["pointermove", "pointerdown", "keydown", "scroll", "touchstart"].forEach((ev) => on(window, ev, bump, { passive: true, capture: true }));
      const t = setInterval(() => {
        if (Date.now() - lastActivity.current > s.idle_timeout_minutes * 60000) onIdle?.();
      }, 15000);
      off.push(() => clearInterval(t));
    }

    return () => off.forEach((f) => f());
  }, [cid, s.anti_screenshot, s.disable_copy, s.disable_print, s.block_devtools, s.idle_timeout_minutes, onIdle]);

  return (
    <>
      {s.watermark && <Watermark user={user} company={company} />}
      {shield && (
        <div className="protect-shield" role="alertdialog" aria-label="Content hidden">
          <div className="protect-shield-card">
            <div className="protect-shield-icon" aria-hidden="true">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8.4-8 9-4.6-.6-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>
            </div>
            <h2>{shield === "capture" ? "Screen capture blocked" : "Content hidden"}</h2>
            <p>{shield === "capture"
              ? "Screenshots of this portal are not permitted. This attempt has been recorded."
              : "This portal is protected. The content is hidden while the window is not in focus."}</p>
            <button className="btn primary" onClick={() => setShield(null)}>{shield === "capture" ? "I understand" : "Show content"}</button>
          </div>
        </div>
      )}
    </>
  );
}
