import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, download } from "../api";
import { HBars, ScoreRing, TrendArea, WeeklyBars } from "../charts";
import { useSession, useWorkspace } from "../session";
import { seasonalGreeting } from "../season";
import WorkerHome from "./WorkerHome";
import {
  Avatar, AvatarStack, JOB_TYPE_ICON, Card, CountUp, Empty, Icon, JOB_STATUS, Loading, PageHead, Priority, StatusPill, SUB_STATUS, fmtDate, fmtDateTime, pct, relTime, titleCase, toDate, useAction, useAsync,
} from "../ui";

export default function Dashboard() {
  const { can } = useWorkspace();
  return can("reports.view") ? <ManagerDashboard /> : <WorkerHome />;
}

const PROTECTION_EVENTS = {
  copy: "tried to copy text (blocked)", screenshot_key: "pressed a screenshot key (blocked)", print: "tried to print (blocked)",
  save_key: "tried to save the page (blocked)", devtools_key: "tried to open developer tools (blocked)", context_menu: "right-clicked (blocked)",
};
function activityLabel(a) {
  const [scope, verb] = [a.action.split(".")[0], a.action.split(".").pop()];
  if (scope === "protection" && PROTECTION_EVENTS[verb]) return PROTECTION_EVENTS[verb];
  return `${titleCase(verb)}${a.entity_type ? ` · ${a.entity_type}` : ""}`;
}

