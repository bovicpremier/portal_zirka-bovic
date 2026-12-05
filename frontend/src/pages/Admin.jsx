import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useSession } from "../session";
import { Avatar, Card, Empty, Field, Icon, Loading, Modal, PageHead, Segmented, fmtBytes, fmtDate, fmtDateTime, relTime, useAction, useAsync } from "../ui";
import { AuditTable } from "./Reports";
import { refreshSeason } from "../season";
import { WsMark } from "./Shell";
import { AccessTable } from "./SalesTools";

export default function Admin() {
  const { user } = useSession();
  const loc = useLocation();
  if (!user.is_super_admin) return <Empty title="Super administrator access required" />;
  const section = loc.pathname.split("/")[2] || "";
  return { "": <Overview />, companies: <Companies />, users: <Users />, protection: <Protection />, audit: <AuditAll />, emails: <Emails />, system: <System />, access: <SalesAccess /> }[section] || <Overview />;
}

function Overview() {
  const nav = useNavigate();
  const { data, loading } = useAsync(() => api("/admin/overview"), []);
  if (loading) return <Loading />;
  const t = data.totals;
  return (
    <>
      <PageHead eyebrow="Organisation" title="Consolidated overview" sub="Both companies at a glance." />
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="stat-strip">
          <div className="stat"><span className="label">Users</span><span className="value">{t.active_users}</span><span className="hint">{t.users} total</span></div>
          <div className="stat"><span className="label">Projects</span><span className="value">{t.projects}</span></div>
          <div className="stat"><span className="label">Active jobs</span><span className="value">{t.active_jobs}</span></div>
          <div className="stat"><span className="label">Pending approvals</span><span className="value">{t.pending_approvals}</span></div>
          <div className="stat"><span className="label">Overdue</span><span className={`value ${t.overdue ? "bad" : ""}`}>{t.overdue}</span></div>
          <div className="stat"><span className="label">Storage</span><span className="value">{fmtBytes(t.storage_bytes)}</span></div>
        </div>
      </div>
      <div className="grid g-2">
        {data.companies.map((c) => (
          <div key={c.company.id} className="card">
            <div className="card-head" style={{ background: c.company.primary_color, color: "#fff", borderRadius: "8px 8px 0 0" }}>
              <div className="row"><WsMark company={c.company} /><div><h3 style={{ color: "#fff" }}>{c.company.name}</h3><div className="small" style={{ opacity: .7 }}>{c.company.tagline}</div></div></div>
              <button className="btn sm" onClick={() => nav(`/c/${c.company.id}`)}>Open workspace</button>
            </div>
            <div className="stat-strip">
              <div className="stat"><span className="label">Employees</span><span className="value">{c.active_employees}</span></div>
              <div className="stat"><span className="label">Active jobs</span><span className="value">{c.active_jobs}</span></div>
              <div className="stat"><span className="label">Completed</span><span className="value">{c.completed_jobs}</span></div>
              <div className="stat"><span className="label">Approvals</span><span className="value">{c.pending_approvals}</span></div>
              <div className="stat"><span className="label">Overdue</span><span className={`value ${c.overdue ? "bad" : ""}`}>{c.overdue}</span></div>
            </div>
          </div>
        ))}
      </div>
      <Card title="Email delivery" style={{ marginTop: 16 }}>
        <div className="row wrap">{Object.entries(t.emails).map(([k, v]) => <span key={k} className={`pill ${k === "failed" ? "bad" : k === "pending" ? "warn" : "ok"}`}>{k}: {v}</span>)}{!Object.keys(t.emails).length && <span className="faint">No email activity yet.</span>}</div>
      </Card>
    </>
  );
}

