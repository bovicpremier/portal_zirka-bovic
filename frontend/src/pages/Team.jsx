import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useWorkspace } from "../session";
import { Avatar, Card, CountUp, Empty, Field, Icon, LayoutToggle, Loading, Modal, MoreMenu, PageHead, Tabs, fmtDate, relTime, useAction, useAsync, usePref } from "../ui";

export default function Team() {
  const { cid, can } = useWorkspace();
  const [tab, setTab] = useState("members");
  const tabs = [{ value: "members", label: "Members" }];
  if (can("users.manage")) tabs.push({ value: "invites", label: "Invitations" });
  tabs.push({ value: "departments", label: "Departments" });
  if (can("clients.view")) tabs.push({ value: "clients", label: "Clients" });
  return (
    <>
      <PageHead eyebrow="People" title="Team" sub="Staff, freelancers and contractors in this workspace." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <div className="swing-in" key={tab}>
        {tab === "members" && <Members cid={cid} can={can} />}
        {tab === "invites" && <Invites cid={cid} />}
        {tab === "departments" && <Departments cid={cid} can={can} />}
        {tab === "clients" && <Clients cid={cid} can={can} />}
      </div>
    </>
  );
}

function Members({ cid, can }) {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [role, setRole] = useState("");
  const [inactive, setInactive] = useState(false);
  const roles = useAsync(() => api(`/companies/${cid}/staff-roles`), [cid]);
  const depts = useAsync(() => api(`/companies/${cid}/departments`), [cid]);
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/members`, { params: { q, role, include_inactive: inactive } }), [cid, q, role, inactive]);
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState(null);
  const [layout, setLayout] = usePref("team.layout", "cards");
  const [run] = useAction();
  const manage = can("users.manage");
  const update = async (m, body, msg) => { await run(() => api(`/companies/${cid}/members/${m.membership_id}`, { method: "PATCH", body }), msg); reload(); };
  const all = data || [];
  const active = all.filter((m) => m.is_active);
  const twoFa = active.filter((m) => m.user.totp_enabled).length;
  const deptCount = new Set(active.map((m) => m.department?.id).filter(Boolean)).size;
  const recent = active.filter((m) => m.user.last_login_at && Date.now() - new Date(m.user.last_login_at.endsWith?.("Z") ? m.user.last_login_at : m.user.last_login_at + "Z") < 7 * 864e5).length;
  const tiles = [
    { label: "People", value: active.length, hint: `${all.length - active.length} deactivated`, icon: "users", tone: "brand" },
    { label: "Active this week", value: recent, hint: "Signed in in the last 7 days", icon: "clock", tone: "ok" },
    { label: "Departments", value: deptCount, hint: "With at least one person", icon: "layers", tone: "brand" },
    !manage ? { label: "Roles", value: new Set(active.map((m) => m.role)).size, hint: "Different jobs in the team", icon: "briefcase", tone: "brand" } :
    { label: "Two-step sign-in", value: active.length ? Math.round((twoFa / active.length) * 100) : 0, suffix: "%", hint: `${twoFa} of ${active.length} protected`, icon: "shield", tone: twoFa === active.length ? "ok" : "warn" },
  ];
  return (
    <>
      <div className="stat-tiles" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" }}>
        {tiles.map((t, i) => (
          <div key={t.label} data-tilt="7" className={`stat-tile flip-in t-${t.tone}`} style={{ "--i": i }}>
            <span className="st-top z1"><span className="st-label">{t.label}</span><span className="st-ico"><Icon name={t.icon} size={16} /></span></span>
            <span className="st-value z2">{data ? <><CountUp value={t.value} />{t.suffix}</> : "–"}</span>
            <span className="st-hint z1">{t.hint}</span>
          </div>
        ))}
      </div>
      <div className="toolbar">
        <div className="input-icon"><Icon name="search" size={15} /><input className="input" placeholder="Search people…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select className="select" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role"><option value="">All roles</option>{(roles.data || []).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select>
        {manage && <label className="check small"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />Show deactivated</label>}
        <div className="grow" />
        <LayoutToggle value={layout} onChange={setLayout} />
        {manage && <button className="btn primary" onClick={() => setInviting(true)}><Icon name="plus" />Invite people</button>}
      </div>
      {layout === "cards" && (
        loading && !data ? <Card><Loading /></Card> : !all.length ? <Card><Empty title="No members found" /></Card> : (
          <div className="member-grid">
            {all.map((m, i) => (
              <div key={m.membership_id} data-tilt="8" className={`mcard flip-in ${m.is_active ? "" : "inactive"}`} style={{ "--i": Math.min(i, 12) }}>
                <div className="mc-band" />
                <div className="mc-avatar z2"><Avatar user={m.user} /></div>
                <div className="mc-name z1" title={m.user.email}>{m.user.full_name}</div>
                <div className="mc-role z1">{m.role_label}</div>
                <div className="mc-tags z1">
                  {m.department && <span className="chip-tag brand">{m.department.name}</span>}
                  {manage && (m.user.totp_enabled ? <span className="chip-tag ok"><Icon name="shield" size={11} />2FA</span> : <span className="chip-tag">No 2FA</span>)}
                  {!m.is_active && <span className="chip-tag">Deactivated</span>}
                </div>
                {manage && <div className="mc-meta z1"><Icon name="clock" size={12} />{m.user.last_login_at ? `Signed in ${relTime(m.user.last_login_at)}` : "Never signed in"}</div>}
                <div className="mc-actions z1">
                  {can("users.view") && <button className="btn sm" onClick={() => nav(`/c/${cid}/messages?with=${m.user.id}`)}><Icon name="chat" size={14} />Message</button>}
                  {can("performance.view_all") && <button className="btn sm" onClick={() => nav(`/c/${cid}/performance/${m.user.id}`)}><Icon name="chart" size={14} />Performance</button>}
                  {manage && (
                    <MoreMenu label={`More for ${m.user.full_name}`}>
                      <button role="menuitem" onClick={() => setEditing(m)}><Icon name="edit" size={15} />Change role or department</button>
                      <button role="menuitem" className={m.is_active ? "danger" : ""} onClick={() => update(m, { is_active: !m.is_active }, m.is_active ? "Member deactivated" : "Member reactivated")}><Icon name={m.is_active ? "ban" : "refresh"} size={15} />{m.is_active ? "Deactivate" : "Reactivate"}</button>
                    </MoreMenu>
                  )}
                </div>
              </div>
            ))}
          </div>
        )
      )}
      {layout === "table" && (
      <Card flush>
        {loading ? <Loading /> : !data.length ? <Empty title="No members found" /> : (
          <div className="table-wrap"><table className="data">
            <thead><tr><th>Name</th><th>Role</th><th>Department</th>{manage && <th className="hide-sm">Security</th>}{manage && <th className="hide-sm">Last sign-in</th>}<th /></tr></thead>
            <tbody>{data.map((m) => (
              <tr key={m.membership_id} style={{ opacity: m.is_active ? 1 : 0.55 }}>
                <td><div className="row"><Avatar user={m.user} /><div><div className="cell-title">{m.user.full_name}</div><div className="cell-sub">{m.user.email}</div></div></div></td>
                <td>{manage ? <select className="select" style={{ height: 30, width: 190 }} value={m.role} onChange={(e) => update(m, { role: e.target.value }, "Role updated")}>{(roles.data || []).map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select> : m.role_label}</td>
                <td>{manage ? <select className="select" style={{ height: 30, width: 170 }} value={m.department?.id || ""} onChange={(e) => update(m, { department_id: e.target.value ? +e.target.value : null }, "Department updated")}><option value="">—</option>{(depts.data || []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select> : m.department?.name || "—"}</td>
                {manage && <td className="hide-sm">{m.user.totp_enabled ? <span className="pill ok">2FA on</span> : <span className="pill">2FA off</span>}</td>}
                {manage && <td className="hide-sm muted small">{m.user.last_login_at ? relTime(m.user.last_login_at) : "Never"}</td>}
                <td className="nowrap" style={{ textAlign: "right" }}>
                  {can("performance.view_all") && <button className="btn sm ghost" onClick={() => nav(`/c/${cid}/performance/${m.user.id}`)}>Performance</button>}
                  {can("users.view") && <button className="btn sm ghost" onClick={() => nav(`/c/${cid}/messages?with=${m.user.id}`)}>Message</button>}
                  {manage && <button className="btn sm ghost danger" onClick={() => update(m, { is_active: !m.is_active }, m.is_active ? "Member deactivated" : "Member reactivated")}>{m.is_active ? "Deactivate" : "Reactivate"}</button>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      )}
      {editing && <MemberModal member={editing} roles={roles.data || []} depts={depts.data || []} onClose={() => setEditing(null)}
        onSave={async (body) => { await update(editing, body, "Member updated"); setEditing(null); }} />}
      {inviting && <InviteModal cid={cid} roles={roles.data || []} depts={depts.data || []} onClose={() => setInviting(false)} />}
    </>
  );
}

function MemberModal({ member, roles, depts, onClose, onSave }) {
  const [role, setRole] = useState(member.role);
  const [dept, setDept] = useState(member.department?.id || "");
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={member.user.full_name} icon="edit" sub={member.user.email} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); try { await onSave({ role, department_id: dept ? +dept : null }); } finally { setBusy(false); } }}><Icon name="check" />Save</button></>}>
      <div className="form-grid">
        <Field label="Role"><select className="select" value={role} onChange={(e) => setRole(e.target.value)}>{roles.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></Field>
        <Field label="Department"><select className="select" value={dept} onChange={(e) => setDept(e.target.value)}><option value="">None</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
      </div>
    </Modal>
  );
}

function InviteModal({ cid, roles, depts, onClose }) {
  const { role } = useWorkspace();
  const [f, setF] = useState({ email: "", full_name: "", role: "video_editor", department_id: "" });
  const [sent, setSent] = useState(null);
  const [run, busy] = useAction();
  const send = async () => {
    const r = await run(() => api(`/companies/${cid}/invitations`, { method: "POST", body: { ...f, department_id: f.department_id ? +f.department_id : null } }), "Invitation sent");
    setSent(r);
  };
  return (
    <Modal title="Invite to workspace" onClose={onClose} footer={sent ? <button className="btn primary" onClick={onClose}>Done</button> : <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.email} onClick={send}>Send invitation</button></>}>
      {sent ? (
        <div className="stack">
          <div className="alert ok">An invitation email has been queued for <b>{sent.email}</b>. It expires on {fmtDate(sent.expires_at)}.</div>
          {sent.dev_link && <><div className="small muted">Development mode — invitation link (not shown in production):</div><div className="code-block">{sent.dev_link}</div></>}
        </div>
      ) : (
        <div className="form-grid">
          <Field label="Email" className="full"><input className="input" type="email" autoFocus value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
          <Field label="Full name"><input className="input" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
          <Field label="Role"><select className="select" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>{roles.filter((r) => r.value !== "company_admin" || role === "company_admin" || role === "super_admin").map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</select></Field>
          <Field label="Department" className="full"><select className="select" value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })}><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        </div>
      )}
    </Modal>
  );
}

function Invites({ cid }) {
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/invitations`), [cid]);
  const [run] = useAction();
  return (
    <Card flush>
      {loading ? <Loading /> : !data.length ? <Empty title="No pending invitations" /> : (
        <table className="data"><thead><tr><th>Email</th><th>Role</th><th>Sent</th><th>Expires</th><th /></tr></thead>
          <tbody>{data.map((i) => (
            <tr key={i.id}><td><div className="cell-title">{i.email}</div><div className="cell-sub">{i.full_name}</div></td><td>{i.role_label}</td><td className="muted">{relTime(i.created_at)}</td>
              <td>{i.expired ? <span className="pill bad">Expired</span> : fmtDate(i.expires_at)}</td>
              <td style={{ textAlign: "right" }}><button className="btn sm ghost danger" onClick={async () => { await run(() => api(`/companies/${cid}/invitations/${i.id}`, { method: "DELETE" }), "Invitation revoked"); reload(); }}>Revoke</button></td></tr>
          ))}</tbody></table>
      )}
    </Card>
  );
}