function greeting() {
  const h = new Date().getHours();
  return seasonalGreeting(h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening");
}

function DeadlineCell({ job }) {
  if (!job.deadline) return <span className="faint">No deadline</span>;
  const d = toDate(job.deadline);
  const late = d < new Date() && !["approved", "completed", "cancelled"].includes(job.status);
  const soon = !late && d - new Date() < 48 * 3600e3;
  return <span className="nowrap" style={{ color: late ? "var(--bad)" : soon ? "var(--warn)" : undefined, fontWeight: late || soon ? 600 : 400 }}>{fmtDateTime(job.deadline)}</span>;
}

export function JobTable({ jobs, empty = "No jobs", showAssignees = false }) {
  const nav = useNavigate();
  const { cid } = useWorkspace();
  if (!jobs.length) return <Empty title={empty} />;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead><tr><th>Job</th><th>Status</th><th>Priority</th>{showAssignees && <th className="hide-sm">Assignees</th>}<th>Deadline</th></tr></thead>
        <tbody>
          {jobs.map((j) => (
            <tr key={j.id} className="click" onClick={() => nav(`/c/${cid}/jobs/${j.id}`)}>
              <td><div className="jt-title"><span className="jt-type"><Icon name={JOB_TYPE_ICON[j.job_type] || "layers"} size={14} /></span><div><div className="cell-title">{j.title}</div><div className="cell-sub"><span className="mono">{j.reference}</span>{j.project && <> · {j.project.name}</>}{j.client && <> · {j.client.name}</>}</div></div></div></td>
              <td><StatusPill status={j.status} /></td>
              <td><Priority value={j.priority} /></td>
              {showAssignees && <td className="hide-sm">{j.assignees.length ? <span className="row" style={{ gap: 8 }}><AvatarStack users={j.assignees} max={3} />{j.assignees.length === 1 && <span className="small">{j.assignees[0].full_name}</span>}</span> : <span className="faint">Unassigned</span>}</td>}
              <td><DeadlineCell job={j} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ management
const STATUS_ORDER = ["new", "assigned", "acknowledged", "in_progress", "under_review", "revision_required", "overdue", "approved", "completed"];
const STATUS_COLOR = { overdue: "var(--bad)", approved: "var(--ok)", completed: "var(--ok)", under_review: "var(--warn)", revision_required: "var(--warn)" };

function ManagerDashboard() {
  const { cid, company, can } = useWorkspace();
  const { user } = useSession();
  const nav = useNavigate();
  const [f, setF] = useState({ department_id: "", employee_id: "", project_id: "", date_from: "", date_to: "", status: "" });
  const lookups = useAsync(() => Promise.all([api(`/companies/${cid}/departments`), api(`/companies/${cid}/members`), api(`/companies/${cid}/projects`)]), [cid]);
  const { data, loading } = useAsync(() => api(`/companies/${cid}/overview`, { params: f }), [cid, JSON.stringify(f)]);
  const queue = useAsync(() => (can("jobs.review") ? api(`/companies/${cid}/review-queue`) : Promise.resolve([])), [cid]);
  const overdue = useAsync(() => api(`/companies/${cid}/jobs`, { params: { status: ["overdue"], limit: 8 } }), [cid]);
  const [run, busy] = useAction();
  const [depts, members, projects] = lookups.data || [[], [], []];
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const exportReport = (fmt) => run(() => download(`/companies/${cid}/reports/overview.${fmt}?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`, `${company.slug}-overview.${fmt}`));

  return (
    <>
      <PageHead eyebrow={company.name} title={`${greeting()}, ${user.full_name.split(" ")[0]}`} sub="Operations overview across jobs, approvals and teams.">
        <button className="btn" disabled={busy} onClick={() => exportReport("pdf")}><Icon name="download" />PDF</button>
        <button className="btn" disabled={busy} onClick={() => exportReport("xlsx")}><Icon name="download" />Excel</button>
        {can("jobs.create") && <Link to={`/c/${cid}/jobs?new=1`} className="btn primary"><Icon name="plus" />New job</Link>}
      </PageHead>

      <div className="filters" role="group" aria-label="Filters">
        <select className="select" value={f.department_id} onChange={set("department_id")} aria-label="Department"><option value="">All departments</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
        <select className="select" value={f.employee_id} onChange={set("employee_id")} aria-label="Employee"><option value="">All employees</option>{members.map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select>
        <select className="select" value={f.project_id} onChange={set("project_id")} aria-label="Project"><option value="">All projects</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <select className="select" value={f.status} onChange={set("status")} aria-label="Status"><option value="">Any status</option>{Object.entries(JOB_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select>
        <input className="input" type="date" value={f.date_from} onChange={set("date_from")} aria-label="From" />
        <input className="input" type="date" value={f.date_to} onChange={set("date_to")} aria-label="To" />
        {Object.values(f).some(Boolean) && <button className="btn sm ghost" onClick={() => setF({ department_id: "", employee_id: "", project_id: "", date_from: "", date_to: "", status: "" })}>Clear</button>}
      </div>

      {loading || !data ? <Loading /> : (
        <>
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="stat-strip">
              <div className="stat"><span className="label">Employees</span><span className="value"><CountUp value={data.active_employees} /></span><span className="hint">{data.employees} total</span></div>
              <div className="stat"><span className="label">Projects</span><span className="value"><CountUp value={data.projects} /></span><span className="hint">{data.active_projects} active</span></div>
              <div className="stat"><span className="label">Active jobs</span><span className="value"><CountUp value={data.active_jobs} /></span></div>
              <div className="stat"><span className="label">Completed</span><span className="value"><CountUp value={data.completed_jobs} /></span></div>
              <div className="stat"><span className="label">Pending approvals</span><span className="value"><CountUp value={data.pending_approvals} /></span></div>
              <div className="stat"><span className="label">Overdue</span><span className={`value ${data.overdue ? "bad" : ""}`}><CountUp value={data.overdue} /></span></div>
            </div>
          </div>

          <div className="grid g-main" style={{ marginBottom: 16 }}>
            <Card title="Throughput" sub="Weekly, last 12 weeks"><TrendArea data={data.trend} /></Card>
            <Card title="Jobs by status">
              <HBars rows={STATUS_ORDER.map((s) => ({ label: JOB_STATUS[s][0], value: data.by_status[s] || 0, color: STATUS_COLOR[s] || "var(--series-1)" }))} />
            </Card>
          </div>

          <div className="grid g-main">
            <div className="stack" style={{ gap: 16 }}>
              {can("jobs.review") && (
                <Card title="Awaiting your review" sub="Oldest first" flush actions={<Link className="btn sm ghost" to={`/c/${cid}/review`}>Open review center</Link>}>
                  {!queue.data?.length ? <Empty title="No pending submissions" /> : (
                    <ul className="list">{queue.data.slice(0, 6).map((s) => (
                      <li key={s.id} className="click spread" onClick={() => nav(`/c/${cid}/jobs/${s.job_id}`)}>
                        <Avatar user={s.submitted_by} />
                        <div className="grow"><div className="cell-title">{s.job.title} <span className="tag">v{s.version} {s.stage}</span></div><div className="cell-sub">{s.submitted_by?.full_name} · {relTime(s.created_at)} · {s.files.length} file(s){s.links.length ? ` · ${s.links.length} link(s)` : ""}</div></div>
                        <Icon name="right" size={16} />
                      </li>))}</ul>
                  )}
                </Card>
              )}
              <Card title="Overdue assignments" flush>
                <JobTable jobs={overdue.data?.items || []} empty="Nothing overdue 🎉" showAssignees />
              </Card>
              <Card title="Department performance" flush>
                {data.departments.length === 0 ? <Empty title="No department activity in this range" /> : (
                  <table className="data"><thead><tr><th>Department</th><th className="num">Active</th><th className="num">Completed</th><th className="num">Overdue</th><th>Completion</th></tr></thead>
                    <tbody>{data.departments.map((d) => (
                      <tr key={d.id}><td className="cell-title">{d.name}</td><td className="num">{d.active}</td><td className="num">{d.completed}</td><td className="num" style={{ color: d.overdue ? "var(--bad)" : undefined }}>{d.overdue}</td>
                        <td style={{ minWidth: 140 }}><div className="row"><div className="grow"><div className="progress"><i className="done" style={{ width: `${d.completion_rate || 0}%` }} /></div></div><span className="small">{pct(d.completion_rate)}</span></div></td></tr>
                    ))}</tbody></table>
                )}
              </Card>
            </div>
            <Card title="Recent activity" flush>
              <ul className="list">{data.recent_activity.map((a) => (
                <li key={a.id} className="row" style={{ alignItems: "flex-start" }}>
                  <Avatar user={a.actor || { full_name: "System", id: 0 }} />
                  <div className="grow small"><b>{a.actor?.full_name || "System"}</b> <span className="muted">{activityLabel(a)}</span>{a.summary && <div className="faint" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.summary}</div>}<div className="faint">{relTime(a.created_at)}</div></div>
                </li>))}</ul>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