function Companies() {
  const nav = useNavigate();
  const { refresh } = useSession();
  const { data, loading, reload } = useAsync(() => api("/admin/companies"), []);
  const [creating, setCreating] = useState(false);
  const [inviteFor, setInviteFor] = useState(null);
  const [f, setF] = useState({ slug: "", name: "", tagline: "", primary_color: "#1F3A5F", accent_color: "#E8A33D" });
  const [run, busy] = useAction();
  return (
    <>
      <PageHead eyebrow="Organisation" title="Companies" sub="Each company is an isolated workspace with its own people, data, branding and templates.">
        <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />New company</button>
      </PageHead>
      <Card flush>{loading ? <Loading /> : (
        <table className="data"><thead><tr><th>Company</th><th>Slug</th><th>Status</th><th /></tr></thead>
          <tbody>{data.map((c) => (
            <tr key={c.id}><td><div className="row"><WsMark company={c} /><div><div className="cell-title">{c.name}</div><div className="cell-sub">{c.tagline}</div></div></div></td><td className="mono">{c.slug}</td>
              <td>{c.is_active ? <span className="pill ok">Active</span> : <span className="pill">Suspended</span>}</td>
              <td style={{ textAlign: "right" }} className="nowrap">
                <button className="btn sm" onClick={() => setInviteFor(c)}>Invite administrator</button>{" "}
                <button className="btn sm ghost" onClick={() => nav(`/c/${c.id}/settings`)}>Settings</button>
              </td></tr>
          ))}</tbody></table>
      )}</Card>
      {creating && (
        <Modal title="New company workspace" onClose={() => setCreating(false)} footer={<><button className="btn" onClick={() => setCreating(false)}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { await run(() => api("/admin/companies", { method: "POST", body: f }), "Company created with default departments and email templates"); setCreating(false); reload(); refresh(); }}>Create</button></>}>
          <div className="form-grid">
            <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value, slug: f.slug || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40) })} /></Field>
            <Field label="Slug" help="Lowercase letters, numbers and dashes"><input className="input mono" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value })} /></Field>
            <Field label="Tagline" className="full"><input className="input" value={f.tagline} onChange={(e) => setF({ ...f, tagline: e.target.value })} /></Field>
            <Field label="Primary colour"><input type="color" value={f.primary_color} onChange={(e) => setF({ ...f, primary_color: e.target.value })} /></Field>
            <Field label="Accent colour"><input type="color" value={f.accent_color} onChange={(e) => setF({ ...f, accent_color: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {inviteFor && <InviteAdmin company={inviteFor} onClose={() => setInviteFor(null)} />}
    </>
  );
}

function InviteAdmin({ company, onClose }) {
  const [f, setF] = useState({ email: "", full_name: "", role: "company_admin" });
  const [sent, setSent] = useState(null);
  const [run, busy] = useAction();
  return (
    <Modal title={`Invite to ${company.name}`} onClose={onClose} footer={sent ? <button className="btn primary" onClick={onClose}>Done</button> : <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.email} onClick={async () => setSent(await run(() => api(`/companies/${company.id}/invitations`, { method: "POST", body: f }), "Invitation sent"))}>Send invitation</button></>}>
      {sent ? <div className="stack"><div className="alert ok">Invitation emailed to {sent.email}.</div>{sent.dev_link && <div className="code-block">{sent.dev_link}</div>}</div> : (
        <div className="form-grid">
          <Field label="Email" className="full"><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoFocus /></Field>
          <Field label="Full name"><input className="input" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
          <Field label="Role"><select className="select" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="company_admin">Company administrator</option><option value="manager">Manager</option></select></Field>
        </div>
      )}
    </Modal>
  );
}

