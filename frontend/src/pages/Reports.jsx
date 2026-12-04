import { useState } from "react";
import { api, download } from "../api";
import { useWorkspace } from "../session";
import { Avatar, Card, Empty, Field, Icon, JOB_STATUS, Loading, PageHead, Tabs, fmtDateTime, useAction, useAsync } from "../ui";

export default function Reports() {
  const { can } = useWorkspace();
  const [tab, setTab] = useState("export");
  const tabs = [{ value: "export", label: "Export reports" }];
  if (can("audit.view")) tabs.push({ value: "audit", label: "Audit log" });
  return (
    <>
      <PageHead title="Reports" sub="Download operational and performance reports, and review the audit trail." />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "export" ? <Export /> : <Audit />}
    </>
  );
}

function Export() {
  const { cid, company } = useWorkspace();
  const lookups = useAsync(() => Promise.all([api(`/companies/${cid}/departments`), api(`/companies/${cid}/members`), api(`/companies/${cid}/projects`)]), [cid]);
  const [f, setF] = useState({ department_id: "", employee_id: "", project_id: "", status: "", date_from: "", date_to: "" });
  const [period, setPeriod] = useState("month");
  const [run, busy] = useAction();
  if (lookups.loading) return <Loading />;
  const [depts, members, projects] = lookups.data;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  return (
    <div className="grid g-2">
      <Card title="Operations report" sub="Summary, department performance and the full job list">
        <div className="form-grid">
          <Field label="Department"><select className="select" value={f.department_id} onChange={set("department_id")}><option value="">All</option>{depts.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
          <Field label="Employee"><select className="select" value={f.employee_id} onChange={set("employee_id")}><option value="">All</option>{members.map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select></Field>
          <Field label="Project"><select className="select" value={f.project_id} onChange={set("project_id")}><option value="">All</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="Job status"><select className="select" value={f.status} onChange={set("status")}><option value="">Any</option>{Object.entries(JOB_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Created from"><input type="date" className="input" value={f.date_from} onChange={set("date_from")} /></Field>
          <Field label="Created to"><input type="date" className="input" value={f.date_to} onChange={set("date_to")} /></Field>
        </div>
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn primary" disabled={busy} onClick={() => run(() => download(`/companies/${cid}/reports/overview.pdf?${qs}`, `${company.slug}-overview.pdf`))}><Icon name="download" />Download PDF</button>
          <button className="btn" disabled={busy} onClick={() => run(() => download(`/companies/${cid}/reports/overview.xlsx?${qs}`, `${company.slug}-overview.xlsx`))}><Icon name="download" />Download Excel</button>
        </div>
      </Card>
      <Card title="Performance report" sub="Per-employee scores and metrics with the weights used">
        <Field label="Period"><select className="select" value={period} onChange={(e) => setPeriod(e.target.value)}><option value="week">This week</option><option value="month">This month</option><option value="last_30">Last 30 days</option><option value="quarter">Last 90 days</option><option value="">All time</option></select></Field>
        <div className="row" style={{ marginTop: 16 }}>
          <button className="btn primary" disabled={busy} onClick={() => run(() => download(`/companies/${cid}/reports/performance.pdf?period=${period}`, `${company.slug}-performance.pdf`))}><Icon name="download" />Download PDF</button>
          <button className="btn" disabled={busy} onClick={() => run(() => download(`/companies/${cid}/reports/performance.xlsx?period=${period}`, `${company.slug}-performance.xlsx`))}><Icon name="download" />Download Excel</button>
        </div>
      </Card>
    </div>
  );
}

export function AuditTable({ rows }) {
  if (!rows.length) return <Empty title="No audit entries" />;
  return (
    <div className="table-wrap"><table className="data">
      <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Details</th><th className="hide-sm">IP</th></tr></thead>
      <tbody>{rows.map((a) => (
        <tr key={a.id}>
          <td className="nowrap muted small">{fmtDateTime(a.created_at)}</td>
          <td><div className="row">{a.actor ? <><Avatar user={a.actor} />{a.actor.full_name}</> : <span className="faint">System</span>}</div></td>
          <td><span className="mono">{a.action}</span></td>
          <td className="small">{a.entity_type && <span className="tag">{a.entity_type}{a.entity_id ? ` #${a.entity_id}` : ""}</span>} {a.summary}</td>
          <td className="hide-sm mono faint">{a.ip_address || ""}</td>
        </tr>
      ))}</tbody>
    </table></div>
  );
}

function Audit() {
  const { cid } = useWorkspace();
  const [action, setAction] = useState("");
  const { data, loading } = useAsync(() => api(`/companies/${cid}/audit`, { params: { action, limit: 300 } }), [cid, action]);
  return (
    <>
      <div className="filters">
        <select className="select" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">All actions</option>
          {["auth", "job", "submission", "project", "member", "invitation", "file", "report", "company", "email_template"].map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>
      <Card flush>{loading ? <Loading /> : <AuditTable rows={data} />}</Card>
    </>
  );
}
