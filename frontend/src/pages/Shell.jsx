import { useCallback, useEffect, useMemo, useState } from "react";
import { Navigate, NavLink, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { setSignOutReason, useLiveEvents, useSession, WorkspaceCtx } from "../session";
import { ProtectionLayer } from "../protection";
import { AgreementGate } from "./Agreement";
import { Avatar, Icon, relTime, useToast } from "../ui";

function readableInk(hex) {
  const h = (hex || "#000").replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return L > 0.6 ? "#14161A" : "#FFFFFF";
}

export function WsMark({ company }) {
  return (
    company.logo_url
      ? <span className="ws-mark has-logo"><img src={company.logo_url} alt="" /></span>
      : <span className="ws-mark" style={{ background: company.accent_color, color: company.primary_color }}>{company.name.replace(/[^A-Za-z]/g, "").slice(0, 1)}</span>
  );
}

function useTheme() {
  const [theme, setTheme] = useState(document.documentElement.dataset.theme || "light");
  const toggle = () => {
    const t = theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = t;
    localStorage.setItem("theme", t);
    setTheme(t);
  };
  return [theme, toggle];
}

function NotificationsDrawer({ onClose, onChange }) {
  const nav = useNavigate();
  const [data, setData] = useState(null);
  const load = useCallback(() => api("/notifications", { params: { limit: 40 } }).then(setData), []);
  useEffect(() => { load(); }, [load]);
  const open = async (n) => {
    if (!n.read_at) await api("/notifications/read", { method: "POST", body: [n.id] });
    onChange(); onClose();
    if (n.link) nav(n.link);
  };
  const markAll = async () => { await api("/notifications/read", { method: "POST" }); onChange(); load(); };
  return (
    <div className="drawer" role="dialog" aria-label="Notifications">
      <div className="card-head"><h3>Notifications</h3><button className="btn sm ghost" onClick={markAll}>Mark all read</button></div>
      {!data ? <div className="loading"><span className="spinner" /></div> : data.items.length === 0 ? <div className="empty"><h4>You're all caught up</h4></div> : (
        <ul className="list">
          {data.items.map((n) => (
            <li key={n.id} className={`click notif ${n.read_at ? "" : "unread"}`} onClick={() => open(n)}>
              <div className="t">{n.title}</div>
              {n.body && <div className="small muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{n.body}</div>}
              <div className="small faint">{relTime(n.created_at)}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Shell({ admin = false }) {
  const { cid } = useParams();
  const { user, workspaces, signOut, refresh } = useSession();
  const nav = useNavigate();
  const loc = useLocation();
  const toast = useToast();
  const [theme, toggleTheme] = useTheme();
  const [menu, setMenu] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  const [sideOpen, setSideOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [reviewCount, setReviewCount] = useState(0);
  const [tick, setTick] = useState(0);
  const [q, setQ] = useState("");

  const ws = useMemo(() => workspaces.find((w) => String(w.company.id) === String(cid)), [workspaces, cid]);
  const can = (p) => ws?.permissions?.includes(p);

  const refreshCounts = useCallback(() => {
    api("/notifications", { params: { unread_only: true, limit: 1 } }).then((r) => setUnread(r.unread)).catch(() => {});
    if (ws && ws.permissions.includes("jobs.review")) api(`/companies/${ws.company.id}/review-queue`).then((r) => setReviewCount(r.length)).catch(() => {});
  }, [ws]);
  useEffect(() => { refreshCounts(); }, [refreshCounts]);
  useEffect(() => { setSideOpen(false); setUserMenu(false); setMenu(false); }, [loc.pathname]);
  useEffect(() => { if (ws) localStorage.setItem("portal.lastCompany", ws.company.id); }, [ws]);

  useLiveEvents((m) => {
    if (m.type === "notification") {
      toast(m.notification.title);
      setTick((t) => t + 1);
      refreshCounts();
    } else if (m.type === "protection_updated") {
      refresh();
    } else if (m.type === "banned") {
      endSession(m.message);
    }
  });

  const endSession = useCallback((message) => {
    setSignOutReason(message);
    signOut();
    nav("/login", { replace: true });
  }, [signOut, nav]);
  const onIdle = useCallback(() => endSession("You were signed out after a period of inactivity."), [endSession]);

  if (!admin && !ws) return <Navigate to="/" replace />;

  const brand = admin ? { primary_color: "#1B1D22", accent_color: "#C9A227" } : ws.company;
  const style = { "--brand": brand.primary_color, "--accent": brand.accent_color, "--brand-ink": readableInk(brand.primary_color) };
  const base = `/c/${cid}`;
  const link = (to, icon, label, extra) => (
    <NavLink to={to} end={to === base}><Icon name={icon} />{label}{extra ? <span className="count">{extra}</span> : null}</NavLink>
  );

  const search = (e) => { e.preventDefault(); if (!admin && q.trim()) nav(`${base}/jobs?q=${encodeURIComponent(q.trim())}`); };
  const wsContext = ws ? { ...ws, tick } : null;

  return (
    <div className="shell" style={style}>
      <aside className={`sidebar ${sideOpen ? "open" : ""}`}>
        <div className="ws-switch">
          <button className="ws-button" onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu}>
            {admin ? <span className="ws-mark" style={{ background: "#C9A227", color: "#1B1D22" }}><Icon name="shield" size={16} /></span> : <WsMark company={ws.company} />}
            <span className="grow"><div className="ws-name">{admin ? "Organisation" : ws.company.name}</div><div className="ws-role">{admin ? "Super administrator" : ws.role_label}</div></span>
            <Icon name="chevron" size={16} />
          </button>
          {menu && (
            <div className="ws-menu" role="menu">
              {workspaces.map((w) => (
                <button key={w.company.id} role="menuitem" onClick={() => nav(`/c/${w.company.id}`)}>
                  <WsMark company={w.company} /><span><div style={{ fontWeight: 600 }}>{w.company.name}</div><div className="small faint">{w.role_label}</div></span>
                </button>
              ))}
              {user.is_super_admin && <button role="menuitem" onClick={() => nav("/admin")}><span className="ws-mark" style={{ background: "#1B1D22", color: "#C9A227" }}><Icon name="shield" size={16} /></span><span style={{ fontWeight: 600 }}>Organisation admin</span></button>}
            </div>
          )}
        </div>

        {admin ? (
          <nav className="nav">
            <div className="nav-label">Organisation</div>
            <NavLink to="/admin" end><Icon name="home" />Overview</NavLink>
            <NavLink to="/admin/companies"><Icon name="layers" />Companies</NavLink>
            <NavLink to="/admin/users"><Icon name="users" />Users & access</NavLink>
            <NavLink to="/admin/protection"><Icon name="lock" />Portal protection</NavLink>
            <NavLink to="/admin/audit"><Icon name="shield" />Audit log</NavLink>
            <NavLink to="/admin/emails"><Icon name="send" />Email delivery</NavLink>
            <NavLink to="/admin/access"><Icon name="lock" />Sales access</NavLink>
            <NavLink to="/admin/system"><Icon name="settings" />System</NavLink>
          </nav>
        ) : (
          <nav className="nav">
            <div className="nav-label">Work</div>
            {link(base, "home", "Dashboard")}
            {link(`${base}/jobs`, "briefcase", can("jobs.view_all") ? "Jobs" : "My jobs")}
            {can("jobs.review") && link(`${base}/review`, "checks", "Review center", reviewCount || null)}
            {link(`${base}/projects`, "folder", "Projects")}
            {link(`${base}/calendar`, "calendar", "Calendar")}
            {link(`${base}/growth`, "target", "Growth")}
            {can("sales.use") && link(`${base}/prospects`, "store", "Prospects")}
            <div className="nav-label">People</div>
            {link(`${base}/messages`, "chat", "Messages")}
            {link(`${base}/team`, "users", "Team")}
            {link(`${base}/performance`, "chart", "Performance")}
            {can("reports.view") && link(`${base}/reports`, "report", "Reports")}
            <div className="nav-label">Workspace</div>
            {link(`${base}/settings`, "settings", "Settings")}
          </nav>
        )}
        <div className="sidebar-foot">{admin ? "ZIRKA · BOVIC" : ws.company.tagline || ws.company.name}</div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="icon-btn mobile-only" onClick={() => setSideOpen(!sideOpen)} aria-label="Menu"><Icon name="menu" /></button>
          {!admin ? (
            <form className="search" onSubmit={search} role="search">
              <Icon name="search" />
              <input placeholder="Search jobs by title or reference…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search jobs" />
            </form>
          ) : <div className="grow" />}
          <div className="grow" />
          <button className="icon-btn" onClick={toggleTheme} aria-label="Toggle dark mode" title="Toggle theme"><Icon name={theme === "dark" ? "sun" : "moon"} /></button>
          <button className="icon-btn" onClick={() => setNotifOpen(!notifOpen)} aria-label={`Notifications (${unread} unread)`}>
            <Icon name="bell" />{unread > 0 && <span className="dot">{unread > 99 ? "99+" : unread}</span>}
          </button>
          <div style={{ position: "relative" }}>
            <button className="btn ghost user-chip" style={{ padding: "0 6px" }} onClick={() => setUserMenu(!userMenu)} aria-haspopup="menu"><Avatar user={user} /><span className="hide-sm" style={{ fontWeight: 550 }}>{user.full_name.split(" ")[0]}</span></button>
            {userMenu && (
              <div className="ws-menu" style={{ left: "auto", right: 0, width: 220 }} role="menu">
                <div style={{ padding: "6px 8px 8px" }}><div style={{ fontWeight: 600 }}>{user.full_name}</div><div className="small faint">{user.email}</div></div>
                {!admin && <button role="menuitem" onClick={() => nav(`${base}/settings`)}><Icon name="settings" size={16} />Profile & security</button>}
                {!admin && <button role="menuitem" onClick={() => nav(`${base}/performance`)}><Icon name="chart" size={16} />My performance</button>}
                <button role="menuitem" onClick={() => { signOut(); nav("/login"); }}><Icon name="logout" size={16} />Sign out</button>
              </div>
            )}
          </div>
        </header>
        {notifOpen && <NotificationsDrawer onClose={() => setNotifOpen(false)} onChange={refreshCounts} />}
        <main className="content" onClick={() => { notifOpen && setNotifOpen(false); }}>
          <WorkspaceCtx.Provider value={wsContext}>
            {!admin && ws.agreement_pending ? <AgreementGate company={ws.company} agreement={ws.agreement_pending} /> : <div className="page" key={loc.pathname}><Outlet /></div>}
          </WorkspaceCtx.Provider>
        </main>
      </div>
      {!admin && ws.protection && <ProtectionLayer settings={ws.protection} user={user} company={ws.company} onIdle={onIdle} />}
    </div>
  );
}