function Users() {
  const [q, setQ] = useState("");
  const [show, setShow] = useState("all");
  const { data, loading, reload } = useAsync(() => api("/admin/users", { params: { q } }), [q]);
  const [run] = useAction();
  const [banning, setBanning] = useState(null);
  const banned = (data || []).filter((u) => u.is_banned).length;
  const rows = (data || []).filter((u) => show === "all" || (show === "banned") === u.is_banned);
  return (
    <>
      <PageHead eyebrow="Organisation" title="Users & access" sub="Everyone across both companies, with their workspace memberships. Banning signs a person out everywhere and stops them signing in again." />
      <div className="filters">
        <input className="input" placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} />
        <Segmented value={show} onChange={setShow} options={[{ value: "all", label: "Everyone" }, { value: "active", label: "Not banned" }, { value: "banned", label: `Banned (${banned})` }]} />
      </div>
      <Card flush>{loading ? <Loading /> : !rows.length ? <Empty title={show === "banned" ? "Nobody is banned" : "No users found"} /> : (
        <div className="table-wrap"><table className="data"><thead><tr><th>User</th><th>Workspaces</th><th>2FA</th><th>Last sign-in</th><th /></tr></thead>
          <tbody>{rows.map((u) => (
            <tr key={u.id} style={{ opacity: u.is_active && !u.is_banned ? 1 : .6 }}>
              <td><div className="row"><Avatar user={u} /><div>
                <div className="cell-title">{u.full_name} {u.is_super_admin && <span className="pill violet nodot">Super admin</span>} {u.is_banned && <span className="pill bad">Banned</span>}</div>
                <div className="cell-sub">{u.email}</div>
                {u.is_banned && <div className="small" style={{ color: "var(--bad)" }}>Banned {relTime(u.banned_at)}{u.banned_reason ? ` · ${u.banned_reason}` : ""}</div>}
              </div></div></td>
              <td className="small">{u.memberships.map((m) => <div key={m.company_id}>{m.company} · <span className="muted">{m.role.replace(/_/g, " ")}</span>{!m.is_active && " (inactive)"}</div>)}{!u.memberships.length && <span className="faint">—</span>}</td>
              <td>{u.totp_enabled ? <span className="pill ok">On</span> : <span className="pill">Off</span>}</td>
              <td className="small muted">{u.last_login_at ? relTime(u.last_login_at) : "Never"}</td>
              <td style={{ textAlign: "right" }} className="row-actions">{!u.is_super_admin && <>
                {u.is_banned
                  ? <button className="btn sm" onClick={async () => { await run(() => api(`/admin/users/${u.id}/unban`, { method: "POST" }), `${u.full_name} can sign in again`); reload(); }}>Lift ban</button>
                  : <button className="btn sm danger" onClick={() => setBanning(u)}><Icon name="ban" />Ban</button>}{" "}
                {!u.is_banned && <button className="btn sm ghost" onClick={async () => { await run(() => api(`/admin/users/${u.id}/active`, { method: "POST", params: { active: !u.is_active } }), u.is_active ? "User deactivated and signed out" : "User reactivated"); reload(); }}>{u.is_active ? "Deactivate" : "Reactivate"}</button>}
              </>}</td>
            </tr>
          ))}</tbody></table></div>
      )}</Card>
      {banning && <BanModal user={banning} onClose={() => setBanning(null)} onDone={() => { setBanning(null); reload(); }} />}
    </>
  );
}

