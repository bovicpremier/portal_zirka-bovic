import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { ScoreRing } from "../charts";
import { useSession, useWorkspace } from "../session";
import { FestiveBadge, seasonalGreeting } from "../season";
import { CountUp, DueChip, Empty, Icon, Loading, Modal, Priority, Stars, StatusTracker, fmtDate, relTime, trackState, useAction, useAsync } from "../ui";
import { SubmitWork } from "./JobDetail";
import { levelFor } from "./Performance";
import { TodayMini } from "./Growth";

function greeting() {
  const h = new Date().getHours();
  return seasonalGreeting(h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening");
}

const WORKABLE = ["assigned", "acknowledged", "in_progress", "revision_required", "overdue"];

/** The one thing to do next on a job, as a single obvious button. */
function NextAction({ job, onAck, onUpload }) {
  const s = job.status;
  const last = job.latest_submission;
  if (s === "under_review") return <span className="next waiting"><span className="pulse" />Waiting for your manager's review</span>;
  if (s === "approved" || s === "completed") return <span className="next done"><Icon name="check" size={15} />{s === "completed" ? "Completed" : "Approved"}</span>;
  if (!WORKABLE.includes(s)) return null;
  const needsAck = !job.acknowledged && ["new", "assigned"].includes(s);
  const label = s === "revision_required" ? "Upload fixed version" : last?.status === "rejected" ? "Upload a new version"
    : job.draft_approved ? "Upload final version" : "Upload my work";
  return (
    <div className="row wrap" style={{ gap: 8 }}>
      {needsAck && <button className="btn" onClick={onAck}><Icon name="check" />Acknowledge</button>}
      <button className="btn primary" onClick={onUpload}><Icon name="upload" />{label}</button>
    </div>
  );
}

function Feedback({ sub }) {
  if (!sub || !(sub.review_note || sub.rating)) return null;
  const tone = { approved: "ok", revision_requested: "warn", rejected: "bad" }[sub.status] || "info";
  const head = { approved: "Approved", revision_requested: "Changes requested", rejected: "Not approved" }[sub.status] || "Feedback";
  return (
    <div className={`feedback-box tone-${tone}`}>
      <div className="spread">
        <b className="small">{head} · v{sub.version}</b>
        <Stars value={sub.rating} />
      </div>
      {sub.review_note && <div className="prewrap" style={{ marginTop: 4 }}>{sub.review_note}</div>}
      <div className="small faint" style={{ marginTop: 4 }}>{sub.reviewed_by?.full_name} · {relTime(sub.reviewed_at)}</div>
    </div>
  );
}

function JobCard({ job, onAck, onUpload, i }) {
  const { cid } = useWorkspace();
  const done = ["approved", "completed"].includes(job.status);
  const { tone } = trackState(job);
  return (
    <article className={`job-card tone-${tone} ${done ? "is-done" : ""}`} style={{ "--i": i }}>
      <header className="spread" style={{ alignItems: "flex-start", gap: 12 }}>
        <div style={{ minWidth: 0 }}>
          <Link to={`/c/${cid}/jobs/${job.id}`} className="job-title">{job.title}</Link>
          <div className="cell-sub"><span className="mono">{job.reference}</span>{job.client && <> · {job.client.name}</>}{job.manager && <> · from {job.manager.full_name}</>}</div>
        </div>
        <div className="stack" style={{ gap: 6, alignItems: "flex-end" }}>
          <Priority value={job.priority} />
          <DueChip deadline={job.deadline} done={done} />
        </div>
      </header>
      <StatusTracker job={job} />
      <Feedback sub={job.latest_submission} />
      <footer className="spread" style={{ gap: 10 }}>
        <NextAction job={job} onAck={() => onAck(job)} onUpload={() => onUpload(job)} />
        <Link to={`/c/${cid}/jobs/${job.id}`} className="btn ghost sm">Open job<Icon name="right" size={14} /></Link>
      </footer>
    </article>
  );
}

export default function WorkerHome() {
  const { cid, company } = useWorkspace();
  const { user } = useSession();
  const nav = useNavigate();
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/dashboard/me`), [cid]);
  const [run] = useAction();
  const [uploading, setUploading] = useState(null);
  const [filter, setFilter] = useState("todo");
  if (loading || !data) return <Loading />;

  const c = data.counts;
  const perf = data.performance;
  const level = levelFor(perf.score);
  const ack = async (job) => { await run(() => api(`/companies/${cid}/jobs/${job.id}/acknowledge`, { method: "POST" }), "Thanks! Your manager can see you've got it."); reload(); };
  const jobs = data.my_jobs;
  const todo = jobs.filter((j) => WORKABLE.includes(j.status));
  const review = jobs.filter((j) => j.status === "under_review");
  const done = jobs.filter((j) => ["approved", "completed"].includes(j.status));
  const shown = { todo, review, done, all: jobs }[filter];
  const tabs = [["todo", "To do", todo.length], ["review", "In review", review.length], ["done", "Approved", done.length], ["all", "All", jobs.length]];

  return (
    <>
      <section className="hero enter">
        <div className="hero-main">
          <div className="eyebrow">{company.name} <FestiveBadge Icon={Icon} /></div>
          <h1>{greeting()}, {user.full_name.split(" ")[0]}</h1>
          <p>{todo.length ? `You have ${todo.length} job${todo.length > 1 ? "s" : ""} to work on${c.overdue ? `, ${c.overdue} overdue` : ""}.` : review.length ? "All caught up. Your work is with your manager for review." : "You're all caught up. Nice work!"}</p>
          <div className="hero-stats">
            <button className={filter === "todo" ? "on" : ""} onClick={() => setFilter("todo")}><b><CountUp value={todo.length} /></b><span>To do</span></button>
            <button className={filter === "review" ? "on" : ""} onClick={() => setFilter("review")}><b><CountUp value={review.length} /></b><span>In review</span></button>
            <button className={filter === "done" ? "on" : ""} onClick={() => setFilter("done")}><b><CountUp value={done.length} /></b><span>Approved</span></button>
            {c.overdue > 0 && <button className="bad" onClick={() => setFilter("todo")}><b><CountUp value={c.overdue} /></b><span>Overdue</span></button>}
          </div>
        </div>
        <Link to={`/c/${cid}/performance`} className={`hero-score ${perf.score == null ? "empty" : ""}`} title="See my performance">
          {perf.score == null ? <span className="hero-score-ico"><Icon name="chart" size={22} /></span> : <ScoreRing value={perf.score} />}
          <div><div className="level" style={{ "--lv": level.color }}>{level.label}</div><div className="small" style={{ opacity: .8 }}>{perf.avg_rating ? <><Stars value={perf.avg_rating} /> {perf.avg_rating}/5</> : "Your score appears after your first review"}</div></div>
        </Link>
      </section>

      <TodayMini cid={cid} onOpen={() => nav(`/c/${cid}/growth?tab=today`)} />

      <div className="grid g-main">
        <section>
          <div className="spread" style={{ marginBottom: 12 }}>
            <h2 className="section-h">My jobs</h2>
            <div className="seg">{tabs.map(([k, l, n]) => <button key={k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{l} <span className="faint">{n}</span></button>)}</div>
          </div>
          {shown.length === 0 ? (
            <div className="card"><Empty title={{ todo: "Nothing to do right now", review: "Nothing waiting for review", done: "No approved work in the last 2 weeks", all: "No jobs yet" }[filter]}>
              {filter === "todo" && "New jobs from your manager will appear here, and you'll get an email too."}
            </Empty></div>
          ) : (
            <div className="job-list">{shown.map((j, i) => <JobCard key={j.id} job={j} i={i} onAck={ack} onUpload={setUploading} />)}</div>
          )}
        </section>

        <aside className="stack" style={{ gap: 16 }}>
          <div className="card enter" style={{ "--i": 1 }}>
            <div className="card-head"><h3>How it works</h3></div>
            <ol className="howto">
              <li><b>Upload</b> your work on the job.</li>
              <li><b>Your manager reviews</b> it and leaves feedback with a rating.</li>
              <li><b>You get an email</b> straight away, and the feedback shows here.</li>
              <li>If changes are needed, <b>upload a fixed version</b>.</li>
            </ol>
          </div>
          <div className="card enter" style={{ "--i": 2 }}>
            <div className="card-head"><h3>Latest feedback</h3></div>
            {data.feedback.length === 0 ? <Empty title="No feedback yet" /> : (
              <ul className="list">{data.feedback.slice(0, 4).map((f, i) => (
                <li key={i} className="click" onClick={() => nav(`/c/${cid}/jobs/${f.job_id}`)}>
                  <div className="spread"><b className="small">{f.job_title}</b><Stars value={f.rating} size={12} /></div>
                  <div className="small muted prewrap" style={{ marginTop: 2 }}>“{f.note}”</div>
                  <div className="small faint">{f.reviewer?.full_name} · {relTime(f.at)}</div>
                </li>
              ))}</ul>
            )}
          </div>
          <div className="card enter" style={{ "--i": 3 }}>
            <div className="card-head"><h3>Coming up</h3></div>
            {data.upcoming_deadlines.length === 0 ? <Empty title="No upcoming deadlines" /> : (
              <ul className="list">{data.upcoming_deadlines.slice(0, 5).map((j) => (
                <li key={j.id} className="click spread" onClick={() => nav(`/c/${cid}/jobs/${j.id}`)}>
                  <div className="grow" style={{ minWidth: 0 }}><div className="cell-title" style={{ fontSize: 13 }}>{j.title}</div><div className="cell-sub">{fmtDate(j.deadline)}</div></div>
                  <DueChip deadline={j.deadline} />
                </li>
              ))}</ul>
            )}
          </div>
        </aside>
      </div>

      {uploading && (
        <Modal wide title={`Upload work · ${uploading.title}`} onClose={() => setUploading(null)}>
          {uploading.latest_submission?.review_note && uploading.status === "revision_required" && (
            <div className="alert warn" style={{ marginBottom: 12 }}><b>What to fix:</b> {uploading.latest_submission.review_note}</div>
          )}
          <SubmitWork bare job={uploading} onDone={() => { setUploading(null); reload(); }} />
        </Modal>
      )}
    </>
  );
}
