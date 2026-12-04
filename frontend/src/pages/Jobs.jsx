import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useWorkspace } from "../session";
import { Card, Field, Icon, JOB_STATUS, JOB_TYPES, Loading, Modal, PageHead, Tabs, useAction, useAsync } from "../ui";
import { JobTable } from "./Dashboard";

const VIEWS = {
  active: ["new", "assigned", "acknowledged", "in_progress", "revision_required", "overdue"],
  review: ["under_review"],
  done: ["approved", "completed"],
  all: [],
};

export default function Jobs() {
  const { cid, can } = useWorkspace();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const [view, setView] = useState("active");
  const [f, setF] = useState({ q: sp.get("q") || "", priority: "", job_type: "", assignee_id: "", project_id: "", sort: "deadline" });
  const [creating, setCreating] = useState(sp.get("new") === "1");
  useEffect(() => { setF((x) => ({ ...x, q: sp.get("q") || "" })); }, [sp]);
  const lookups = useAsync(() => (can("users.view") ? Promise.all([api(`/companies/${cid}/members`), api(`/companies/${cid}/projects`)]) : Promise.resolve([[], []])), [cid]);
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/jobs`, { params: { ...f, status: VIEWS[view], limit: 200 } }), [cid, view, JSON.stringify(f)]);
  const [members, projects] = lookups.data || [[], []];
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  return (
    <>
      <PageHead title={can("jobs.view_all") ? "Jobs" : "My jobs"} sub={can("jobs.view_all") ? "Every assignment in this workspace." : "Assignments you're working on."}>
        {can("jobs.create") && <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />New job</button>}
      </PageHead>
      <Tabs value={view} onChange={setView} tabs={[{ value: "active", label: "Active" }, { value: "review", label: "Under review" }, { value: "done", label: "Done" }, { value: "all", label: "All" }]} />
      <div className="filters">
        <input className="input" placeholder="Search title, reference…" value={f.q} onChange={(e) => { setF({ ...f, q: e.target.value }); setSp(e.target.value ? { q: e.target.value } : {}); }} style={{ minWidth: 220 }} />
        <select className="select" value={f.priority} onChange={set("priority")} aria-label="Priority"><option value="">Any priority</option>{["urgent", "high", "medium", "low"].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select>
        <select className="select" value={f.job_type} onChange={set("job_type")} aria-label="Type"><option value="">Any type</option>{Object.entries(JOB_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        {can("users.view") && <select className="select" value={f.assignee_id} onChange={set("assignee_id")} aria-label="Assignee"><option value="">Anyone</option>{members.map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select>}
        {can("users.view") && <select className="select" value={f.project_id} onChange={set("project_id")} aria-label="Project"><option value="">Any project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        <select className="select" value={f.sort} onChange={set("sort")} aria-label="Sort"><option value="deadline">Sort: deadline</option><option value="newest">Sort: newest</option><option value="updated">Sort: recently updated</option><option value="priority">Sort: priority</option></select>
        {data && <span className="small faint">{data.total} job{data.total === 1 ? "" : "s"}</span>}
      </div>
      <Card flush>{loading || !data ? <Loading /> : <JobTable jobs={data.items} showAssignees={can("jobs.view_all")} empty="No jobs match these filters" />}</Card>
      {creating && <JobForm onClose={() => { setCreating(false); setSp({}); }} onSaved={(j) => { setCreating(false); reload(); nav(`/c/${cid}/jobs/${j.id}`); }} />}
    </>
  );
}

const toLocalInput = (iso) => {
  if (!iso) return "";
  const d = new Date(String(iso).endsWith("Z") ? iso : iso + "Z");
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function JobForm({ job, onClose, onSaved }) {
  const { cid } = useWorkspace();
  const [run, busy] = useAction();
  const lookups = useAsync(() => Promise.all([
    api(`/companies/${cid}/members`), api(`/companies/${cid}/projects`), api(`/companies/${cid}/clients`), api(`/companies/${cid}/departments`),
  ]), [cid]);
  const [f, setF] = useState(() => ({
    title: job?.title || "", description: job?.description || "", job_type: job?.job_type || "general", priority: job?.priority || "medium",
    project_id: job?.project?.id || "", client_id: job?.client?.id || "", department_id: job?.department?.id || "",
    assignee_ids: job?.assignees?.map((a) => a.id) || [], manager_id: job?.manager?.id || "",
    start_date: job?.start_date || "", deadline: toLocalInput(job?.deadline), estimated_hours: job?.estimated_hours ?? "",
    deliverables: job?.deliverables || "", special_instructions: job?.special_instructions || "", platforms: (job?.platforms || []).join(", "),
  }));
  const [files, setFiles] = useState([]);
  const [err, setErr] = useState("");
  if (lookups.loading) return <Modal title={job ? "Edit job" : "New job"} onClose={onClose}><Loading /></Modal>;
  const [members, projects, clients, depts] = lookups.data;
  const managers = members.filter((m) => ["company_admin", "manager"].includes(m.role));
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toggle = (id) => setF({ ...f, assignee_ids: f.assignee_ids.includes(id) ? f.assignee_ids.filter((x) => x !== id) : [...f.assignee_ids, id] });

  const save = async () => {
    setErr("");
    if (f.title.trim().length < 3) return setErr("Give the job a title (at least 3 characters).");
    const body = {
      ...f,
      project_id: f.project_id ? Number(f.project_id) : null, client_id: f.client_id ? Number(f.client_id) : null,
      department_id: f.department_id ? Number(f.department_id) : null, manager_id: f.manager_id ? Number(f.manager_id) : null,
      start_date: f.start_date || null, deadline: f.deadline ? new Date(f.deadline).toISOString() : null,
      estimated_hours: f.estimated_hours === "" ? null : Number(f.estimated_hours),
      platforms: f.platforms ? f.platforms.split(",").map((s) => s.trim()).filter(Boolean) : null,
    };
    try {
      const saved = await run(() => api(job ? `/companies/${cid}/jobs/${job.id}` : `/companies/${cid}/jobs`, { method: job ? "PATCH" : "POST", body }), job ? "Job updated" : "Job created and assignees notified");
      if (files.length) {
        const form = new FormData();
        files.forEach((x) => form.append("files", x));
        await run(() => api(`/companies/${cid}/jobs/${saved.id}/resources`, { method: "POST", form }));
      }
      onSaved(saved);
    } catch (e) { setErr(e.message); }
  };

  return (
    <Modal wide title={job ? `Edit ${job.reference}` : "Create a job"} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>{busy ? "Saving…" : job ? "Save changes" : "Create & notify"}</button></>}>
      {err && <div className="alert" style={{ marginBottom: 12 }}>{err}</div>}
      <div className="form-grid">
        <Field label="Job title" className="full"><input className="input" value={f.title} onChange={set("title")} autoFocus placeholder="e.g. 30s product teaser for Instagram Reels" /></Field>
        <Field label="Description" className="full"><textarea className="textarea" value={f.description} onChange={set("description")} placeholder="What needs to be done, context, references…" /></Field>
        <Field label="Type" help={["video", "social_media"].includes(f.job_type) ? "Requires approval and publishing authorisation before going live." : undefined}>
          <select className="select" value={f.job_type} onChange={set("job_type")}>{Object.entries(JOB_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </Field>
        <Field label="Priority"><select className="select" value={f.priority} onChange={set("priority")}>{["low", "medium", "high", "urgent"].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select></Field>
        <Field label="Project"><select className="select" value={f.project_id} onChange={set("project_id")}><option value="">— None —</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
        <Field label="Client"><select className="select" value={f.client_id} onChange={set("client_id")}><option value="">— From project / none —</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
        <Field label="Department"><select className="select" value={f.department_id} onChange={set("department_id")}><option value="">— None —</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
        <Field label="Reviewing manager"><select className="select" value={f.manager_id} onChange={set("manager_id")}><option value="">Me</option>{managers.map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select></Field>
        <Field label="Start date"><input className="input" type="date" value={f.start_date} onChange={set("start_date")} /></Field>
        <Field label="Deadline"><input className="input" type="datetime-local" value={f.deadline} onChange={set("deadline")} /></Field>
        <Field label="Estimated hours"><input className="input" type="number" min="0" step="0.5" value={f.estimated_hours} onChange={set("estimated_hours")} /></Field>
        {f.job_type === "social_media" && <Field label="Platforms" help="Comma separated"><input className="input" value={f.platforms} onChange={set("platforms")} placeholder="Instagram, TikTok, LinkedIn" /></Field>}
        <div className="field full">
          <span>Assign to</span>
          <div className="row wrap" style={{ gap: 6 }}>
            {members.filter((m) => m.role !== "company_admin" || true).map((m) => {
              const on = f.assignee_ids.includes(m.user.id);
              return (
                <button type="button" key={m.user.id} onClick={() => toggle(m.user.id)} className={`btn sm ${on ? "primary" : ""}`} aria-pressed={on} title={m.role_label}>
                  {on && <Icon name="check" />}{m.user.full_name}<span style={{ opacity: .6, fontWeight: 400 }}>· {m.role_label}</span>
                </button>
              );
            })}
          </div>
        </div>
        <Field label="Required deliverables" className="full"><textarea className="textarea" style={{ minHeight: 64 }} value={f.deliverables} onChange={set("deliverables")} placeholder="e.g. 1080×1920 MP4, captions file, 3 thumbnail options" /></Field>
        <Field label="Special instructions" className="full"><textarea className="textarea" style={{ minHeight: 64 }} value={f.special_instructions} onChange={set("special_instructions")} /></Field>
        {!job && (
          <Field label="Attachments (brief, footage, resources)" className="full">
            <input type="file" multiple onChange={(e) => setFiles([...e.target.files])} />
          </Field>
        )}
      </div>
    </Modal>
  );
}

export { JOB_STATUS };
