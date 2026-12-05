import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useWorkspace } from "../session";
import {
  Avatar, AvatarStack, Card, CountUp, DueChip, Empty, Field, Icon, JOB_STATUS, JOB_TYPES, JOB_TYPE_ICON, LayoutToggle, Loading, Modal, PageHead, Priority, StatusPill,
  jobTone, useAction, useAsync, usePref,
} from "../ui";
import { JobTable } from "./Dashboard";

const ACTIVE = ["new", "assigned", "acknowledged", "in_progress", "revision_required", "overdue"];
const VIEWS = {
  active: { label: "Active", statuses: ACTIVE, icon: "briefcase", tone: "" },
  review: { label: "Under review", statuses: ["under_review"], icon: "eye", tone: "warn" },
  overdue: { label: "Overdue", statuses: ["overdue"], icon: "alert", tone: "bad" },
  done: { label: "Done", statuses: ["approved", "completed"], icon: "checks", tone: "ok" },
  all: { label: "All jobs", statuses: [], icon: "layers", tone: "muted" },
};
const HINT = { active: "In progress or waiting to start", review: "Waiting for a decision", overdue: "Past their deadline", done: "Approved or completed", all: "Including cancelled" };
const NO_FILTERS = { priority: "", job_type: "", assignee_id: "", project_id: "" };

