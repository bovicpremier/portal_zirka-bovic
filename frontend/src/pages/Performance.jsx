import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, download } from "../api";
import { HBars, ScoreRing, WeeklyBars } from "../charts";
import { useSession, useWorkspace } from "../session";
import { Avatar, Card, Empty, Field, Icon, Loading, Modal, PageHead, Segmented, Stars, fmtDate, pct, useAction, useAsync } from "../ui";

/** Plain-language band for a 0–100 score. */
export function levelFor(score) {
  if (score == null) return { label: "Getting started", color: "var(--text-3)", note: "Your score appears once your first work has been reviewed." };
  if (score >= 85) return { label: "Excellent", color: "var(--ok)", note: "Outstanding, reliable work. Keep it up!" };
  if (score >= 70) return { label: "Good", color: "var(--info)", note: "Solid, dependable work, with a little room to grow." };
  if (score >= 50) return { label: "Fair", color: "var(--warn)", note: "You're getting there. Focus on the tip below." };
  return { label: "Needs attention", color: "var(--bad)", note: "Let's turn this around. Start with the tip below." };
}

const TIPS = {
  on_time_delivery: "Submit before the deadline. If a deadline is at risk, tell your manager early in the job's discussion.",
  first_pass_approval: "Re-read the brief and check every required deliverable before you submit, so work is approved first time.",
  quality_rating: "Ask your manager what “great” looks like for this client and use their feedback on your next job.",
  completion_rate: "Avoid letting jobs go overdue. Acknowledge new jobs quickly and upload as soon as work is ready.",
};
const METRIC_NAMES = { on_time_delivery: "On-time delivery", first_pass_approval: "Approved first time", quality_rating: "Quality rating", completion_rate: "Completion" };

function PerformanceSummary({ data }) {
  const level = levelFor(data.score);
  const measured = data.breakdown.filter((b) => b.value != null);
  const weakest = measured.length ? measured.reduce((a, b) => (b.value < a.value ? b : a)) : null;
  if (!measured.length) return (
    <section className="perf-hero empty enter">
      <span className="hero-score-ico"><Icon name="chart" size={24} /></span>
      <div className="grow">
        <div className="level">No score yet</div>
        <p style={{ margin: "4px 0 0" }}>Your score appears once your first piece of work has been reviewed. Upload on time and act on feedback to start strong.</p>
      </div>
    </section>
  );
  return (
    <section className="perf-hero enter" style={{ "--lv": level.color }}>
      <ScoreRing value={data.score} />
      <div className="grow" style={{ minWidth: 220 }}>
        <div className="level">{level.label}</div>
        <p style={{ margin: "4px 0 10px" }}>{level.note}</p>
        <div className="perf-metrics">
          {data.breakdown.map((b, i) => (
            <div key={b.key} className="perf-metric" style={{ "--i": i }}>
              <div className="spread small"><span>{METRIC_NAMES[b.key]}</span><b>{b.value == null ? "—" : `${Math.round(b.value)}%`}</b></div>
              <div className="meter"><i style={{ width: `${b.value ?? 0}%` }} /></div>
            </div>
          ))}
        </div>
      </div>
      <div className="perf-side">
        <div className="small muted">Average rating</div>
        <div style={{ fontSize: 22, fontWeight: 650 }}>{data.avg_rating ? `${data.avg_rating} / 5` : "—"}</div>
        <Stars value={data.avg_rating} size={18} />
        {weakest && weakest.value < 90 && <div className="tip"><b>Tip to improve {METRIC_NAMES[weakest.key].toLowerCase()}:</b> {TIPS[weakest.key]}</div>}
      </div>
    </section>
  );
}

const PERIODS = [{ value: "week", label: "This week" }, { value: "month", label: "This month" }, { value: "quarter", label: "90 days" }, { value: "all", label: "All time" }];

export default function Performance() {
  const { userId } = useParams();
  const { can } = useWorkspace();
  const { user } = useSession();
  if (userId || !can("performance.view_all")) return <Individual userId={userId ? +userId : user.id} />;
  return <TeamPerformance />;
}

