import { Fragment, useMemo, useState } from "react";
import { api, download } from "../api";
import { useWorkspace } from "../session";
import { Avatar, Card, CountUp, Empty, Field, Icon, JOB_STATUS, Loading, PageHead, Tabs, fmtDate, fmtDateTime, toDate, useAction, useAsync } from "../ui";

export default function Reports() {
  const { can } = useWorkspace();
  const [tab, setTab] = useState("export");
  const tabs = [{ value: "export", label: "Export reports" }];
  if (can("audit.view")) tabs.push({ value: "audit", label: "Audit log" });
  return (
    <>
      <PageHead eyebrow="Insights" title="Reports" sub="Download operational and performance reports, and review the audit trail." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <div className="swing-in" key={tab}>{tab === "export" ? <Export /> : <Audit />}</div>
    </>
  );
}

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function ranges() {
  const t = new Date();
  const y = t.getFullYear(), m = t.getMonth();
  return [
    { label: "This month", from: iso(new Date(y, m, 1)), to: iso(t) },
    { label: "Last month", from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) },
    { label: "Last 90 days", from: iso(new Date(y, m, t.getDate() - 89)), to: iso(t) },
    { label: "This year", from: iso(new Date(y, 0, 1)), to: iso(t) },
    { label: "All time", from: "", to: "" },
  ];
}
const PERIODS = [["week", "This week"], ["month", "This month"], ["last_30", "Last 30 days"], ["quarter", "Last 90 days"], ["", "All time"]];

function FormatButtons({ busy, onPdf, onXls }) {
  return (
    <div className="rc-foot">
      <button className="fmt-btn pdf" disabled={busy} onClick={onPdf}><span className="fb-ico">PDF</span><span><b>Download PDF</b><small>Ready to print or share</small></span></button>
      <button className="fmt-btn xls" disabled={busy} onClick={onXls}><span className="fb-ico">XLS</span><span><b>Download Excel</b><small>Sort and filter the data</small></span></button>
    </div>
  );
}

