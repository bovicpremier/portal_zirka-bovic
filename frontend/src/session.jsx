import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, setUnauthorizedHandler, tokenStore } from "./api";

const SessionCtx = createContext(null);

export function SessionProvider({ children }) {
  const [state, setState] = useState({ loading: true, user: null, workspaces: [] });

  const refresh = useCallback(async () => {
    if (!tokenStore.get()) return setState({ loading: false, user: null, workspaces: [] });
    try {
      const me = await api("/auth/me");
      setState({ loading: false, user: me.user, workspaces: me.workspaces });
    } catch {
      tokenStore.clear();
      setState({ loading: false, user: null, workspaces: [] });
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      tokenStore.clear();
      setState({ loading: false, user: null, workspaces: [] });
    });
    refresh();
  }, [refresh]);

  const signIn = useCallback((payload, remember) => {
    tokenStore.set(payload.access_token, remember);
    setState({ loading: false, user: payload.user, workspaces: payload.workspaces });
  }, []);

  const signOut = useCallback(() => {
    tokenStore.clear();
    setState({ loading: false, user: null, workspaces: [] });
  }, []);

  const value = useMemo(() => ({ ...state, refresh, signIn, signOut }), [state, refresh, signIn, signOut]);
  return <SessionCtx.Provider value={value}>{children}</SessionCtx.Provider>;
}

export const useSession = () => useContext(SessionCtx);

// A message shown once on the sign-in page (ban, idle sign-out).
const REASON_KEY = "portal.signoutReason";
export function setSignOutReason(msg) {
  try { sessionStorage.setItem(REASON_KEY, msg); } catch { /* storage unavailable */ }
}
export function takeSignOutReason() {
  try { const m = sessionStorage.getItem(REASON_KEY); sessionStorage.removeItem(REASON_KEY); return m || ""; } catch { return ""; }
}

// Current workspace (company) context, provided by the Shell.
export const WorkspaceCtx = createContext(null);
export function useWorkspace() {
  const ws = useContext(WorkspaceCtx);
  const can = useCallback((p) => ws?.permissions?.includes(p), [ws]);
  return { ...ws, can, cid: ws?.company?.id };
}

// Live notifications over WebSocket with automatic reconnect.
export function useLiveEvents(onEvent) {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    let ws, timer, alive = true, retry = 0, ping;
    const connect = () => {
      const token = tokenStore.get();
      if (!token || !alive) return;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/api/ws?token=${encodeURIComponent(token)}`);
      ws.onopen = () => { retry = 0; ping = setInterval(() => ws.readyState === 1 && ws.send("ping"), 25000); };
      ws.onmessage = (e) => { try { const m = JSON.parse(e.data); if (m.type !== "pong") handler.current?.(m); } catch { /* ignore */ } };
      ws.onclose = () => { clearInterval(ping); if (alive) timer = setTimeout(connect, Math.min(30000, 1000 * 2 ** retry++)); };
    };
    connect();
    return () => { alive = false; clearTimeout(timer); clearInterval(ping); ws?.close(); };
  }, []);
}