function TeamPerformance() {
  const { cid, company } = useWorkspace();
  const nav = useNavigate();
  const [period, setPeriod] = useState("month");
  const [run, busy] = useAction();
  const { user } = useSession();
  const { data, loading } = useAsync(() => api(`/companies/${cid}/performance/team`, { params: { period: period === "all" ? null : period } }), [cid, period]);
  const exp = (fmt) => run(() => download(`/companies/${cid}/reports/performance.${fmt}?period=${period === "all" ? "" : period}`, `${company.slug}-performance.${fmt}`));
  return (
    <>
      <PageHead title="Team performance" sub="Outcome-based scores: on-time delivery, first-pass approvals, manager ratings and completion — never login time.">
        <Segmented options={PERIODS} value={period} onChange={setPeriod} />
        <button className="btn" disabled={busy} onClick={() => exp("pdf")}><Icon name="download" />PDF</button>
        <button className="btn" disabled={busy} onClick={() => exp("xlsx")}><Icon name="download" />Excel</button>
        <Link className="btn ghost" to={`/c/${cid}/performance/${user.id}`}>My own</Link>
      </PageHead>
      {loading ? <Loading /> : (
        <>
          <div className="alert info" style={{ marginBottom: 14 }}>
            Score weights: {Object.entries(data.weights).map(([k, v]) => `${k.replace(/_/g, " ")} ${v}`).join(" · ")}. Metrics with no data in the period are left out and the remaining weights re-normalised. Adjust in Settings → Performance.
          </div>
          <Card flush>
            <div className="table-wrap"><table className="data">
              <thead><tr><th>Employee</th><th className="num">Score</th><th className="num">Assigned</th><th className="num">Done</th><th className="num">Pending</th><th className="num">Overdue</th><th className="num">On-time</th><th className="num">First-pass</th><th className="num">Rev./job</th><th className="num">Avg hrs</th><th className="num">Rating</th></tr></thead>
              <tbody>{data.items.map((r) => (
                <tr key={r.user.id} className="click" onClick={() => nav(`/c/${cid}/performance/${r.user.id}`)}>
                  <td><div className="row"><Avatar user={r.user} /><div><div className="cell-title">{r.user.full_name}</div><div className="cell-sub">{r.role_label}{r.department ? ` · ${r.department}` : ""}</div></div></div></td>
                  <td className="num"><b style={{ fontSize: 15 }}>{r.score ?? "—"}</b></td>
                  <td className="num">{r.total_assigned}</td><td className="num">{r.completed}</td><td className="num">{r.pending}</td>
                  <td className="num" style={{ color: r.overdue ? "var(--bad)" : undefined }}>{r.overdue}</td>
                  <td className="num">{pct(r.on_time_rate)}</td><td className="num">{pct(r.first_pass_approval_rate)}</td>
                  <td className="num">{r.revision_frequency ?? "—"}</td><td className="num">{r.avg_completion_hours ?? "—"}</td><td className="num">{r.avg_rating ?? "—"}</td>
                </tr>
              ))}</tbody>
            </table></div>
          </Card>
        </>
      )}
    </>
  );
}