function Departments({ cid, can }) {
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/departments`), [cid]);
  const [f, setF] = useState({ name: "", description: "" });
  const [deleting, setDeleting] = useState(null);
  const [run, busy] = useAction();
  return (
    <div className="grid g-main" style={{ alignItems: "start" }}>
      <div>
      {loading ? <Card><Loading /></Card> : !data.length ? <Card><Empty title="No departments yet">Add one to group people and see performance by team.</Empty></Card> : (
        <div className="dept-grid">
          {data.map((d, i) => (
            <div key={d.id} data-tilt="8" className="dcard flip-in" style={{ "--i": i }}>
              <div className="d-top z1">
                <span className="d-ico z2"><Icon name="layers" size={18} /></span>
                {can("departments.manage") && (
                  <MoreMenu label={`More for ${d.name}`}>
                    <button role="menuitem" className="danger" onClick={() => setDeleting(d)}><Icon name="trash" size={15} />Delete department</button>
                  </MoreMenu>
                )}
              </div>
              <b className="z1">{d.name}</b>
              <p className="z1">{d.description || "No description"}</p>
              <div className="d-count z2"><CountUp value={d.member_count} /><small>{d.member_count === 1 ? "person" : "people"}</small></div>
            </div>
          ))}
        </div>
      )}
      {deleting && (
        <Modal title={`Delete ${deleting.name}?`} icon="trash" className="modal-danger" onClose={() => setDeleting(null)}
          footer={<><button className="btn" autoFocus onClick={() => setDeleting(null)}>Keep it</button><button className="btn danger solid" onClick={async () => { await run(() => api(`/companies/${cid}/departments/${deleting.id}`, { method: "DELETE" }), "Department deleted"); setDeleting(null); reload(); }}><Icon name="trash" />Delete</button></>}>
          <p style={{ margin: 0 }}>Members and jobs stay, but they won't belong to this department any more.</p>
        </Modal>
      )}
      </div>
      {can("departments.manage") && (
        <Card title="Add department" sub="Group people by team">
          <form className="stack" onSubmit={async (e) => { e.preventDefault(); await run(() => api(`/companies/${cid}/departments`, { method: "POST", body: f }), "Department added"); setF({ name: "", description: "" }); reload(); }}>
            <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} /></Field>
            <Field label="Description"><input className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
            <button className="btn primary" disabled={busy}><Icon name="plus" />Add department</button>
          </form>
        </Card>
      )}
    </div>
  );
}

function Clients({ cid, can }) {
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/clients`), [cid]);
  const [edit, setEdit] = useState(null);
  return (
    <>
      {can("clients.manage") && <div className="filters"><div className="grow" /><button className="btn primary" onClick={() => setEdit({})}><Icon name="plus" />Add client</button></div>}
      <Card flush>
        {loading ? <Loading /> : !data.length ? <Empty title="No clients yet" /> : (
          <table className="data"><thead><tr><th>Client</th><th>Contact</th><th className="hide-sm">Website</th>{can("clients.manage") && <th />}</tr></thead>
            <tbody>{data.map((c) => (
              <tr key={c.id}><td className="cell-title">{c.name}</td><td><div>{c.contact_name || "—"}</div><div className="cell-sub">{[c.email, c.phone].filter(Boolean).join(" · ")}</div></td><td className="hide-sm muted">{c.website}</td>
                {can("clients.manage") && <td style={{ textAlign: "right" }}><button className="btn sm ghost" onClick={() => setEdit(c)}>Edit</button></td>}</tr>
            ))}</tbody></table>
        )}
      </Card>
      {edit && <ClientModal cid={cid} client={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
    </>
  );
}

function ClientModal({ cid, client, onClose, onSaved }) {
  const [f, setF] = useState({ name: client.name || "", contact_name: client.contact_name || "", email: client.email || "", phone: client.phone || "", website: client.website || "", notes: client.notes || "" });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => { await run(() => api(client.id ? `/companies/${cid}/clients/${client.id}` : `/companies/${cid}/clients`, { method: client.id ? "PATCH" : "POST", body: { ...f, email: f.email || null } }), "Client saved"); onSaved(); };
  return (
    <Modal title={client.id ? "Edit client" : "New client"} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.name} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <Field label="Company / client name" className="full"><input className="input" value={f.name} onChange={set("name")} autoFocus /></Field>
        <Field label="Contact person"><input className="input" value={f.contact_name} onChange={set("contact_name")} /></Field>
        <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} /></Field>
        <Field label="Phone"><input className="input" value={f.phone} onChange={set("phone")} /></Field>
        <Field label="Website"><input className="input" value={f.website} onChange={set("website")} /></Field>
        <Field label="Notes" className="full"><textarea className="textarea" value={f.notes} onChange={set("notes")} /></Field>
      </div>
    </Modal>
  );
}
