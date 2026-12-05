// Connection awareness: a banner when the internet or the portal server is
// unreachable (with automatic reconnect), and a slim loading bar at the top
// of the page while requests are in flight.
import { useCallback, useEffect, useRef, useState } from "react";
import { BUSY_EVENT, NET_EVENT, RETRY_EVENT } from "./api";
import { Icon } from "./ui";

const CHECK_EVERY_S = 5;

async function serverReachable() {
  if (!navigator.onLine) return false;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(`/api/health?t=${Date.now()}`, { cache: "no-store", signal: ctrl.signal });
    clearTimeout(t);
    return res.ok;
  } catch {
    return false;
  }
}

export function ConnectionBanner() {
  // ok | offline | unreachable | restored
  const [state, setState] = useState(navigator.onLine ? "ok" : "offline");
  const [checking, setChecking] = useState(false);
  const [countdown, setCountdown] = useState(CHECK_EVERY_S);
  const stateRef = useRef(state);
  stateRef.current = state;

  const markDown = useCallback((offline) => {
    setState(offline || !navigator.onLine ? "offline" : "unreachable");
    setCountdown(CHECK_EVERY_S);
  }, []);

  const markUp = useCallback(() => {
    if (stateRef.current === "offline" || stateRef.current === "unreachable") {
      setState("restored");
      window.dispatchEvent(new CustomEvent(RETRY_EVENT));
    }
  }, []);

  const check = useCallback(async () => {
    setChecking(true);
    const ok = await serverReachable();
    setChecking(false);
    if (ok) markUp();
    else markDown(!navigator.onLine);
    setCountdown(CHECK_EVERY_S);
  }, [markDown, markUp]);

  // Browser online/offline + results of real API calls.
  useEffect(() => {
    const onOffline = () => markDown(true);
    const onOnline = () => check();
    const onNet = (e) => (e.detail?.ok ? markUp() : markDown(e.detail?.offline));
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    window.addEventListener(NET_EVENT, onNet);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      window.removeEventListener(NET_EVENT, onNet);
    };
  }, [check, markDown, markUp]);

  // While down: count down and re-check automatically.
  useEffect(() => {
    if (state !== "offline" && state !== "unreachable") return;
    const t = setInterval(() => {
      setCountdown((c) => {
        if (c <= 1) { check(); return CHECK_EVERY_S; }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [state, check]);

  // "Back online" fades out on its own.
  useEffect(() => {
    if (state !== "restored") return;
    const t = setTimeout(() => setState("ok"), 3500);
    return () => clearTimeout(t);
  }, [state]);

  if (state === "ok") return null;
  if (state === "restored") {
    return (
      <div className="net-banner ok" role="status" aria-live="polite">
        <Icon name="wifi" size={18} /><span><b>You're back online.</b> Refreshing your data…</span>
      </div>
    );
  }
  const offline = state === "offline";
  return (
    <div className={`net-banner ${offline ? "bad" : "warn"}`} role="alert" aria-live="assertive">
      <Icon name="wifiOff" size={18} />
      <span className="grow">
        <b>{offline ? "No internet connection." : "Can't reach the portal."}</b>{" "}
        {offline ? "Check your Wi-Fi or mobile data. Your work on this page is kept." : "Your internet may be slow, or the server is restarting."}
        <span className="net-retry-in">{checking ? " Checking…" : ` Retrying in ${countdown}s.`}</span>
      </span>
      <button className="btn sm" onClick={check} disabled={checking}>{checking ? <span className="spinner sm" /> : <Icon name="refresh" />}Try now</button>
    </div>
  );
}

/** Slim progress bar at the very top while API requests are running. */
export function TopProgress() {
  const [phase, setPhase] = useState("idle"); // idle | running | done
  const showTimer = useRef();
  const hideTimer = useRef();
  useEffect(() => {
    const onBusy = (e) => {
      const n = e.detail;
      clearTimeout(hideTimer.current);
      if (n > 0) {
        // Only show for requests slower than 150ms, so fast pages don't flicker.
        if (!showTimer.current) showTimer.current = setTimeout(() => setPhase("running"), 150);
      } else {
        clearTimeout(showTimer.current);
        showTimer.current = null;
        setPhase((p) => (p === "running" ? "done" : p));
        hideTimer.current = setTimeout(() => setPhase("idle"), 450);
      }
    };
    window.addEventListener(BUSY_EVENT, onBusy);
    return () => { window.removeEventListener(BUSY_EVENT, onBusy); clearTimeout(showTimer.current); clearTimeout(hideTimer.current); };
  }, []);
  if (phase === "idle") return null;
  return <div className={`top-progress ${phase}`} role="progressbar" aria-label="Loading" aria-busy={phase === "running"}><i /></div>;
}