function Individual({ userId }) {
  const { cid, can } = useWorkspace();
  const { user } = useSession();
  const [period, setPeriod] = useState("all");
  const [reviewing, setReviewing] = useState(false);
  const { data, loading, error, reload } = useAsync(() => api(`/companies/${cid}/performance/users/${userId}`, { params: { period: period === "all" ? null : period } }), [cid, userId, period]);
  if (loading) return <Loading />;
  if (error) return <Empty title="Not available">{error.message}</Empty>;
  const self = userId === user.id;
  return (
    <>
      {can("performance.view_all") && <div className="small" style={{ marginBottom: 8 }}><Link to={`/c/${cid}/performance`} className="muted">← Team performance</Link></div>}
      <PageHead eyebrow={data.role_label} title={self ? "My performance" : data.user.full_name} sub="How the score is calculated is shown below — every number links back to reviewed work.">
        <Segmented options={PERIODS} value={period} onChange={setPeriod} />
        {!self && can("performance.review") && <button className="btn primary" onClick={() => setReviewing(true)}><Icon name="edit" />Write review</button>}
      </PageHead>
      <PerformanceSummary data={data} />
      <div className="grid g-main" style={{ marginBottom: 16 }}>
        {data.breakdown.some((b) => b.value != null) && <Card title="Score breakdown">
          <div>
            <div>
              <table className="data" style={{ fontSize: 13 }}>
                <thead><tr><th>Metric</th><th className="num">Value</th><th className="num">Weight</th><th className="num">Points</th></tr></thead>
                <tbody>{data.breakdown.map((b) => (
                  <tr key={b.key} style={{ opacity: b.value == null ? 0.5 : 1 }}>
                    <td><div style={{ fontWeight: 600 }}>{b.key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())}</div><div className="cell-sub">{b.label}</div></td>
                    <td className="num">{b.value == null ? "no data" : `${b.value}`}</td><td className="num">{b.effective_weight}%</td><td className="num"><b>{b.contribution}</b></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </div>
        </Card>}
        <Card title="Workload">
          <HBars rows={[
            { label: "Assigned", value: data.total_assigned }, { label: "Completed", value: data.completed, color: "var(--ok)" },
            { label: "Pending", value: data.pending }, { label: "Overdue", value: data.overdue, color: "var(--bad)" },
          ]} />
          <hr className="sep" />
          <div className="grid g-2" style={{ gap: 10 }}>
            <div><div className="small muted">Avg. completion</div><b>{data.avg_completion_hours != null ? `${data.avg_completion_hours} h` : "—"}</b></div>
            <div><div className="small muted">Revisions per job</div><b>{data.revision_frequency ?? "—"}</b></div>
            <div><div className="small muted">Manager rating</div><b>{data.avg_rating ? `${data.avg_rating} / 5` : "—"}</b> <span className="small faint">({data.rating_count})</span></div>
            <div><div className="small muted">Projects contributed</div><b>{data.project_contributions}</b></div>
          </div>
        </Card>
      </div>
      <div className="grid g-2">
        <Card title="Weekly productivity" sub="Jobs approved per week, last 8 weeks"><WeeklyBars data={data.weekly_completed} dataKey="completed" name="Approved jobs" height={200} /></Card>
        <Card title="Performance reviews" flush>
          {data.reviews.length === 0 ? <Empty title="No reviews yet" /> : (
            <ul className="list">{data.reviews.map((r) => (
              <li key={r.id}>
                <div className="spread"><b>{fmtDate(r.period_start)} – {fmtDate(r.period_end)}</b><span className="pill info nodot">{r.rating} / 5</span></div>
                <div className="prewrap" style={{ margin: "6px 0" }}>{r.feedback}</div>
                {r.strengths && <div className="small"><span className="muted">Strengths:</span> {r.strengths}</div>}
                {r.improvements && <div className="small"><span className="muted">To improve:</span> {r.improvements}</div>}
                <div className="small faint" style={{ marginTop: 4 }}>{r.reviewer?.full_name} · {fmtDate(r.created_at)}</div>
              </li>
            ))}</ul>
          )}
        </Card>
      </div>
      {reviewing && <ReviewModal cid={cid} employee={data.user} onClose={() => setReviewing(false)} onSaved={() => { setReviewing(false); reload(); }} />}
    </>
  );
}

function ReviewModal({ cid, employee, onClose, onSaved }) {
  const today = new Date().toISOString().slice(0, 10);
  const monthStart = today.slice(0, 8) + "01";
  const [f, setF] = useState({ period_start: monthStart, period_end: today, rating: 4, strengths: "", improvements: "", feedback: "" });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title={`Review ${employee.full_name}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.feedback.length < 3} onClick={async () => { await run(() => api(`/companies/${cid}/performance/reviews`, { method: "POST", body: { ...f, employee_id: employee.id, rating: +f.rating } }), "Review saved — the employee has been notified"); onSaved(); }}>Save review</button></>}>
      <div className="form-grid">
        <Field label="Period start"><input type="date" className="input" value={f.period_start} onChange={set("period_start")} /></Field>
        <Field label="Period end"><input type="date" className="input" value={f.period_end} onChange={set("period_end")} /></Field>
        <Field label="Overall rating" className="full"><div className="seg">{[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} className={+f.rating === n ? "on" : ""} onClick={() => setF({ ...f, rating: n })}>{n}</button>)}</div></Field>
        <Field label="Feedback" className="full"><textarea className="textarea" value={f.feedback} onChange={set("feedback")} /></Field>
        <Field label="Strengths"><textarea className="textarea" style={{ minHeight: 64 }} value={f.strengths} onChange={set("strengths")} /></Field>
        <Field label="Areas to improve"><textarea className="textarea" style={{ minHeight: 64 }} value={f.improvements} onChange={set("improvements")} /></Field>
      </div>
    </Modal>
  );
}
