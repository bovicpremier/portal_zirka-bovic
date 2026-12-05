import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, download } from "../api";
import { useWorkspace } from "../session";
import {
  Avatar, AvatarStack, Card, Empty, Field, FileChip, Icon, Loading, Modal, PageHead, Progress, Tabs, fmtDate, relTime, titleCase, useAction, useAsync,
  LoadError,
} from "../ui";
import { JobTable } from "./Dashboard";

const P_STATUS = { planning: "", active: "info", on_hold: "warn", completed: "ok", cancelled: "" };
const ProjectStatus = ({ s }) => <span className={`pill ${P_STATUS[s]}`}>{titleCase(s)}</span>;
const money = (v, c) => (v == null ? "—" : new Intl.NumberFormat(undefined, { style: "currency", currency: c || "USD", maximumFractionDigits: 0 }).format(v));

export function Projects() {
  const { cid, can } = useWorkspace();
  const nav = useNavigate();
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/projects`, { params: { status, q } }), [cid, status, q]);
  return (
    <>
      <PageHead title="Projects" sub="Client work, teams, milestones and progress.">
        {can("projects.manage") && <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />New project</button>}
      </PageHead>
      <div className="filters">
        <input className="input" placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{Object.keys(P_STATUS).map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select>
      </div>
      {loading ? <Loading /> : !data.length ? <Card><Empty title="No projects yet" /></Card> : (
        <div className="grid g-3">
          {data.map((p) => (
            <div key={p.id} className="card" style={{ cursor: "pointer" }} onClick={() => nav(`/c/${cid}/projects/${p.id}`)}>
              <div className="card-body stack" style={{ gap: 10 }}>
                <div className="spread"><ProjectStatus s={p.status} />{p.end_date && <span className="small faint">Due {fmtDate(p.end_date)}</span>}</div>
                <div><h3 style={{ fontSize: 16 }}>{p.name}</h3><div className="small muted">{p.client?.name || "Internal"}{p.manager ? ` · led by ${p.manager.full_name}` : ""}</div></div>
                <div>
                  <div className="spread small" style={{ marginBottom: 6 }}><span className="muted">{p.progress.done}/{p.progress.total} jobs done</span><b>{p.progress.percent}%</b></div>
                  <Progress total={p.progress.total} done={p.progress.done} review={p.progress.under_review} late={p.progress.overdue} />
                </div>
                <div className="spread"><AvatarStack users={p.members} />{p.budget != null && <span className="small muted">{money(p.budget, p.currency)}</span>}</div>
              </div>
            </div>
          ))}
        </div>
      )}
      {creating && <ProjectForm onClose={() => setCreating(false)} onSaved={(p) => { setCreating(false); reload(); nav(`/c/${cid}/projects/${p.id}`); }} />}
    </>
  );
}

function ProjectForm({ project, onClose, onSaved }) {
  const { cid, can } = useWorkspace();
  const [run, busy] = useAction();
  const lookups = useAsync(() => Promise.all([api(`/companies/${cid}/members`), api(`/companies/${cid}/clients`), api(`/companies/${cid}/departments`)]), [cid]);
  const [f, setF] = useState({
    name: project?.name || "", description: project?.description || "", client_id: project?.client?.id || "", department_id: project?.department_id || "",
    status: project?.status || "planning", budget: project?.budget ?? "", currency: project?.currency || "USD",
    start_date: project?.start_date || "", end_date: project?.end_date || "", manager_id: project?.manager?.id || "",
    member_ids: project?.members?.map((m) => m.id) || [],
  });
  const showBudget = can("projects.budget") || (project && "budget" in project);
  if (lookups.loading) return <Modal title="Project" onClose={onClose}><Loading /></Modal>;
  const [members, clients, depts] = lookups.data;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const body = { ...f, client_id: f.client_id ? +f.client_id : null, department_id: f.department_id ? +f.department_id : null, manager_id: f.manager_id ? +f.manager_id : null,
      start_date: f.start_date || null, end_date: f.end_date || null };
    if (showBudget) body.budget = f.budget === "" ? null : +f.budget; else { delete body.budget; delete body.currency; }
    const p = await run(() => api(project ? `/companies/${cid}/projects/${project.id}` : `/companies/${cid}/projects`, { method: project ? "PATCH" : "POST", body }), project ? "Project updated" : "Project created");
    onSaved(p);
  };
  return (
    <Modal wide title={project ? "Edit project" : "New project"} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.length < 2} onClick={save}>Save</button></>}>
      <div className="form-grid">
        <Field label="Project name" className="full"><input className="input" value={f.name} onChange={set("name")} autoFocus /></Field>
        <Field label="Description" className="full"><textarea className="textarea" value={f.description} onChange={set("description")} /></Field>
        <Field label="Client"><select className="select" value={f.client_id} onChange={set("client_id")}><option value="">Internal</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Department"><select className="select" value={f.department_id} onChange={set("department_id")}><option value="">—</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        <Field label="Status"><select className="select" value={f.status} onChange={set("status")}>{Object.keys(P_STATUS).map((s) => <option key={s} value={s}>{titleCase(s)}</option>)}</select></Field>
        <Field label="Project manager"><select className="select" value={f.manager_id} onChange={set("manager_id")}><option value="">Me</option>{members.filter((m) => ["manager", "company_admin"].includes(m.role)).map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select></Field>
        <Field label="Start"><input type="date" className="input" value={f.start_date} onChange={set("start_date")} /></Field>
        <Field label="End"><input type="date" className="input" value={f.end_date} onChange={set("end_date")} /></Field>
        {showBudget && <Field label="Budget" help="Visible to administrators and the project manager only"><div className="row"><input type="number" min="0" className="input" value={f.budget} onChange={set("budget")} /><input className="input" style={{ width: 80 }} value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} /></div></Field>}
        <div className="field full"><span>Team members</span>
          <div className="row wrap" style={{ gap: 6 }}>{members.map((m) => { const on = f.member_ids.includes(m.user.id); return (
            <button key={m.user.id} type="button" className={`btn sm ${on ? "primary" : ""}`} onClick={() => setF({ ...f, member_ids: on ? f.member_ids.filter((x) => x !== m.user.id) : [...f.member_ids, m.user.id] })}>{on && <Icon name="check" />}{m.user.full_name}</button>); })}</div>
        </div>
      </div>
    </Modal>
  );
}

export function ProjectDetail() {
  const { projectId } = useParams();
  const { cid } = useWorkspace();
  const { data: p, loading, error, reload } = useAsync(() => api(`/companies/${cid}/projects/${projectId}`), [cid, projectId]);
  const disc = useAsync(() => api(`/companies/${cid}/projects/${projectId}/discussion`), [cid, projectId]);
  const [tab, setTab] = useState("jobs");
  const [edit, setEdit] = useState(false);
  const [ms, setMs] = useState({ title: "", due_date: "" });
  const [msg, setMsg] = useState("");
  const [run, busy] = useAction();
  if (loading) return <Loading />;
  if (error) return <LoadError error={error} />;
  const addMilestone = async (e) => { e.preventDefault(); await run(() => api(`/companies/${cid}/projects/${p.id}/milestones`, { method: "POST", body: { title: ms.title, due_date: ms.due_date || null } })); setMs({ title: "", due_date: "" }); reload(); };
  const uploadFiles = async (e) => { const form = new FormData(); [...e.target.files].forEach((f) => form.append("files", f)); await run(() => api(`/companies/${cid}/projects/${p.id}/files`, { method: "POST", form }), "Uploaded"); reload(); };

  return (
    <>
      <div className="small" style={{ marginBottom: 8 }}><Link to={`/c/${cid}/projects`} className="muted">← Projects</Link></div>
      <PageHead eyebrow={p.client?.name || "Internal project"} title={p.name} sub={p.description}>
        <ProjectStatus s={p.status} />
        {p.can_manage && <button className="btn" onClick={() => setEdit(true)}><Icon name="edit" />Edit</button>}
        {p.can_manage && <Link className="btn primary" to={`/c/${cid}/jobs?new=1`}><Icon name="plus" />Add job</Link>}
      </PageHead>
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="stat-strip">
          <div className="stat"><span className="label">Progress</span><span className="value">{p.progress.percent}%</span><Progress total={p.progress.total} done={p.progress.done} review={p.progress.under_review} late={p.progress.overdue} /></div>
          <div className="stat"><span className="label">Jobs</span><span className="value">{p.progress.total}</span><span className="hint">{p.progress.done} done · {p.progress.under_review} in review</span></div>
          <div className="stat"><span className="label">Overdue</span><span className={`value ${p.progress.overdue ? "bad" : ""}`}>{p.progress.overdue}</span></div>
          <div className="stat"><span className="label">Timeline</span><span className="value" style={{ fontSize: 16 }}>{fmtDate(p.start_date)} → {fmtDate(p.end_date)}</span></div>
          {"budget" in p && <div className="stat"><span className="label">Budget</span><span className="value">{money(p.budget, p.currency)}</span><span className="hint">Restricted</span></div>}
        </div>
      </div>
      <div className="grid g-main">
        <div>
          <Tabs value={tab} onChange={setTab} tabs={[{ value: "jobs", label: "Tasks", count: p.jobs.length }, { value: "discussion", label: "Discussion" }, { value: "files", label: "Files", count: p.files.length }, { value: "activity", label: "Activity" }]} />
          {tab === "jobs" && <Card flush><JobTable jobs={p.jobs} showAssignees empty="No jobs in this project yet" /></Card>}
          {tab === "files" && (
            <Card title="Project files" actions={<label className="btn sm"><Icon name="upload" />Upload<input type="file" multiple hidden onChange={uploadFiles} /></label>}>
              {p.files.length === 0 ? <span className="faint small">No files yet.</span> : <div className="stack" style={{ gap: 6 }}>{p.files.map((f) => <FileChip key={f.id} file={f} onOpen={() => run(() => download(`/companies/${cid}/files/${f.id}/download`, f.filename))} />)}</div>}
            </Card>
          )}
          {tab === "discussion" && (
            <Card>
              {(disc.data || []).length === 0 && <div className="faint small">Start the conversation for this project.</div>}
              {(disc.data || []).map((c) => <div key={c.id} className="comment"><Avatar user={c.author} /><div className="grow"><div className="small"><b>{c.author?.full_name}</b> <span className="faint">{relTime(c.created_at)}</span></div><div className="body">{c.body}</div></div></div>)}
              <form className="row" style={{ marginTop: 12, alignItems: "flex-end" }} onSubmit={async (e) => { e.preventDefault(); if (!msg.trim()) return; await run(() => api(`/companies/${cid}/projects/${p.id}/discussion`, { method: "POST", body: { body: msg } })); setMsg(""); disc.reload(); }}>
                <textarea className="textarea grow" style={{ minHeight: 44 }} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="Post to the project team…" />
                <button className="btn primary" disabled={busy}><Icon name="send" />Post</button>
              </form>
            </Card>
          )}
          {tab === "activity" && (
            <Card><ul className="timeline">{p.activity.map((a) => <li key={a.id}><div className="small"><b>{a.actor?.full_name || "System"}</b> <span className="muted">{a.action.replace(".", " · ").replace(/_/g, " ")}</span></div>{a.summary && <div className="small faint">{a.summary}</div>}<div className="small faint">{relTime(a.created_at)}</div></li>)}</ul></Card>
          )}
        </div>
        <div className="stack" style={{ gap: 16 }}>
          <Card title="Milestones" flush>
            <ul className="list">
              {p.milestones.length === 0 && <li className="faint small">No milestones.</li>}
              {p.milestones.map((m) => (
                <li key={m.id} className="row">
                  <input type="checkbox" checked={!!m.completed_at} disabled={!p.can_manage} onChange={async () => { await run(() => api(`/companies/${cid}/projects/${p.id}/milestones/${m.id}/toggle`, { method: "POST" })); reload(); }} aria-label={m.title} style={{ width: 16, height: 16, accentColor: "var(--brand)" }} />
                  <div className="grow" style={{ textDecoration: m.completed_at ? "line-through" : "none", color: m.completed_at ? "var(--text-3)" : undefined }}>{m.title}</div>
                  <span className="small faint">{fmtDate(m.due_date)}</span>
                </li>
              ))}
            </ul>
            {p.can_manage && (
              <form className="row" style={{ padding: 12, borderTop: "1px solid var(--line)" }} onSubmit={addMilestone}>
                <input className="input grow" placeholder="New milestone" value={ms.title} onChange={(e) => setMs({ ...ms, title: e.target.value })} required />
                <input className="input" type="date" style={{ width: 150 }} value={ms.due_date} onChange={(e) => setMs({ ...ms, due_date: e.target.value })} />
                <button className="btn" disabled={busy}><Icon name="plus" /></button>
              </form>
            )}
          </Card>
          <Card title="Team" flush>
            <ul className="list">
              {p.manager && <li className="row"><Avatar user={p.manager} /><div className="grow"><b>{p.manager.full_name}</b><div className="small faint">Project manager</div></div></li>}
              {p.members.map((m) => <li key={m.id} className="row"><Avatar user={m} /><div className="grow">{m.full_name}<div className="small faint">{m.job_title || m.email}</div></div></li>)}
            </ul>
          </Card>
        </div>
      </div>
      {edit && <ProjectForm project={p} onClose={() => setEdit(false)} onSaved={() => { setEdit(false); reload(); }} />}
    </>
  );
}
