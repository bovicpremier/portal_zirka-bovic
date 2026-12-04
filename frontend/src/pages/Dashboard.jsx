import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, download } from "../api";
import { HBars, ScoreRing, TrendArea, WeeklyBars } from "../charts";
import { useSession, useWorkspace } from "../session";
import {
  Avatar, Card, Empty, Icon, JOB_STATUS, Loading, PageHead, Priority, StatusPill, SUB_STATUS, fmtDate, fmtDateTime, pct, relTime, titleCase, toDate, useAction, useAsync,
} from "../ui";

export default function Dashboard() {
  const { can } = useWorkspace();
  return can("reports.view") ? <ManagerDashboard /> : <EmployeeDashboard />;
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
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
              <td><div className="cell-title">{j.title}</div><div className="cell-sub"><span className="mono">{j.reference}</span>{j.project && <> · {j.project.name}</>}{j.client && <> · {j.client.name}</>}</div></td>
              <td><StatusPill status={j.status} /></td>
              <td><Priority value={j.priority} /></td>
              {showAssignees && <td className="hide-sm">{j.assignees.map((a) => a.full_name).join(", ") || <span className="faint">Unassigned</span>}</td>}
              <td><DeadlineCell job={j} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ employee
function EmployeeDashboard() {
  const { cid, company } = useWorkspace();
  const { user } = useSession();
  const nav = useNavigate();
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/dashboard/me`), [cid]);
  const [run] = useAction();
  if (loading || !data) return <Loading />;
  const c = data.counts;
  const perf = data.performance;
  const ack = async (id) => { await run(() => api(`/companies/${cid}/jobs/${id}/acknowledge`, { method: "POST" }), "Assignment acknowledged"); reload(); };

  return (
    <>
      <PageHead eyebrow={company.name} title={`${greeting()}, ${user.full_name.split(" ")[0]}`}
        sub={`${data.profile.role_label}${data.profile.department ? ` · ${data.profile.department}` : ""} — ${c.new ? `${c.new} new assignment${c.new > 1 ? "s" : ""} waiting` : "you're up to date on new assignments"}.`}>
        <Link to={`/c/${cid}/messages?tab=reports`} className="btn"><Icon name="edit" />Submit work report</Link>
        <Link to={`/c/${cid}/jobs`} className="btn primary"><Icon name="briefcase" />My jobs</Link>
      </PageHead>

      <div className="card" style={{ marginBottom: 16 }}>
        <div className="stat-strip">
          {[["New", c.new], ["Pending", c.pending], ["In progress", c.in_progress], ["Completed", c.completed], ["Overdue", c.overdue, c.overdue > 0]].map(([l, v, bad]) => (
            <div className="stat" key={l}><span className="label">{l}</span><span className={`value ${bad ? "bad" : ""}`}>{v}</span></div>
          ))}
          <div className="stat"><span className="label">Approval rate</span><span className="value">{pct(perf.first_pass_approval_rate)}</span><span className="hint">first-submission</span></div>
        </div>
      </div>

      {data.new_assignments.length > 0 && (
        <Card title="New assignments" sub="Acknowledge to let your manager know you've seen them" className="" style={{ marginBottom: 16, borderColor: "color-mix(in srgb, var(--accent) 50%, var(--line))" }} flush>
          <ul className="list">
            {data.new_assignments.map((j) => (
              <li key={j.id} className="spread">
                <div className="grow click" style={{ cursor: "pointer" }} onClick={() => nav(`/c/${cid}/jobs/${j.id}`)}>
                  <div className="cell-title">{j.title}</div>
                  <div className="cell-sub"><span className="mono">{j.reference}</span> · from {j.manager?.full_name || "—"} · due {j.deadline ? fmtDateTime(j.deadline) : "—"}</div>
                </div>
                <Priority value={j.priority} />
                <button className="btn sm primary" onClick={() => ack(j.id)}><Icon name="check" />Acknowledge</button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <div className="grid g-main">
        <div className="stack" style={{ gap: 16 }}>
          <Card title="Active work" sub="Sorted by deadline" flush actions={<Link className="btn sm ghost" to={`/c/${cid}/jobs`}>View all</Link>}>
            <JobTable jobs={data.active_jobs} empty="Nothing active right now" />
          </Card>
          <div className="grid g-2">
            <Card title="Jobs completed per week" sub="Approved work, last 8 weeks">
              <WeeklyBars data={perf.weekly_completed} dataKey="completed" name="Completed" />
            </Card>
            <Card title="Delivery quality" sub="All-time, from approvals">
              <HBars fmt={(v) => `${Math.round(v)}%`} max={100} rows={[
                { label: "On-time delivery", value: perf.on_time_rate },
                { label: "First-pass approval", value: perf.first_pass_approval_rate },
                { label: "Completion rate", value: perf.breakdown.find((b) => b.key === "completion_rate")?.value },
              ]} />
              <div className="small faint" style={{ marginTop: 8 }}>Avg. completion time: <b>{perf.avg_completion_hours != null ? `${perf.avg_completion_hours} h` : "—"}</b> · Revisions per job: <b>{perf.revision_frequency ?? "—"}</b></div>
            </Card>
          </div>
          <Card title="Submission history" flush>
            {data.submission_history.length === 0 ? <Empty title="No submissions yet" /> : (
              <table className="data"><thead><tr><th>Job</th><th>Version</th><th>Status</th><th>Submitted</th></tr></thead>
                <tbody>{data.submission_history.map((s) => (
                  <tr key={s.id} className="click" onClick={() => nav(`/c/${cid}/jobs/${s.job_id}`)}>
                    <td><div className="cell-title">{s.job.title}</div><div className="cell-sub mono">{s.job.reference}</div></td>
                    <td>v{s.version} <span className="tag">{s.stage}</span></td>
                    <td><StatusPill status={s.status} map={SUB_STATUS} /></td>
                    <td className="muted">{relTime(s.created_at)}</td>
                  </tr>))}</tbody></table>
            )}
          </Card>
        </div>

        <div className="stack" style={{ gap: 16 }}>
          <Card title="Performance score" actions={<Link className="btn sm ghost" to={`/c/${cid}/performance`}>Details</Link>}>
            <div className="row" style={{ gap: 18 }}>
              <ScoreRing value={perf.score} />
              <div className="stack" style={{ gap: 4 }}>
                {perf.breakdown.filter((b) => b.value != null).map((b) => <div key={b.key} className="small"><span className="muted">{titleCase(b.key)}</span> <b>{Math.round(b.value)}</b></div>)}
                {perf.breakdown.every((b) => b.value == null) && <div className="small muted">Your score appears once work has been reviewed.</div>}
              </div>
            </div>
          </Card>
          <Card title="Upcoming deadlines" flush>
            {data.upcoming_deadlines.length === 0 ? <Empty title="No upcoming deadlines" /> : (
              <ul className="list">{data.upcoming_deadlines.map((j) => (
                <li key={j.id} className="click spread" onClick={() => nav(`/c/${cid}/jobs/${j.id}`)}>
                  <div className="grow"><div className="cell-title" style={{ fontSize: 13 }}>{j.title}</div><div className="cell-sub">{relTime(j.deadline)}</div></div>
                  <DeadlineCell job={j} />
                </li>))}</ul>
            )}
          </Card>
          <Card title="Manager feedback" flush>
            {data.feedback.length === 0 && data.reviews.length === 0 ? <Empty title="No feedback yet" /> : (
              <ul className="list">
                {data.reviews.map((r) => (
                  <li key={`r${r.id}`}><div className="spread"><b className="small">Performance review · {r.rating}/5</b><span className="small faint">{fmtDate(r.created_at)}</span></div><div className="small prewrap">{r.feedback}</div></li>
                ))}
                {data.feedback.map((f, i) => (
                  <li key={i} className="click" onClick={() => nav(`/c/${cid}/jobs/${f.job_id}`)}>
                    <div className="spread"><span className="small"><b>{f.job_title}</b> v{f.version}</span><StatusPill status={f.status} map={SUB_STATUS} /></div>
                    <div className="small muted prewrap" style={{ marginTop: 4 }}>“{f.note}”</div>
                    <div className="small faint">{f.reviewer?.full_name} · {relTime(f.at)}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card title="Recent notifications" flush>
            {data.notifications.length === 0 ? <Empty title="Nothing yet" /> : (
              <ul className="list">{data.notifications.map((n) => (
                <li key={n.id} className="click" onClick={() => n.link && nav(n.link)}><div className="small" style={{ fontWeight: n.read_at ? 400 : 600 }}>{n.title}</div><div className="small faint">{relTime(n.created_at)}</div></li>
              ))}</ul>
            )}
          </Card>
        </div>
      </div>
    </>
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
              <div className="stat"><span className="label">Employees</span><span className="value">{data.active_employees}</span><span className="hint">{data.employees} total</span></div>
              <div className="stat"><span className="label">Projects</span><span className="value">{data.projects}</span><span className="hint">{data.active_projects} active</span></div>
              <div className="stat"><span className="label">Active jobs</span><span className="value">{data.active_jobs}</span></div>
              <div className="stat"><span className="label">Completed</span><span className="value">{data.completed_jobs}</span></div>
              <div className="stat"><span className="label">Pending approvals</span><span className="value">{data.pending_approvals}</span></div>
              <div className="stat"><span className="label">Overdue</span><span className={`value ${data.overdue ? "bad" : ""}`}>{data.overdue}</span></div>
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
                  <div className="grow small"><b>{a.actor?.full_name || "System"}</b> <span className="muted">{titleCase(a.action.split(".").pop())} {a.entity_type ? `· ${a.entity_type}` : ""}</span>{a.summary && <div className="faint" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{a.summary}</div>}<div className="faint">{relTime(a.created_at)}</div></div>
                </li>))}</ul>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
