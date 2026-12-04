import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useSession } from "../session";
import { Avatar, Card, Empty, Field, Icon, Loading, Modal, PageHead, fmtBytes, fmtDate, fmtDateTime, relTime, useAction, useAsync } from "../ui";
import { AuditTable } from "./Reports";
import { WsMark } from "./Shell";

export default function Admin() {
  const { user } = useSession();
  const loc = useLocation();
  if (!user.is_super_admin) return <Empty title="Super administrator access required" />;
  const section = loc.pathname.split("/")[2] || "";
  return { "": <Overview />, companies: <Companies />, users: <Users />, audit: <AuditAll />, emails: <Emails />, system: <System /> }[section] || <Overview />;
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
  const { data, loading, reload } = useAsync(() => api("/admin/users", { params: { q } }), [q]);
  const [run] = useAction();
  return (
    <>
      <PageHead eyebrow="Organisation" title="Users & access" sub="Everyone across both companies, with their workspace memberships." />
      <div className="filters"><input className="input" placeholder="Search by name or email" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Card flush>{loading ? <Loading /> : (
        <div className="table-wrap"><table className="data"><thead><tr><th>User</th><th>Workspaces</th><th>2FA</th><th>Last sign-in</th><th /></tr></thead>
          <tbody>{data.map((u) => (
            <tr key={u.id} style={{ opacity: u.is_active ? 1 : .55 }}>
              <td><div className="row"><Avatar user={u} /><div><div className="cell-title">{u.full_name} {u.is_super_admin && <span className="pill violet nodot">Super admin</span>}</div><div className="cell-sub">{u.email}</div></div></div></td>
              <td className="small">{u.memberships.map((m) => <div key={m.company_id}>{m.company} · <span className="muted">{m.role.replace(/_/g, " ")}</span>{!m.is_active && " (inactive)"}</div>)}{!u.memberships.length && <span className="faint">—</span>}</td>
              <td>{u.totp_enabled ? <span className="pill ok">On</span> : <span className="pill">Off</span>}</td>
              <td className="small muted">{u.last_login_at ? relTime(u.last_login_at) : "Never"}</td>
              <td style={{ textAlign: "right" }}>{!u.is_super_admin && <button className="btn sm ghost danger" onClick={async () => { await run(() => api(`/admin/users/${u.id}/active`, { method: "POST", params: { active: !u.is_active } }), u.is_active ? "User deactivated and signed out" : "User reactivated"); reload(); }}>{u.is_active ? "Deactivate" : "Reactivate"}</button>}</td>
            </tr>
          ))}</tbody></table></div>
      )}</Card>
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

function System() {
  const { data } = useAsync(() => api("/admin/overview"), []);
  return (
    <>
      <PageHead eyebrow="Organisation" title="System" sub="Infrastructure configured through environment variables — see the deployment guide." />
      <div className="grid g-2">
        <Card title="Storage">{data ? <><div className="stat" style={{ padding: 0 }}><span className="value">{fmtBytes(data.totals.storage_bytes)}</span><span className="hint">stored across both companies</span></div><p className="small muted">Files are stored privately (local disk or S3-compatible object storage, set via <span className="mono">STORAGE_BACKEND</span>). Downloads require authorisation and are audit-logged.</p></> : <Loading />}</Card>
        <Card title="Email"><p className="small muted" style={{ marginTop: 0 }}>Configure <span className="mono">SMTP_HOST</span>, <span className="mono">SMTP_USER</span>, <span className="mono">SMTP_PASSWORD</span> and <span className="mono">EMAIL_FROM_ADDRESS</span> for any SMTP or transactional provider (SES, Postmark, SendGrid, Mailgun). The worker delivers queued emails with retries.</p></Card>
        <Card title="Backups"><p className="small muted" style={{ marginTop: 0 }}>The production compose file runs a nightly PostgreSQL dump with 14-day retention (<span className="mono">deploy/backup.sh</span>). Object storage should have versioning enabled.</p></Card>
        <Card title="Background worker"><p className="small muted" style={{ marginTop: 0 }}>Sends emails, deadline reminders ({`24h`} before) and marks overdue jobs every 30 seconds: <span className="mono">python -m app.worker</span>.</p></Card>
      </div>
      <p className="small faint" style={{ marginTop: 16 }}>Report generated {fmtDate(new Date().toISOString())}</p>
    </>
  );
}