function Export() {
  const { cid, company } = useWorkspace();
  const lookups = useAsync(() => Promise.all([api(`/companies/${cid}/departments`), api(`/companies/${cid}/members`), api(`/companies/${cid}/projects`)]), [cid]);
  const [f, setF] = useState({ department_id: "", employee_id: "", project_id: "", status: "", date_from: "", date_to: "" });
  const [period, setPeriod] = useState("month");
  const [run, busy] = useAction();
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const preview = useAsync(() => api(`/companies/${cid}/overview`, { params: f }), [cid, qs]);
  const quick = useMemo(ranges, []);
  if (lookups.loading) return <Loading />;
  const [depts, members, projects] = lookups.data;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const p = preview.data;
  const total = p ? Object.values(p.by_status || {}).reduce((a, b) => a + b, 0) : 0;
  return (
    <div className="report-grid">
      <section className="rcard flip-in" data-tilt="3" style={{ "--i": 0 }}>
        <div className="rc-head">
          <span className="rc-icon z2"><Icon name="report" size={24} /></span>
          <div className="z1">
            <h3>Operations report</h3>
            <p>How work is moving: totals, department performance and every job.</p>
            <div className="rc-includes">{["Summary", "By department", "By status", "Full job list"].map((x) => <span key={x} className="chip-tag brand">{x}</span>)}</div>
          </div>
        </div>
        <div className="rc-body">
          <div className="field">
            <span>Date range (jobs created)</span>
            <div className="chips">
              {quick.map((r) => <button key={r.label} type="button" className={`chip ${f.date_from === r.from && f.date_to === r.to ? "on" : ""}`} onClick={() => setF({ ...f, date_from: r.from, date_to: r.to })}>{r.label}</button>)}
            </div>
          </div>
          <div className="form-grid">
            <Field label="From"><input type="date" className="input" value={f.date_from} onChange={set("date_from")} /></Field>
            <Field label="To"><input type="date" className="input" value={f.date_to} onChange={set("date_to")} /></Field>
            <Field label="Department"><select className="select" value={f.department_id} onChange={set("department_id")}><option value="">All departments</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
            <Field label="Employee"><select className="select" value={f.employee_id} onChange={set("employee_id")}><option value="">Everyone</option>{members.map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select></Field>
            <Field label="Project"><select className="select" value={f.project_id} onChange={set("project_id")}><option value="">All projects</option>{projects.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
            <Field label="Job status"><select className="select" value={f.status} onChange={set("status")}><option value="">Any status</option>{Object.entries(JOB_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          </div>
          <div className="field">
            <span>Preview of what's in the report</span>
            <div className={`rc-preview ${preview.loading ? "loading" : ""}`}>
              <div><b>{p ? <CountUp value={total} /> : "–"}</b><span>Jobs</span></div>
              <div><b>{p ? <CountUp value={p.active_jobs} /> : "–"}</b><span>Active</span></div>
              <div><b>{p ? <CountUp value={p.completed_jobs} /> : "–"}</b><span>Completed</span></div>
              <div className={p?.overdue ? "bad" : ""}><b>{p ? <CountUp value={p.overdue} /> : "–"}</b><span>Overdue</span></div>
            </div>
          </div>
        </div>
        <FormatButtons busy={busy}
          onPdf={() => run(() => download(`/companies/${cid}/reports/overview.pdf?${qs}`, `${company.slug}-overview.pdf`), "Report downloaded")}
          onXls={() => run(() => download(`/companies/${cid}/reports/overview.xlsx?${qs}`, `${company.slug}-overview.xlsx`), "Report downloaded")} />
      </section>

      <section className="rcard flip-in" data-tilt="3" style={{ "--i": 1 }}>
        <div className="rc-head">
          <span className="rc-icon alt z2"><Icon name="chart" size={24} /></span>
          <div className="z1">
            <h3>Performance report</h3>
            <p>Each person's score and the numbers behind it, with the weights used.</p>
            <div className="rc-includes">{["Scores", "On-time rate", "Quality ratings", "Revisions"].map((x) => <span key={x} className="chip-tag brand">{x}</span>)}</div>
          </div>
        </div>
        <div className="rc-body">
          <div className="field">
            <span>Period</span>
            <div className="chips">{PERIODS.map(([v, l]) => <button key={l} type="button" className={`chip ${period === v ? "on" : ""}`} onClick={() => setPeriod(v)}>{l}</button>)}</div>
          </div>
          <div className="jd-block" style={{ fontSize: 13, color: "var(--text-2)" }}>
            <div className="jd-block-title"><Icon name="users" size={15} />Who's included</div>
            Everyone active in {company.name}{members.length ? ` (${members.length} ${members.length === 1 ? "person" : "people"})` : ""}. Scores use the weights set in Settings.
          </div>
        </div>
        <FormatButtons busy={busy}
          onPdf={() => run(() => download(`/companies/${cid}/reports/performance.pdf?period=${period}`, `${company.slug}-performance.pdf`), "Report downloaded")}
          onXls={() => run(() => download(`/companies/${cid}/reports/performance.xlsx?period=${period}`, `${company.slug}-performance.xlsx`), "Report downloaded")} />
      </section>
    </div>
  );
}

export function AuditTable({ rows }) {
  if (!rows.length) return <Empty title="No audit entries" />;
  return (
    <div className="table-wrap"><table className="data">
      <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Details</th><th className="hide-sm">IP</th></tr></thead>
      <tbody>{rows.map((a, i) => {
        const day = fmtDate(a.created_at);
        const newDay = i === 0 || fmtDate(rows[i - 1].created_at) !== day;
        return (
        <Fragment key={a.id}>
        {newDay && <tr className="day-row"><td colSpan={5}>{day}</td></tr>}
        <tr>
          <td className="nowrap muted small">{toDate(a.created_at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</td>
          <td><div className="row">{a.actor ? <><Avatar user={a.actor} />{a.actor.full_name}</> : <span className="faint">System</span>}</div></td>
          <td><span className={`act-tag a-${a.action.split(".")[0]}`}>{a.action}</span></td>
          <td className="small">{a.entity_type && <span className="tag">{a.entity_type}{a.entity_id ? ` #${a.entity_id}` : ""}</span>} {a.summary}</td>
          <td className="hide-sm mono faint">{a.ip_address || ""}</td>
        </tr>
        </Fragment>
        );
      })}</tbody>
    </table></div>
  );
}

const AUDIT_KINDS = [["", "Everything"], ["auth", "Sign-ins"], ["job", "Jobs"], ["submission", "Submissions"], ["member", "Members"], ["invitation", "Invitations"], ["file", "Files"], ["report", "Reports"], ["project", "Projects"], ["company", "Workspace"]];
function Audit() {
  const { cid } = useWorkspace();
  const [action, setAction] = useState("");
  const [q, setQ] = useState("");
  const { data, loading } = useAsync(() => api(`/companies/${cid}/audit`, { params: { action, limit: 300 } }), [cid, action]);
  const needle = q.trim().toLowerCase();
  const rows = (data || []).filter((a) => !needle || `${a.action} ${a.summary || ""} ${a.actor?.full_name || ""} ${a.ip_address || ""}`.toLowerCase().includes(needle));
  return (
    <>
      <div className="toolbar">
        <div className="input-icon"><Icon name="search" size={15} /><input className="input" placeholder="Search who, what or IP…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="grow" />
        {data && <span className="count-note">{rows.length} entr{rows.length === 1 ? "y" : "ies"}</span>}
      </div>
      <div className="audit-filters" style={{ marginBottom: 14 }}>
        {AUDIT_KINDS.map(([v, l]) => <button key={l} className={`chip ${action === v ? "on" : ""}`} onClick={() => setAction(v)}>{l}</button>)}
      </div>
      <Card flush>{loading ? <Loading /> : <AuditTable rows={rows} />}</Card>
    </>
  );
}
