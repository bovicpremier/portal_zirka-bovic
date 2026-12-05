// Seasonal (Christmas) theme: gentle snowfall, string lights along the top bar,
// a festive greeting and a Santa hat. Switched on by the super administrator
// (Auto = 1 Dec – 6 Jan). Each person can turn the snow off for themselves.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

// ---- tiny shared store -------------------------------------------------------
let season = null;
let snowOn = (() => { try { return localStorage.getItem("portal.snow") !== "off"; } catch { return true; } })();
const listeners = new Set();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };

function applySeason(s) {
  if (s === season) return;
  season = s;
  if (s) document.documentElement.dataset.season = s;
  else delete document.documentElement.dataset.season;
  emit();
}

async function fetchSeason() {
  try {
    const r = await fetch("/api/theme", { cache: "no-store" });
    if (r.ok) applySeason((await r.json()).season || null);
  } catch { /* offline: keep whatever we had */ }
}

export const useSeason = () => useSyncExternalStore(subscribe, () => season);
export const useSnow = () => useSyncExternalStore(subscribe, () => snowOn);
export function setSnow(on) {
  snowOn = on;
  try { localStorage.setItem("portal.snow", on ? "on" : "off"); } catch { /* private mode */ }
  emit();
}
/** Called after the super admin changes the setting, so the change shows at once. */
export const refreshSeason = fetchSeason;

/** Festive greeting on the right days, otherwise the normal time-of-day greeting. */
export function seasonalGreeting(fallback) {
  if (!season) return fallback;
  const d = new Date();
  const m = d.getMonth() + 1, day = d.getDate();
  if (m === 12 && day >= 24 && day <= 26) return "Merry Christmas";
  if ((m === 12 && day === 31) || (m === 1 && day <= 2)) return "Happy New Year";
  return fallback;
}

// ---- snowfall ----------------------------------------------------------------
function Snowfall() {
  const ref = useRef();
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext("2d");
    let w, h, flakes, raf, dpr;
    const color = () => getComputedStyle(document.documentElement).getPropertyValue("--snow").trim() || "#fff";
    let fill = color();
    const make = (top) => ({
      x: Math.random() * w, y: top ? Math.random() * -h : Math.random() * h,
      r: 1 + Math.random() * 2.4, vy: 0.35 + Math.random() * 0.8, sway: Math.random() * Math.PI * 2,
      sw: 0.3 + Math.random() * 0.6, o: 0.45 + Math.random() * 0.5,
    });
    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = window.innerWidth; h = window.innerHeight;
      canvas.width = w * dpr; canvas.height = h * dpr;
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.min(90, Math.round(w / 16));
      flakes = Array.from({ length: count }, () => make(false));
    };
    const tick = () => {
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = fill;
      for (const f of flakes) {
        f.y += f.vy;
        f.sway += 0.01;
        f.x += Math.sin(f.sway) * f.sw * 0.5;
        if (f.y > h + 5) Object.assign(f, make(true), { y: -5 });
        if (f.x > w + 5) f.x = -5; else if (f.x < -5) f.x = w + 5;
        ctx.globalAlpha = f.o;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = requestAnimationFrame(tick);
    };
    const onVis = () => { cancelAnimationFrame(raf); if (!document.hidden) raf = requestAnimationFrame(tick); };
    const onTheme = new MutationObserver(() => { fill = color(); });
    onTheme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    resize();
    raf = requestAnimationFrame(tick);
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVis);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("resize", resize); document.removeEventListener("visibilitychange", onVis); onTheme.disconnect(); };
  }, []);
  return <canvas ref={ref} className="snowfall" aria-hidden="true" />;
}

/** Mounted once at the root. Fetches the season and draws the snow. */
export function Seasonal() {
  const s = useSeason();
  const snow = useSnow();
  const [reduced, setReduced] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    fetchSeason();
    const t = setInterval(fetchSeason, 10 * 60 * 1000);
    const onFocus = () => fetchSeason();
    window.addEventListener("focus", onFocus);
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const onMq = () => setReduced(mq.matches);
    mq?.addEventListener?.("change", onMq);
    return () => { clearInterval(t); window.removeEventListener("focus", onFocus); mq?.removeEventListener?.("change", onMq); };
  }, []);
  if (s !== "christmas" || !snow || reduced) return null;
  return <Snowfall />;
}

/** Top-bar button to turn the snow on/off for this person. */
export function SnowToggle({ Icon }) {
  const s = useSeason();
  const snow = useSnow();
  if (s !== "christmas") return null;
  return (
    <button className={`icon-btn snow-toggle ${snow ? "on" : ""}`} onClick={() => setSnow(!snow)}
      aria-pressed={snow} aria-label={snow ? "Turn off snow" : "Turn on snow"} title={snow ? "Turn off snow" : "Let it snow"}>
      <Icon name="snowflake" />
    </button>
  );
}

/** Small festive badge, e.g. in the worker banner. */
export function FestiveBadge({ Icon, text = "Season's greetings" }) {
  const s = useSeason();
  if (s !== "christmas") return null;
  return <span className="festive-badge"><Icon name="tree" size={14} />{text}</span>;
}