function BanModal({ user, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const [run, busy] = useAction();
  const ban = async () => { await run(() => api(`/admin/users/${user.id}/ban`, { method: "POST", body: { reason } }), `${user.full_name} is banned and has been signed out`); onDone(); };
  return (
    <Modal title={`Ban ${user.full_name}?`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn danger solid" disabled={busy} onClick={ban}><Icon name="ban" />Ban user</button></>}>
      <div className="stack">
        <p className="muted" style={{ margin: 0 }}>{user.email} will be signed out on every device straight away and won't be able to sign in to either company until you lift the ban. Their jobs, files and history are kept.</p>
        <Field label="Reason" help="Shown to them on the sign-in page and kept in the audit log. Optional.">
          <textarea className="input" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Shared client footage outside the portal" autoFocus />
        </Field>
      </div>
    </Modal>
  );
}

const PROTECTION_OPTIONS = [
  { key: "anti_screenshot", title: "Anti-screenshot", desc: "Hides the portal whenever the window loses focus (snipping tools, screen recorders and app switching all trigger this) and blocks the Print Screen and screenshot shortcuts the browser can see. Each attempt is logged." },
  { key: "watermark", title: "Identity watermark", desc: "Tiles the viewer's name, email and the current time across every screen, so any photo or capture that does get out shows who took it." },
  { key: "disable_copy", title: "Block copying", desc: "Turns off text selection, copy, cut, drag and the right-click menu. Typing in forms still works." },
  { key: "disable_print", title: "Block printing", desc: "Ctrl+P is blocked and anything printed comes out blank." },
  { key: "block_devtools", title: "Block developer shortcuts", desc: "Intercepts F12, Ctrl+Shift+I/J/C, Ctrl+U (view source) and Ctrl+S (save page)." },
  { key: "block_downloads", title: "Block file downloads", desc: "Staff can preview images, videos and PDFs in the browser but can't download files. Enforced on the server." },
];

function Protection() {
  const { data, loading, setData } = useAsync(() => api("/admin/protection"), []);
  const [run, busy] = useAction();
  if (loading) return <Loading />;
  const save = async (row, patch) => {
    const settings = { ...row.settings, ...patch };
    const r = await run(() => api(`/admin/companies/${row.company.id}/protection`, { method: "PUT", body: settings }), "Protection updated. Open sessions pick it up immediately.");
    if (r) setData((rows) => rows.map((x) => (x.company.id === row.company.id ? { ...x, settings: r.settings } : x)));
  };
  return (
    <>
      <PageHead eyebrow="Organisation" title="Portal protection" sub="Lock down what staff can capture, copy or take away from each company's portal. Only you can change these settings." />
      <div className="alert info" style={{ marginBottom: 16 }}>
        No website can fully stop a screenshot. The operating system takes it, or someone photographs the screen with a phone. These controls make capturing hard and leave a trace: the watermark identifies the person and every blocked attempt is recorded in the <Link to="/admin/audit" style={{ color: "inherit", textDecoration: "underline" }}>audit log</Link>.
      </div>
      <div className="grid g-2">
        {data.map((row) => {
          const s = row.settings;
          const active = PROTECTION_OPTIONS.filter((o) => s[o.key]).length + (s.idle_timeout_minutes > 0 ? 1 : 0);
          return (
            <Card key={row.company.id}
              title={<span className="row"><WsMark company={row.company} />{row.company.name}</span>}
              sub={`${active ? `${active} protection${active > 1 ? "s" : ""} on` : "Unprotected"} · ${row.attempts_30d} blocked attempt${row.attempts_30d === 1 ? "" : "s"} in 30 days`}
              actions={<span className={`pill ${active ? "ok" : ""}`}>{active ? "Protected" : "Off"}</span>}>
              {PROTECTION_OPTIONS.map((o) => (
                <div key={o.key} className="switch-row">
                  <div><div className="t">{o.title}</div><div className="d">{o.desc}</div></div>
                  <button type="button" role="switch" className="switch" aria-checked={!!s[o.key]} aria-label={`${o.title} for ${row.company.name}`} disabled={busy} onClick={() => save(row, { [o.key]: !s[o.key] })} />
                </div>
              ))}
              <div className="switch-row">
                <div><div className="t">Auto sign-out when idle</div><div className="d">Signs people out after a period with no mouse or keyboard activity.</div></div>
                <select className="select" style={{ width: 120 }} value={s.idle_timeout_minutes} disabled={busy} onChange={(e) => save(row, { idle_timeout_minutes: Number(e.target.value) })} aria-label={`Idle sign-out for ${row.company.name}`}>
                  {[0, 5, 10, 15, 30, 60].map((m) => <option key={m} value={m}>{m ? `${m} min` : "Off"}</option>)}
                </select>
              </div>
              <div className="switch-row">
                <div><div className="t">Also apply to managers</div><div className="d">Off: only staff and freelancers are restricted. On: managers and company administrators too. You are never restricted.</div></div>
                <button type="button" role="switch" className="switch" aria-checked={!!s.apply_to_managers} aria-label={`Apply to managers in ${row.company.name}`} disabled={busy} onClick={() => save(row, { apply_to_managers: !s.apply_to_managers })} />
              </div>
            </Card>
          );
        })}
      </div>
    </>
  );
}

function AuditAll() {
  const [company, setCompany] = useState("");
  const [action, setAction] = useState("");
  const companies = useAsync(() => api("/admin/companies"), []);
  const { data, loading } = useAsync(() => api("/admin/audit", { params: { company_id: company, action, limit: 400 } }), [company, action]);
  return (
    <>
      <PageHead eyebrow="Organisation" title="Audit log" sub="Every sign-in, assignment, approval, download and settings change." />
      <div className="filters">
        <select className="select" value={company} onChange={(e) => setCompany(e.target.value)}><option value="">All companies</option>{(companies.data || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <input className="input" placeholder="Action prefix, e.g. auth or submission" value={action} onChange={(e) => setAction(e.target.value)} />
      </div>
      <Card flush>{loading ? <Loading /> : <AuditTable rows={data} />}</Card>
    </>
  );
}

function Emails() {
  const [status, setStatus] = useState("");
  const { data, loading, reload } = useAsync(() => api("/admin/emails", { params: { status } }), [status]);
  const [run] = useAction();
  return (
    <>
      <PageHead eyebrow="Organisation" title="Email delivery" sub="The transactional outbox. Failed messages retry automatically with back-off; you can retry manually." />
      <div className="filters"><select className="select" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option><option value="pending">Pending</option><option value="sent">Sent</option><option value="logged">Logged (no SMTP)</option><option value="failed">Failed</option></select></div>
      <Card flush>{loading ? <Loading /> : !data.length ? <Empty title="No emails" /> : (
        <div className="table-wrap"><table className="data"><thead><tr><th>Recipient</th><th>Subject</th><th>Status</th><th>Queued</th><th /></tr></thead>
          <tbody>{data.map((e) => (
            <tr key={e.id}><td>{e.to}</td><td className="small">{e.subject}{e.last_error && <div className="small" style={{ color: "var(--bad)" }}>{e.last_error}</div>}</td>
              <td><span className={`pill ${e.status === "failed" ? "bad" : e.status === "pending" ? "warn" : "ok"}`}>{e.status}</span>{e.attempts > 0 && <span className="small faint"> ×{e.attempts}</span>}</td>
              <td className="small muted">{fmtDateTime(e.created_at)}</td>
              <td>{e.status === "failed" && <button className="btn sm" onClick={async () => { await run(() => api(`/admin/emails/${e.id}/retry`, { method: "POST" }), "Queued for retry"); reload(); }}>Retry</button>}</td></tr>
          ))}</tbody></table></div>
      )}</Card>
    </>
  );
}

const THEME_MODES = [{ value: "off", label: "Off" }, { value: "on", label: "On" }, { value: "auto", label: "Auto" }];
function SeasonalTheme() {
  const { data, setData } = useAsync(() => api("/admin/theme"), []);
  const [run, busy] = useAction();
  const save = async (mode) => {
    const r = await run(() => api("/admin/theme", { method: "PUT", body: { mode } }), mode === "off" ? "Christmas theme turned off" : "Christmas theme updated").catch(() => null);
    if (r) { setData(r); refreshSeason(); }
  };
  return (
    <Card title="Christmas theme" sub="Snowfall, twinkling lights and festive greetings for everyone on both portals. Only you can switch it." style={{ marginBottom: 16 }}
      actions={data && <div style={{ opacity: busy ? 0.6 : 1 }}><Segmented options={THEME_MODES} value={data.mode} onChange={save} /></div>}>
      {!data ? <Loading rows={1} /> : (
        <div className="row" style={{ gap: 10 }}>
          <span className={`pill ${data.season ? "ok" : ""}`}>{data.season ? "Showing now" : "Not showing"}</span>
          <span className="small muted">
            {data.mode === "auto" ? "Shows automatically from 1 December to 6 January each year." : data.mode === "on" ? "On for everyone until you switch it off." : "Off for everyone. Choose On to switch it on now, or Auto to have it appear every December."}
          </span>
        </div>
      )}
    </Card>
  );
}

const KEY_HELP = {
  gemini_api_key: { help: "Finds businesses with Google Maps and Google Search.", link: "https://aistudio.google.com/apikey", linkText: "Get a Gemini key", test: "gemini" },
  anthropic_api_key: { help: "Writes emails, call scripts and website previews.", link: "https://platform.claude.com/settings/keys", linkText: "Get a Claude key", test: "claude" },
  smtp_password: { help: "Your Resend API key (or SMTP password). Needed to deliver any email.", link: "https://resend.com/api-keys", linkText: "Get a Resend key", test: "email" },
  outreach_postal_address: { help: "US law requires a real mailing address in every sales email. A PO box or virtual office is fine.", placeholder: "e.g. 123 Peachtree St NE, Suite 400, Atlanta, GA 30303" },
  public_url: { help: "The address people use to open the portal. Links in emails (unsubscribe, website previews) point here.", placeholder: "https://portal.yourdomain.com" },
};

function Integrations() {
  const { data, setData, loading } = useAsync(() => api("/admin/integrations"), []);
  const [edit, setEdit] = useState(null);
  const [val, setVal] = useState("");
  const [show, setShow] = useState(false);
  const [testing, setTesting] = useState(null);
  const [result, setResult] = useState({});
  const [run, busy] = useAction();
  const save = async (name, value) => {
    const r = await run(() => api("/admin/integrations", { method: "PUT", body: { [name]: value } }), value ? "Saved" : "Removed");
    if (r) { setData(r); setEdit(null); setVal(""); setShow(false); setResult((x) => ({ ...x, [name]: null })); }
  };
  const test = async (name, what) => {
    setTesting(name);
    try { const r = await api("/admin/integrations/test", { method: "POST", body: { what }, timeout: 60000 }); setResult((x) => ({ ...x, [name]: r })); }
    catch (e) { setResult((x) => ({ ...x, [name]: { ok: false, message: e.message } })); }
    setTesting(null);
  };
  const fields = data ? Object.entries(data.fields) : [];
  return (
    <Card title="AI and email keys" style={{ marginBottom: 16 }}
      sub={data ? `Finding businesses: ${data.ai.find || "off"} · Writing: ${data.ai.write || "off"} · Email: ${data.fields.smtp_password.set && data.email.host ? `on (${data.email.from})` : "not set up"}` : "Paste keys here instead of editing files. They're stored encrypted and never shown again."}>
      {loading && !data ? <Loading rows={3} /> : (
        <div className="keys">
          {fields.map(([name, f]) => {
            const h = KEY_HELP[name] || {};
            const r = result[name];
            return (
              <div key={name} className="key-row">
                <div className="key-info">
                  <div className="row wrap" style={{ gap: 8 }}>
                    <b>{f.label}</b>
                    <span className={`pill ${f.set ? "ok" : ""}`}>{f.set ? (f.secret ? `Saved ${f.hint || ""}` : "Set") : "Not set"}</span>
                    {f.source === "env" && <span className="small faint">from backend/.env</span>}
                  </div>
                  {!f.secret && f.value && edit !== name && <div className="small" style={{ marginTop: 3 }}>{f.value}</div>}
                  <div className="small muted" style={{ marginTop: 3 }}>{h.help} {h.link && <a href={h.link} target="_blank" rel="noreferrer noopener">{h.linkText}</a>}</div>
                  {r && <div className={`small ${r.ok ? "ok-text" : "bad-text"}`} style={{ marginTop: 4 }}>{r.ok ? "✓ " : ""}{r.message}</div>}
                  {edit === name && (
                    <div className="key-edit swing-in">
                      <div className="input-icon" style={{ flex: 1 }}>
                        <input className="input" type={f.secret && !show ? "password" : "text"} autoComplete="off" spellCheck={false} autoFocus value={val}
                          onChange={(e) => setVal(e.target.value)} placeholder={f.secret ? "Paste the key" : h.placeholder} onKeyDown={(e) => e.key === "Enter" && val.trim() && save(name, val)} />
                      </div>
                      {f.secret && <button className="btn sm ghost" type="button" onClick={() => setShow((v) => !v)}><Icon name="eye" size={14} />{show ? "Hide" : "Show"}</button>}
                      <button className="btn sm" onClick={() => { setEdit(null); setVal(""); }}>Cancel</button>
                      <button className="btn sm primary" disabled={busy || !val.trim()} onClick={() => save(name, val)}>Save</button>
                    </div>
                  )}
                </div>
                {edit !== name && (
                  <div className="key-actions">
                    {h.test && f.set && <button className="btn sm" disabled={testing === name} onClick={() => test(name, h.test)}>{testing === name ? <span className="spinner sm" /> : null}{h.test === "email" ? "Send test" : "Test"}</button>}
                    <button className="btn sm" onClick={() => { setEdit(name); setVal(f.secret ? "" : f.value || ""); setShow(false); }}>{f.set ? "Change" : "Add"}</button>
                    {f.source === "portal" && <button className="btn sm ghost danger" onClick={() => window.confirm(`Remove the saved ${f.label.toLowerCase()}?`) && save(name, "")}>Remove</button>}
                  </div>
                )}
              </div>
            );
          })}
          <p className="tiny faint" style={{ margin: "4px 0 0" }}>Keys are encrypted in the database and never sent back to the browser. A key saved here overrides the same setting in backend/.env. Changes apply within a few seconds, no restart needed.</p>
        </div>
      )}
    </Card>
  );
}

function SalesAccess() {
  const { data, loading } = useAsync(() => api("/admin/companies"), []);
  return (
    <>
      <PageHead eyebrow="Organisation" title="Sales access" sub="You choose who can use Prospects, the AI helper, sending emails and the weekly report. Nobody has them unless you switch them on, not even company admins." />
      {loading && !data ? <Card><Loading /></Card> : (data || []).filter((c) => c.is_active !== false).map((c) => (
        <Card key={c.id} title={c.name} style={{ marginBottom: 16 }}>
          <AccessTable cid={c.id} />
        </Card>
      ))}
    </>
  );
}

function System() {
  const { data } = useAsync(() => api("/admin/overview"), []);
  return (
    <>
      <PageHead eyebrow="Organisation" title="System" sub="Infrastructure configured through environment variables — see the deployment guide." />
      <Integrations />
      <SeasonalTheme />
      <div className="grid g-2">
        <Card title="Storage">{data ? <><div className="stat" style={{ padding: 0 }}><span className="value">{fmtBytes(data.totals.storage_bytes)}</span><span className="hint">stored across both companies</span></div><p className="small muted">Files are stored privately (local disk or S3-compatible object storage, set via <span className="mono">STORAGE_BACKEND</span>). Downloads require authorisation and are audit-logged.</p></> : <Loading />}</Card>
        <Card title="Email"><p className="small muted" style={{ marginTop: 0 }}>The sending server (<span className="mono">SMTP_HOST</span>, <span className="mono">SMTP_USER</span>) and sender address (<span className="mono">EMAIL_FROM_ADDRESS</span>) are set in backend/.env; the key itself can be added above. The worker delivers queued emails with retries.</p></Card>
        <Card title="Backups"><p className="small muted" style={{ marginTop: 0 }}>The production compose file runs a nightly PostgreSQL dump with 14-day retention (<span className="mono">deploy/backup.sh</span>). Object storage should have versioning enabled.</p></Card>
        <Card title="Background worker"><p className="small muted" style={{ marginTop: 0 }}>Sends emails, deadline reminders ({`24h`} before) and marks overdue jobs every 30 seconds: <span className="mono">python -m app.worker</span>.</p></Card>
      </div>
      <p className="small faint" style={{ marginTop: 16 }}>Report generated {fmtDate(new Date().toISOString())}</p>
    </>
  );
}