export default function Jobs() {
  const { cid, can, tick } = useWorkspace();
  const [sp, setSp] = useSearchParams();
  const nav = useNavigate();
  const [view, setView] = useState("active");
  const [layout, setLayout] = usePref("jobs.layout", "cards");
  const [f, setF] = useState({ q: sp.get("q") || "", ...NO_FILTERS, sort: "deadline" });
  const [creating, setCreating] = useState(sp.get("new") === "1");
  useEffect(() => { setF((x) => ({ ...x, q: sp.get("q") || "" })); }, [sp]);
  const lookups = useAsync(() => (can("users.view") ? Promise.all([api(`/companies/${cid}/members`), api(`/companies/${cid}/projects`)]) : Promise.resolve([[], []])), [cid]);
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/jobs`, { params: { ...f, status: VIEWS[view].statuses, limit: 200 } }), [cid, view, JSON.stringify(f)]);
  const counts = useAsync(() => api(`/companies/${cid}/jobs`, { params: { limit: 500 } }), [cid, tick]);
  const [members, projects] = lookups.data || [[], []];
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const filtered = Object.keys(NO_FILTERS).some((k) => f[k]) || f.q;
  const tally = useMemo(() => {
    const items = counts.data?.items || [];
    const n = (st) => (st.length ? items.filter((j) => st.includes(j.status)).length : items.length);
    return Object.fromEntries(Object.entries(VIEWS).map(([k, v]) => [k, n(v.statuses)]));
  }, [counts.data]);

  return (
    <>
      <PageHead eyebrow="Work" title={can("jobs.view_all") ? "Jobs" : "My jobs"} sub={can("jobs.view_all") ? "Every assignment in this workspace." : "Assignments you're working on."}>
        {can("jobs.create") && <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />New job</button>}
      </PageHead>

      <div className="stat-tiles" role="tablist" aria-label="Job views">
        {Object.entries(VIEWS).map(([k, v], i) => (
          <button key={k} role="tab" aria-selected={view === k} data-tilt="7" className={`stat-tile flip-in t-${v.tone || "brand"} ${view === k ? "on" : ""}`} style={{ "--i": i }} onClick={() => setView(k)}>
            <span className="st-top z1"><span className="st-label">{v.label}</span><span className="st-ico"><Icon name={v.icon} size={16} /></span></span>
            <span className={`st-value z2 ${k === "overdue" && tally[k] ? "hot" : ""}`}>{counts.data ? <CountUp value={tally[k]} /> : "–"}</span>
            <span className="st-hint z1">{HINT[k]}</span>
          </button>
        ))}
      </div>

      <div className="toolbar">
        <div className="input-icon"><Icon name="search" size={15} />
          <input className="input" placeholder="Search title or reference…" value={f.q} onChange={(e) => { setF({ ...f, q: e.target.value }); setSp(e.target.value ? { q: e.target.value } : {}); }} />
        </div>
        <select className="select" value={f.priority} onChange={set("priority")} aria-label="Priority"><option value="">Any priority</option>{["urgent", "high", "medium", "low"].map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select>
        <select className="select" value={f.job_type} onChange={set("job_type")} aria-label="Type"><option value="">Any type</option>{Object.entries(JOB_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        {can("users.view") && <select className="select" value={f.assignee_id} onChange={set("assignee_id")} aria-label="Assignee"><option value="">Anyone</option>{members.map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select>}
        {can("users.view") && projects.length > 0 && <select className="select" value={f.project_id} onChange={set("project_id")} aria-label="Project"><option value="">Any project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        <select className="select" value={f.sort} onChange={set("sort")} aria-label="Sort"><option value="deadline">Sort: deadline</option><option value="newest">Sort: newest</option><option value="updated">Sort: recently updated</option><option value="priority">Sort: priority</option></select>
        {filtered && <button className="link-btn" onClick={() => { setF({ ...f, q: "", ...NO_FILTERS }); setSp({}); }}>Clear filters</button>}
        <div className="grow" />
        {data && <span className="count-note">{data.total} job{data.total === 1 ? "" : "s"}</span>}
        <LayoutToggle value={layout} onChange={setLayout} />
      </div>

      {loading || !data ? <Card><Loading /></Card>
        : !data.items.length ? <Card><Empty title={filtered ? "No jobs match these filters" : `No ${VIEWS[view].label.toLowerCase()} jobs`}>{filtered ? "Try clearing a filter or searching for something else." : view === "active" && can("jobs.create") ? "Create a job to get your team started." : null}</Empty></Card>
        : layout === "cards" ? <JobCards key={view} jobs={data.items} onOpen={(j) => nav(`/c/${cid}/jobs/${j.id}`)} />
        : <Card flush className="swing-in" key={view}><JobTable jobs={data.items} showAssignees={can("jobs.view_all")} /></Card>}
      {creating && <JobForm onClose={() => { setCreating(false); setSp({}); }} onSaved={(j) => { setCreating(false); reload(); counts.reload(); nav(`/c/${cid}/jobs/${j.id}`); }} />}
    </>
  );
}

const DONE = ["approved", "completed", "cancelled"];
export function JobCards({ jobs, onOpen }) {
  return (
    <div className="job-grid">
      {jobs.map((j, i) => (
        <div key={j.id} role="link" tabIndex={0} data-tilt="6" className={`jcard flip-in t-${jobTone(j.status) || "brand"}`} style={{ "--i": Math.min(i, 12) }}
          onClick={() => onOpen(j)} onKeyDown={(e) => e.key === "Enter" && onOpen(j)}>
          <span className="jc-strip" />
          <div className="jc-top z1">
            <span className="jc-type"><Icon name={JOB_TYPE_ICON[j.job_type] || "layers"} size={16} /></span>
            <span className="jc-ref grow">{j.reference}</span>
            <StatusPill status={j.status} />
          </div>
          <div className="jc-title z2">{j.title}</div>
          <div className="jc-sub z1">{[j.project?.name, j.client?.name].filter(Boolean).join(" · ") || "No project"}</div>
          <div className="z1"><Priority value={j.priority} /></div>
          <div className="jc-foot z1">
            {j.assignees.length ? <AvatarStack users={j.assignees} max={4} /> : <span className="faint">Unassigned</span>}
            {DONE.includes(j.status) ? <span className="faint">{j.status === "cancelled" ? "Cancelled" : "Done"}</span> : <DueChip deadline={j.deadline} />}
          </div>
        </div>
      ))}
    </div>
  );
}

const pad = (n) => String(n).padStart(2, "0");
const localStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toLocalInput = (iso) => {
  if (!iso) return "";
  return localStr(new Date(String(iso).endsWith("Z") ? iso : iso + "Z"));
};
const fmtSize = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

const TYPE_META = {
  general: { icon: "layers", hint: "Any task" },
  video: { icon: "play", hint: "Edit & cut" },
  social_media: { icon: "megaphone", hint: "Posts & reels" },
  web_development: { icon: "globe", hint: "Sites & pages" },
  administrative: { icon: "file", hint: "Office work" },
};
const PRIORITIES = [
  { value: "low", label: "Low" }, { value: "medium", label: "Medium" },
  { value: "high", label: "High" }, { value: "urgent", label: "Urgent" },
];
// Quick deadlines, all at 17:00 local time.
const QUICK_DUE = [
  { label: "Today", days: 0 }, { label: "Tomorrow", days: 1 }, { label: "In 3 days", days: 3 }, { label: "In a week", days: 7 },
];
const dueAt = (days) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(17, 0, 0, 0); return localStr(d); };

function Section({ n, title, hint, children, aside }) {
  return (
    <section className="jf-section">
      <header className="jf-head">
        <span className="jf-num">{n}</span>
        <div className="grow"><h3>{title}</h3>{hint && <p>{hint}</p>}</div>
        {aside}
      </header>
      <div className="jf-body">{children}</div>
    </section>
  );
}

export function JobForm({ job, onClose, onSaved }) {
  const { cid } = useWorkspace();
  const [run, busy] = useAction();
  const lookups = useAsync(() => Promise.all([
    api(`/companies/${cid}/members`), api(`/companies/${cid}/projects`), api(`/companies/${cid}/clients`), api(`/companies/${cid}/departments`),
  ]), [cid]);
  const initial = useMemo(() => ({
    title: job?.title || "", description: job?.description || "", job_type: job?.job_type || "general", priority: job?.priority || "medium",
    project_id: job?.project?.id || "", client_id: job?.client?.id || "", department_id: job?.department?.id || "",
    assignee_ids: job?.assignees?.map((a) => a.id) || [], manager_id: job?.manager?.id || "",
    start_date: job?.start_date || "", deadline: toLocalInput(job?.deadline), estimated_hours: job?.estimated_hours ?? "",
    deliverables: job?.deliverables || "", special_instructions: job?.special_instructions || "", platforms: (job?.platforms || []).join(", "),
  }), [job]);
  const [f, setF] = useState(initial);
  const [files, setFiles] = useState([]);
  const [drag, setDrag] = useState(false);
  const [who, setWho] = useState("");
  const [err, setErr] = useState("");
  const [titleErr, setTitleErr] = useState("");
  const [showMore, setShowMore] = useState(() => !!(job?.project || job?.client || job?.department || job?.start_date || job?.estimated_hours));
  const titleRef = useRef();
  const fileRef = useRef();

  const dirty = files.length > 0 || JSON.stringify(f) !== JSON.stringify(initial);
  // Ask in the page itself (browsers like Brave can silently block confirm() pop-ups).
  const [asking, setAsking] = useState(false);
  const close = useCallback(() => {
    if (busy) return;
    if (!dirty) return onClose();
    setAsking((was) => !was); // Escape a second time = keep editing
  }, [dirty, busy, onClose]);

  const title = job ? `Edit ${job.reference}` : "Create a job";
  if (lookups.loading || !lookups.data) return <Modal title={title} icon={job ? "edit" : "briefcase"} onClose={onClose} wide className="job-modal"><Loading /></Modal>;
  const [members, projects, clients, depts] = lookups.data;
  const managers = members.filter((m) => ["company_admin", "manager"].includes(m.role));
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const put = (k, v) => setF({ ...f, [k]: v });
  const toggle = (id) => put("assignee_ids", f.assignee_ids.includes(id) ? f.assignee_ids.filter((x) => x !== id) : [...f.assignee_ids, id]);
  const q = who.trim().toLowerCase();
  const shown = q ? members.filter((m) => `${m.user.full_name} ${m.role_label}`.toLowerCase().includes(q)) : members;
  const chosen = members.filter((m) => f.assignee_ids.includes(m.user.id)).map((m) => m.user);
  const addFiles = (list) => {
    const incoming = [...list].filter((x) => !files.some((y) => y.name === x.name && y.size === x.size));
    if (incoming.length) setFiles([...files, ...incoming]);
  };
  const needsApproval = ["video", "social_media"].includes(f.job_type);
  const due = f.deadline ? new Date(f.deadline) : null;
  const overdue = due && due < new Date();

  const save = async () => {
    setErr("");
    if (f.title.trim().length < 3) {
      setTitleErr("Give the job a title (at least 3 characters).");
      titleRef.current?.focus();
      return;
    }
    const body = {
      ...f,
      project_id: f.project_id ? Number(f.project_id) : null, client_id: f.client_id ? Number(f.client_id) : null,
      department_id: f.department_id ? Number(f.department_id) : null, manager_id: f.manager_id ? Number(f.manager_id) : null,
      start_date: f.start_date || null, deadline: f.deadline ? new Date(f.deadline).toISOString() : null,
      estimated_hours: f.estimated_hours === "" ? null : Number(f.estimated_hours),
      platforms: f.platforms ? f.platforms.split(",").map((s) => s.trim()).filter(Boolean) : null,
    };
    try {
      const saved = await run(() => api(job ? `/companies/${cid}/jobs/${job.id}` : `/companies/${cid}/jobs`, { method: job ? "PATCH" : "POST", body }),
        job ? "Job updated" : f.assignee_ids.length ? "Job created and assignees notified" : "Job created");
      if (files.length) {
        const form = new FormData();
        files.forEach((x) => form.append("files", x));
        await run(() => api(`/companies/${cid}/jobs/${saved.id}/resources`, { method: "POST", form }));
      }
      onSaved(saved);
    } catch (e) { setErr(e.message); }
  };
  const onKey = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); save(); } };

  const footer = asking ? (
    <div className="discard-bar" role="alertdialog" aria-label="Discard changes?">
      <span className="discard-ico"><Icon name="alert" size={16} /></span>
      <div className="grow"><b>{job ? "Discard your changes?" : "Discard this new job?"}</b><span>What you've typed will be lost.</span></div>
      <button className="btn" autoFocus onClick={() => setAsking(false)}>Keep editing</button>
      <button className="btn danger solid" onClick={onClose}><Icon name="trash" />Discard</button>
    </div>
  ) : (
    <>
      <div className="jf-summary grow">
        {chosen.length ? <AvatarStack users={chosen} max={4} /> : <span className="jf-nobody"><Icon name="users" size={15} /></span>}
        <div>
          <b>{chosen.length ? `${chosen.length} ${chosen.length === 1 ? "person" : "people"} assigned` : "No one assigned yet"}</b>
          <span className={overdue ? "bad" : ""}>{due ? `Due ${due.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}, ${due.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}${overdue ? " · in the past" : ""}` : "No deadline"}</span>
        </div>
      </div>
      <span className="kbd jf-kbd" title="Keyboard shortcut">Ctrl + Enter</span>
      <button className="btn" onClick={close}>Cancel</button>
      <button className="btn primary" disabled={busy} onClick={save}>
        {busy ? <><span className="spinner sm" />Saving…</> : job ? <><Icon name="check" />Save changes</> : <><Icon name="send" />{chosen.length ? "Create & notify" : "Create job"}</>}
      </button>
    </>
  );

  return (
    <Modal wide className="job-modal" icon={job ? "edit" : "briefcase"} title={title}
      sub={job ? "Changes are shared with everyone assigned." : "Brief the work, choose who does it, set a deadline. Assignees get an email."}
      onClose={close} footer={footer}>
      <div className="jf" onKeyDown={onKey}>
        {err && <div className="alert" role="alert"><Icon name="alert" />{err}</div>}

        <Section n={1} title="The brief" hint="What needs doing">
          <label className="field">
            <span>Job title <em className="req">*</em></span>
            <input ref={titleRef} className={`input lg ${titleErr ? "invalid" : ""}`} value={f.title} autoFocus aria-invalid={!!titleErr}
              onChange={(e) => { setF({ ...f, title: e.target.value }); if (titleErr) setTitleErr(""); }}
              placeholder="e.g. 30s product teaser for Instagram Reels" maxLength={200} />
            {titleErr && <small className="field-err"><Icon name="alert" size={13} />{titleErr}</small>}
          </label>
          <div className="field">
            <span>Type of work</span>
            <div className="type-cards" role="radiogroup" aria-label="Type of work">
              {Object.entries(JOB_TYPES).map(([k, v]) => {
                const on = f.job_type === k;
                return (
                  <button type="button" key={k} role="radio" aria-checked={on} className={`type-card ${on ? "on" : ""}`} onClick={() => put("job_type", k)}>
                    <span className="tc-icon"><Icon name={TYPE_META[k]?.icon || "layers"} size={18} /></span>
                    <b>{v}</b><small>{TYPE_META[k]?.hint}</small>
                    {on && <span className="tc-check"><Icon name="check" size={12} /></span>}
                  </button>
                );
              })}
            </div>
            {needsApproval && <div className="jf-note"><Icon name="shield" size={15} />This type needs your approval and publishing authorisation before it goes live.</div>}
          </div>
          {f.job_type === "social_media" && (
            <Field label="Platforms" help="Separate with commas"><input className="input" value={f.platforms} onChange={set("platforms")} placeholder="Instagram, TikTok, LinkedIn" /></Field>
          )}
          <Field label="Description"><textarea className="textarea" value={f.description} onChange={set("description")} placeholder="What needs to be done, context, references…" /></Field>
        </Section>

        <Section n={2} title="Who's doing it" hint="Everyone you pick gets an email and sees it in their jobs"
          aside={members.length > 1 && (
            <div className="jf-links">
              <button type="button" className="link-btn" onClick={() => put("assignee_ids", members.map((m) => m.user.id))}>Select all</button>
              {f.assignee_ids.length > 0 && <button type="button" className="link-btn" onClick={() => put("assignee_ids", [])}>Clear</button>}
            </div>
          )}>
          {members.length > 6 && (
            <div className="input-icon"><Icon name="search" size={15} /><input className="input" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Find a person…" /></div>
          )}
          <div className="people-pick">
            {shown.map((m) => {
              const on = f.assignee_ids.includes(m.user.id);
              return (
                <button type="button" key={m.user.id} className={`person ${on ? "on" : ""}`} aria-pressed={on} onClick={() => toggle(m.user.id)}>
                  <Avatar user={m.user} />
                  <span className="grow"><b>{m.user.full_name}</b><small>{m.role_label}</small></span>
                  <span className="tick">{on && <Icon name="check" size={12} />}</span>
                </button>
              );
            })}
            {!shown.length && <p className="small faint">Nobody matches "{who}".</p>}
          </div>
          <Field label="Reviewing manager" help="Reviews and approves the submitted work">
            <select className="select" value={f.manager_id} onChange={set("manager_id")}><option value="">Me</option>{managers.map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select>
          </Field>
        </Section>

        <Section n={3} title="Timing & priority" hint="How urgent it is and when it's due">
          <div className="field">
            <span>Priority</span>
            <div className="prio-pick" role="radiogroup" aria-label="Priority">
              {PRIORITIES.map((p) => (
                <button type="button" key={p.value} role="radio" aria-checked={f.priority === p.value} className={`pp-${p.value} ${f.priority === p.value ? "on" : ""}`} onClick={() => put("priority", p.value)}>
                  <i />{p.label}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span>Deadline</span>
            <div className="due-row">
              <input className={`input ${overdue ? "invalid" : ""}`} type="datetime-local" value={f.deadline} onChange={set("deadline")} />
              <div className="chips">
                {QUICK_DUE.map((c) => {
                  const v = dueAt(c.days);
                  return <button type="button" key={c.label} className={`chip ${f.deadline === v ? "on" : ""}`} onClick={() => put("deadline", v)}>{c.label}</button>;
                })}
                {f.deadline && <button type="button" className="chip ghost" onClick={() => put("deadline", "")}><Icon name="x" size={12} />Clear</button>}
              </div>
            </div>
            {overdue ? <small className="field-err"><Icon name="alert" size={13} />This deadline is in the past.</small> : <small className="help">Quick picks set 5:00 pm.</small>}
          </div>
        </Section>

        <Section n={4} title="Deliverables & files" hint="What to hand in, and anything they need to start">
          <Field label="Required deliverables"><textarea className="textarea short" value={f.deliverables} onChange={set("deliverables")} placeholder="e.g. 1080×1920 MP4, captions file, 3 thumbnail options" /></Field>
          <Field label="Special instructions"><textarea className="textarea short" value={f.special_instructions} onChange={set("special_instructions")} placeholder="Brand rules, do's and don'ts, who to contact…" /></Field>
          {!job && (
            <div className="field">
              <span>Attachments</span>
              <div className={`jf-drop ${drag ? "drag" : ""}`} role="button" tabIndex={0}
                onClick={() => fileRef.current?.click()} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), fileRef.current?.click())}
                onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
                onDrop={(e) => { e.preventDefault(); setDrag(false); addFiles(e.dataTransfer.files); }}>
                <span className="dz-icon"><Icon name="upload" size={20} /></span>
                <div><b>Drop files here or <u>browse</u></b><small>Brief, footage, logos, reference images…</small></div>
                <input ref={fileRef} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
              </div>
              {files.length > 0 && (
                <ul className="file-chips">
                  {files.map((x, i) => (
                    <li key={x.name + x.size}>
                      <Icon name="file" size={15} /><span className="grow">{x.name}</span><small>{fmtSize(x.size)}</small>
                      <button type="button" className="icon-btn sm" aria-label={`Remove ${x.name}`} onClick={() => setFiles(files.filter((_, j) => j !== i))}><Icon name="x" size={14} /></button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </Section>

        <section className={`jf-section jf-more ${showMore ? "open" : ""}`}>
          <button type="button" className="jf-toggle" aria-expanded={showMore} onClick={() => setShowMore(!showMore)}>
            <span className="jf-num"><Icon name="folder" size={13} /></span>
            <span className="grow"><b>More details</b><small>Project, client, department, start date, estimated hours</small></span>
            <Icon name="chevron" size={16} className="jf-chev" />
          </button>
          {showMore && (
            <div className="jf-body grid3">
              <Field label="Project"><select className="select" value={f.project_id} onChange={set("project_id")}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="Client"><select className="select" value={f.client_id} onChange={set("client_id")}><option value="">From project / none</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
              <Field label="Department"><select className="select" value={f.department_id} onChange={set("department_id")}><option value="">None</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
              <Field label="Start date"><input className="input" type="date" value={f.start_date} onChange={set("start_date")} /></Field>
              <Field label="Estimated hours"><div className="input-suffix"><input className="input" type="number" min="0" step="0.5" value={f.estimated_hours} onChange={set("estimated_hours")} placeholder="0" /><span>hrs</span></div></Field>
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}

export { JOB_STATUS };
