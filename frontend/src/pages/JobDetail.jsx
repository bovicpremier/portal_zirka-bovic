import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, download, upload } from "../api";
import { useSession, useWorkspace } from "../session";
import {
  Avatar, AvatarStack, Card, DueChip, Empty, Field, FileChip, Icon, JOB_STATUS, JOB_TYPES, Loading, Modal, PageHead, Priority, StatusPill, StatusTracker, SUB_STATUS,
  fmtBytes, fmtDate, fmtDateTime, relTime, titleCase, useAction, useAsync,
  LoadError, celebrate,
} from "../ui";
import { JobForm } from "./Jobs";

const VIDEO_STEPS = [
  ["assigned", "Assigned"], ["in_progress", "Editing"], ["draft", "Draft review"], ["final", "Final review"], ["approved", "Approved"], ["completed", "Cleared to publish"],
];
const STD_STEPS = [["assigned", "Assigned"], ["in_progress", "In progress"], ["under_review", "Review"], ["approved", "Approved"], ["completed", "Completed"]];

function Workflow({ job }) {
  const publishable = job.requires_publish_authorization;
  const steps = publishable ? VIDEO_STEPS : STD_STEPS;
  const latest = job.submissions[0];
  const draftApproved = job.submissions.some((s) => s.stage === "draft" && s.status === "approved");
  let idx = 0;
  const s = job.status;
  if (s === "cancelled") return null;
  if (publishable) {
    if (["new", "assigned", "acknowledged"].includes(s)) idx = 0;
    else if (s === "under_review") idx = latest?.stage === "final" ? 3 : 2;
    else if (["in_progress", "revision_required", "overdue"].includes(s)) idx = draftApproved ? 3 : 1;
    else if (s === "approved") idx = 4;
    else if (s === "completed") idx = 6;
  } else {
    idx = { new: 0, assigned: 0, acknowledged: 0, in_progress: 1, revision_required: 1, overdue: 1, under_review: 2, approved: 3, completed: 5 }[s] ?? 0;
  }
  const n = steps.length;
  const fill = Math.min(100, (Math.min(idx, n - 1) / (n - 1)) * 100);
  const tone = s === "revision_required" ? "warn" : s === "overdue" ? "bad" : "info";
  return (
    <div className={`tracker jd-flow tone-${tone}`} role="img" aria-label={`Workflow: step ${Math.min(idx + 1, n)} of ${n}`}>
      <div className="tracker-line" style={{ left: `${50 / n}%`, right: `${50 / n}%` }}><i style={{ width: `${fill}%` }} /></div>
      <ol style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
        {steps.map(([k, label], i) => {
          const done = i < idx;
          return (
            <li key={k} className={done ? "done" : i === idx ? "now" : ""}>
              <span className="dot">{done ? <Icon name="check" size={11} /> : i === idx ? null : <small>{i + 1}</small>}</span>
              <span className="t">{label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Upload form. Used on the job page and, with `bare`, inside the dashboard's upload dialog. */
export function SubmitWork({ job, onDone, bare = false }) {
  const { cid } = useWorkspace();
  const draftApproved = job.draft_approved ?? (job.submissions || []).some((s) => s.stage === "draft" && s.status === "approved");
  const [stage, setStage] = useState(job.allows_drafts && !draftApproved ? "draft" : "final");
  const [desc, setDesc] = useState("");
  const [links, setLinks] = useState("");
  const [files, setFiles] = useState([]);
  const [progress, setProgress] = useState(null);
  const [err, setErr] = useState("");
  const [over, setOver] = useState(false);
  const input = useRef();
  const isVideo = job.job_type === "video";
  const isWeb = job.job_type === "web_development";

  const submit = async () => {
    setErr("");
    const linkList = links.split(/\s+/).map((s) => s.trim()).filter(Boolean);
    if (!files.length && !linkList.length) return setErr("Attach at least one file or link.");
    if (isVideo && !files.some((f) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|mkv|webm|avi)$/i.test(f.name))) return setErr("Upload the video file itself — video jobs can't be approved from a link.");
    const form = new FormData();
    form.append("description", desc);
    form.append("stage", stage);
    form.append("links", JSON.stringify(linkList));
    files.forEach((f) => form.append("files", f));
    setProgress(0);
    try {
      await upload(`/companies/${cid}/jobs/${job.id}/submissions`, form, setProgress);
      celebrate(stage === "draft" ? "Draft submitted" : "Work submitted", "Your manager has been notified and will review it soon.");
      onDone();
    } catch (e) { setErr(e.message); setProgress(null); }
  };

  const body = (
      <div className="stack">
        {err && <div className="alert">{err}</div>}
        {job.allows_drafts && (
          <div className="row">
            <span className="small muted">This is a</span>
            <div className="seg">
              <button className={stage === "draft" ? "on" : ""} onClick={() => setStage("draft")}>Draft for review</button>
              <button className={stage === "final" ? "on" : ""} onClick={() => setStage("final")}>Final version</button>
            </div>
          </div>
        )}
        <div className={`dropzone ${over ? "over" : ""}`} onClick={() => input.current.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); setFiles([...files, ...e.dataTransfer.files]); }} role="button" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && input.current.click()}>
          <Icon name="upload" size={22} /><div style={{ fontWeight: 600, marginTop: 6 }}>Drop files here or click to browse</div>
          <div className="small faint">Videos, images, documents, PDFs, ZIP / source archives</div>
          <input ref={input} type="file" multiple hidden onChange={(e) => setFiles([...files, ...e.target.files])} />
        </div>
        {files.length > 0 && (
          <div className="stack" style={{ gap: 6 }}>
            {files.map((f, i) => <div key={i} className="file"><span className="ico">{f.name.split(".").pop().slice(0, 4)}</span><div className="grow small"><b>{f.name}</b> <span className="faint">{fmtBytes(f.size)}</span></div><button className="btn sm ghost" onClick={() => setFiles(files.filter((_, j) => j !== i))} aria-label="Remove"><Icon name="x" /></button></div>)}
          </div>
        )}
        <Field label={isWeb ? "Staging / preview links" : "Links (optional)"} help="One per line — e.g. staging site, Figma, published post">
          <textarea className="textarea" style={{ minHeight: 56 }} value={links} onChange={(e) => setLinks(e.target.value)} placeholder="https://" />
        </Field>
        <Field label="Notes for the reviewer"><textarea className="textarea" style={{ minHeight: 70 }} value={desc} onChange={(e) => setDesc(e.target.value)} placeholder={isWeb ? "What changed, what to test, known issues…" : "What's included, anything to look out for…"} /></Field>
        {progress != null && <div><div className="upload-bar"><i style={{ width: `${progress}%` }} /></div><div className="small faint" style={{ marginTop: 4 }}>Uploading… {progress}%</div></div>}
        <div className="row"><div className="grow" /><button className="btn primary" disabled={progress != null} onClick={submit}><Icon name="send" />Submit {stage === "draft" ? "draft" : "for approval"}</button></div>
      </div>
  );
  if (bare) return body;
  return (
    <Card title="Submit work" sub={isVideo ? "Upload your cut — it is reviewed in the portal before it can be published." : "Your manager is notified as soon as you submit."}>
      {body}
    </Card>
  );
}

function ReviewBox({ sub, onDone }) {
  const { cid } = useWorkspace();
  const [run, busy] = useAction();
  const [note, setNote] = useState("");
  const [rating, setRating] = useState(0);
  const decide = (decision) => run(() => api(`/companies/${cid}/submissions/${sub.id}/review`, { method: "POST", body: { decision, note: note || null, rating: rating || null } }),
    { approve: "Submission approved", revise: "Revision requested", reject: "Submission rejected" }[decision]).then(() => {
      if (decision === "approve") celebrate("Approved", `${sub.submitted_by?.full_name?.split(" ")[0] || "They"} will get an email with your feedback.`);
      onDone();
    }).catch(() => {});
  return (
    <div className="stack" style={{ gap: 10, paddingTop: 10, borderTop: "1px solid var(--line)" }}>
      <Field label="Feedback" help="Required when requesting revisions or rejecting. The worker sees it on their dashboard and gets it by email, with your rating.">
        <textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Be specific: timestamps, sections, what to change…" />
      </Field>
      <div className="row wrap">
        <span className="small muted">Quality rating</span>
        <span className="star-input" role="radiogroup" aria-label="Quality rating">
          {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" role="radio" aria-checked={rating === n} className={rating >= n ? "on" : ""} onClick={() => setRating(rating === n ? 0 : n)} aria-label={`${n} of 5`}>★</button>)}
        </span>
        <div className="grow" />
        <button className="btn danger" disabled={busy} onClick={() => decide("reject")}>Reject</button>
        <button className="btn" disabled={busy} onClick={() => decide("revise")}><Icon name="edit" />Request revisions</button>
        <button className="btn success" disabled={busy} onClick={() => decide("approve")}><Icon name="check" />Approve {sub.stage === "draft" ? "draft" : ""}</button>
      </div>
    </div>
  );
}

function PreviewModal({ file, onClose }) {
  const { cid, protection } = useWorkspace();
  const locked = !!protection?.block_downloads;
  const [url, setUrl] = useState(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    let u;
    download(`/companies/${cid}/files/${file.id}/download`, file.filename, { inline: true }).then((x) => { u = x; setUrl(x); }).catch((e) => setErr(e.message));
    return () => u && URL.revokeObjectURL(u);
  }, [cid, file]);
  const t = file.content_type || "";
  const noSave = locked ? { onContextMenu: (e) => e.preventDefault(), draggable: false } : {};
  return (
    <Modal wide title={file.filename} onClose={onClose}>
      {err ? <div className="alert">{err}</div> : !url ? <Loading /> :
        t.startsWith("video/") ? <video className="preview-media" src={url} controls autoPlay style={{ width: "100%" }} {...(locked ? { controlsList: "nodownload noremoteplayback", disablePictureInPicture: true } : {})} {...noSave} /> :
        t.startsWith("image/") ? <img className="preview-media" src={url} alt={file.filename} style={{ margin: "0 auto", background: "transparent" }} {...noSave} /> :
        t === "application/pdf" ? <iframe title={file.filename} src={locked ? `${url}#toolbar=0` : url} style={{ width: "100%", height: "70vh", border: 0 }} /> :
        <Empty title="No preview available">Download the file to open it.</Empty>}
    </Modal>
  );
}

const TYPE_ICON = { general: "layers", video: "play", social_media: "megaphone", web_development: "globe", administrative: "file" };

/** Small "⋯" button that opens a menu of less common actions. */
function MoreMenu({ label, children }) {
  const [open, setOpen] = useState(false);
  const ref = useRef();
  useEffect(() => {
    if (!open) return;
    const off = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="more-menu" ref={ref}>
      <button className={`btn icon-only ${open ? "on" : ""}`} aria-haspopup="menu" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen(!open)}>
        <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.8" fill="currentColor" /><circle cx="12" cy="12" r="1.8" fill="currentColor" /><circle cx="19" cy="12" r="1.8" fill="currentColor" /></svg>
      </button>
      {open && <div className="menu-pop" role="menu" onClick={() => setOpen(false)}>{children}</div>}
    </div>
  );
}

const previewable = (f) => /^(video|image)\//.test(f.content_type) || f.content_type === "application/pdf";

export default function JobDetail() {
  const { jobId } = useParams();
  const { cid, tick, can } = useWorkspace();
  const me = useSession()?.user;
  const { data: job, loading, error, reload } = useAsync(() => api(`/companies/${cid}/jobs/${jobId}`), [cid, jobId]);
  const comments = useAsync(() => api(`/companies/${cid}/jobs/${jobId}/comments`), [cid, jobId]);
  const [run, busy] = useAction();
  const [editing, setEditing] = useState(false);
  const [preview, setPreview] = useState(null);
  const [comment, setComment] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [pubUrl, setPubUrl] = useState("");
  const [confirm, setConfirm] = useState(null);
  useEffect(() => { if (tick) { reload(); comments.reload(); } }, [tick]); // eslint-disable-line

  if (loading) return <Loading />;
  if (error) return <LoadError error={error} />;
  const a = job.actions;
  const dl = (f) => run(() => download(`/companies/${cid}/files/${f.id}/download`, f.filename));
  const act = (path, body, msg) => run(() => api(`/companies/${cid}/jobs/${job.id}/${path}`, { method: "POST", body: body || {} }), msg).then(() => { reload(); comments.reload(); }).catch(() => {});
  const refreshAll = () => { reload(); comments.reload(); };
  const subs = showAll ? job.submissions : job.submissions.slice(0, 3);
  const deliverables = (job.deliverables || "").split(/\n+/).map((x) => x.replace(/^[-•*\d.)\s]+/, "").trim()).filter(Boolean);

  const uploadResources = async (e) => {
    const form = new FormData();
    [...e.target.files].forEach((f) => form.append("files", f));
    await run(() => api(`/companies/${cid}/jobs/${job.id}/resources`, { method: "POST", form }), "Files uploaded");
    reload();
  };

  return (
    <>
      <section className={`jd-hero s-${job.status}`}>
        <div className="jd-crumbs">
          <Link to={`/c/${cid}/jobs`} className="jd-back"><Icon name="left" size={15} />Jobs</Link>
          <span className="jd-ref">{job.reference}</span>
          <span className="jd-type"><Icon name={TYPE_ICON[job.job_type] || "layers"} size={13} />{JOB_TYPES[job.job_type]}</span>
          <StatusPill status={job.status} />
        </div>
        <div className="jd-title-row">
          <h1>{job.title}</h1>
          <div className="jd-actions">
            {a.acknowledge && <button className="btn" disabled={busy} onClick={() => act("acknowledge", null, "Acknowledged")}><Icon name="check" />Acknowledge</button>}
            {a.start && job.status !== "in_progress" && <button className="btn primary" disabled={busy} onClick={() => act("start", {}, "Marked in progress")}><Icon name="play" />Start work</button>}
            {a.authorize_publish && <button className="btn success" disabled={busy} onClick={() => setConfirm("publish")}><Icon name="globe" />Authorise publishing</button>}
            {a.complete && <button className="btn success" disabled={busy} onClick={() => act("complete", {}, "Job completed")}><Icon name="check" />Mark completed</button>}
            {a.edit && <button className="btn" onClick={() => setEditing(true)}><Icon name="edit" />Edit</button>}
            {a.cancel && (
              <MoreMenu label="More actions">
                <button role="menuitem" className="danger" onClick={() => setConfirm("cancel")}><Icon name="ban" size={15} />Cancel job…</button>
              </MoreMenu>
            )}
          </div>
        </div>
        <div className="jd-meta">
          <div><span>Priority</span><Priority value={job.priority} /></div>
          <div><span>Deadline</span><b>{job.deadline ? fmtDateTime(job.deadline) : "None"}</b>{job.deadline && !["approved", "completed", "cancelled"].includes(job.status) && <DueChip deadline={job.deadline} />}</div>
          <div><span>Assigned to</span>{job.assignees.length ? <span className="row" style={{ gap: 8 }}><AvatarStack users={job.assignees} max={4} /><b className="ellipsis">{job.assignees.length === 1 ? job.assignees[0].full_name : `${job.assignees.length} people`}</b></span> : <b className="faint">Nobody yet</b>}</div>
          <div><span>Reviewer</span>{job.manager ? <span className="row" style={{ gap: 8 }}><Avatar user={job.manager} /><b className="ellipsis">{job.manager.full_name}</b></span> : <b>—</b>}</div>
        </div>
        {job.status === "cancelled" ? <div className="alert" style={{ marginTop: 16 }}><Icon name="ban" />This job was cancelled. Nobody can submit work to it.</div>
          : <div className="jd-progress">{can("jobs.review") ? <Workflow job={job} /> : <StatusTracker job={{ ...job, latest_submission: job.submissions[0] }} />}</div>}
      </section>

      {job.publish_authorized_at && (
        <div className="alert ok" style={{ marginBottom: 16 }}>
          <b>Cleared for publishing</b> on {fmtDateTime(job.publish_authorized_at)}.{" "}
          {job.published_url ? <>Published at <a href={job.published_url} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>{job.published_url}</a></> : a.record_published_url && (
            <span className="row" style={{ display: "inline-flex", marginLeft: 8 }}>
              <input className="input" style={{ height: 30, width: 280 }} placeholder="Paste the live post / video URL" value={pubUrl} onChange={(e) => setPubUrl(e.target.value)} />
              <button className="btn sm" onClick={() => act("published-url", { published_url: pubUrl }, "Published link saved")}>Save</button>
            </span>
          )}
        </div>
      )}

      <div className="grid g-main jd-grid">
        <div className="stack" style={{ gap: 16 }}>
          <Card title="Brief" className="jd-brief">
            <div className="stack" style={{ gap: 16 }}>
              {job.description ? <div className="prewrap jd-desc">{job.description}</div> : <span className="faint">No description was added.</span>}
              {job.deliverables && (
                <div className="jd-block">
                  <div className="jd-block-title"><Icon name="checks" size={15} />Required deliverables</div>
                  {deliverables.length > 1
                    ? <ul className="jd-deliv">{deliverables.map((d, i) => <li key={i}><Icon name="check" size={13} />{d}</li>)}</ul>
                    : <div className="prewrap">{job.deliverables}</div>}
                </div>
              )}
              {job.special_instructions && (
                <div className="jd-block warn">
                  <div className="jd-block-title"><Icon name="alert" size={15} />Special instructions</div>
                  <div className="prewrap">{job.special_instructions}</div>
                </div>
              )}
              {job.platforms.length > 0 && <div className="row wrap"><span className="small muted">Platforms</span>{job.platforms.map((p) => <span key={p} className="tag">{p}</span>)}</div>}
            </div>
          </Card>

          <Card title="Resources & footage" sub={job.resources.length ? `${job.resources.length} file${job.resources.length === 1 ? "" : "s"}` : "Brief, footage and references"} actions={a.upload_resources && <label className="btn sm"><Icon name="upload" />Upload<input type="file" multiple hidden onChange={uploadResources} /></label>}>
            {job.resources.length === 0 ? <div className="jd-empty"><Icon name="folder" size={18} /><span>No files attached yet.{a.upload_resources ? " Use Upload to add a brief, footage or references." : ""}</span></div> : (
              <div className="stack" style={{ gap: 6 }}>{job.resources.map((f) => <FileChip key={f.id} file={f} onOpen={() => dl(f)} onPreview={previewable(f) ? () => setPreview(f) : null} />)}</div>
            )}
          </Card>

          {a.submit && <SubmitWork job={job} onDone={refreshAll} />}

          <Card title="Submissions" sub="Every version is kept" actions={job.submissions.length > 3 && <button className="btn sm ghost" onClick={() => setShowAll(!showAll)}>{showAll ? "Show latest" : `Show all ${job.submissions.length}`}</button>}>
            {job.submissions.length === 0 ? <Empty title="No submissions yet" /> : subs.map((s, i) => (
              <div key={s.id} className={`version ${i === 0 ? "current" : ""}`}>
                <div className="version-head">
                  <b>Version {s.version}</b><span className="tag">{s.stage}</span><StatusPill status={s.status} map={SUB_STATUS} />
                  <div className="grow" />
                  <Avatar user={s.submitted_by} /><span className="small muted">{s.submitted_by?.full_name} · {fmtDateTime(s.created_at)}</span>
                </div>
                <div className="version-body">
                  {s.description && <div className="prewrap">{s.description}</div>}
                  {s.links.map((l) => <a key={l} href={l} target="_blank" rel="noreferrer noopener" className="row small" style={{ color: "var(--info)" }}><Icon name="link" size={14} />{l}</a>)}
                  {s.files.map((f) => <FileChip key={f.id} file={f} onOpen={() => dl(f)} onPreview={previewable(f) ? () => setPreview(f) : null} />)}
                  {s.review_note && <div className="comment feedback" style={{ padding: 0, border: 0 }}><div className="grow"><div className="small muted">{s.reviewed_by?.full_name} · {fmtDateTime(s.reviewed_at)}{s.rating ? ` · rated ${s.rating}/5` : ""}</div><div className="bubble prewrap">{s.review_note}</div></div></div>}
                  {i === 0 && a.review && <ReviewBox sub={s} onDone={refreshAll} />}
                </div>
              </div>
            ))}
          </Card>

          <Card title="Discussion" sub="Comments are visible to the assignees and the manager">
            {(comments.data || []).length === 0 ? <div className="jd-empty"><Icon name="chat" size={18} /><span>No comments yet. Ask a question or leave a note for the team.</span></div> : comments.data.map((c) => (
              <div key={c.id} className={`comment chat ${c.kind === "revision_feedback" ? "feedback" : ""} ${c.author?.id === me?.id ? "mine" : ""}`}>
                <Avatar user={c.author} />
                <div className="grow">
                  <div className="small"><b>{c.author?.full_name}</b> <span className="faint">{relTime(c.created_at)}</span>{c.kind === "revision_feedback" && <span className="pill warn nodot" style={{ marginLeft: 6 }}>Revision feedback</span>}</div>
                  {c.kind === "revision_feedback" ? <div className="bubble body">{c.body}</div> : <div className="body">{c.body}</div>}
                </div>
              </div>
            ))}
            <form className="row jd-compose" style={{ alignItems: "flex-end" }} onSubmit={async (e) => { e.preventDefault(); if (!comment.trim()) return; await run(() => api(`/companies/${cid}/jobs/${job.id}/comments`, { method: "POST", body: { body: comment } })); setComment(""); comments.reload(); }}>
              <textarea className="textarea grow" style={{ minHeight: 44 }} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Write a comment…" onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.currentTarget.form.requestSubmit(); }} />
              <button className="btn primary" disabled={busy || !comment.trim()}><Icon name="send" />Send</button>
            </form>
          </Card>
        </div>

        <div className="stack" style={{ gap: 16 }}>
          <Card title="Details" className="jd-details">
            <dl className="jd-dl">
              <div><dt><Icon name="calendar" size={15} />Start date</dt><dd>{fmtDate(job.start_date)}</dd></div>
              <div><dt><Icon name="clock" size={15} />Estimated</dt><dd>{job.estimated_hours != null ? `${job.estimated_hours} hrs` : "—"}</dd></div>
              <div><dt><Icon name="folder" size={15} />Project</dt><dd>{job.project ? <Link to={`/c/${cid}/projects/${job.project.id}`} className="jd-link">{job.project.name}</Link> : "—"}</dd></div>
              <div><dt><Icon name="briefcase" size={15} />Client</dt><dd>{job.client?.name || "—"}</dd></div>
              <div><dt><Icon name="users" size={15} />Department</dt><dd>{job.department?.name || "—"}</dd></div>
              <div><dt><Icon name="plus" size={15} />Created</dt><dd>{fmtDateTime(job.created_at)}</dd></div>
            </dl>
          </Card>
          <Card title="Assignees" flush>
            {job.assignees.length === 0 ? <Empty title="Unassigned" /> : (
              <ul className="list">{job.assignees.map((u) => (
                <li key={u.id} className="row"><Avatar user={u} /><div className="grow"><div style={{ fontWeight: 600 }}>{u.full_name}</div><div className="small faint">{u.acknowledged_at ? `Acknowledged ${relTime(u.acknowledged_at)}` : "Not yet acknowledged"}</div></div>{u.acknowledged_at ? <span className="pill ok">Seen</span> : <span className="pill">Pending</span>}</li>
              ))}</ul>
            )}
          </Card>
          <Card title="Activity">
            <ul className="timeline">
              {[...job.history].reverse().map((h, i) => (
                <li key={i} className={i === 0 ? "hi" : ""}>
                  <div className="small"><b>{JOB_STATUS[h.to]?.[0] || titleCase(h.to)}</b>{h.actor && <span className="muted"> · {h.actor.full_name}</span>}</div>
                  {h.note && <div className="small muted">{h.note}</div>}
                  <div className="small faint">{fmtDateTime(h.at)}</div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      {editing && <JobForm job={job} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); reload(); }} />}
      {preview && <PreviewModal file={preview} onClose={() => setPreview(null)} />}
      {confirm && <ConfirmModal kind={confirm} job={job} onClose={() => setConfirm(null)} onConfirm={(note) => { setConfirm(null); act(confirm === "publish" ? "authorize-publish" : "cancel", { note }, confirm === "publish" ? "Publishing authorised" : "Job cancelled"); }} />}
    </>
  );
}

function ConfirmModal({ kind, job, onClose, onConfirm }) {
  const [note, setNote] = useState("");
  const pub = kind === "publish";
  const final = job.submissions.find((s) => s.stage === "final" && s.status === "approved");
  return (
    <Modal title={pub ? "Authorise publishing" : "Cancel this job?"} icon={pub ? "globe" : "ban"} className={pub ? "" : "modal-danger"}
      sub={pub ? "Final sign-off before it goes live." : `${job.reference} · ${job.title}`} onClose={onClose}
      footer={<><button className="btn" autoFocus onClick={onClose}>{pub ? "Not yet" : "Keep job"}</button><button className={`btn ${pub ? "success" : "danger solid"}`} onClick={() => onConfirm(note || null)}><Icon name={pub ? "check" : "ban"} />{pub ? "Authorise" : "Yes, cancel job"}</button></>}>
      <div className="stack">
        {pub ? <p style={{ margin: 0 }}>You're authorising <b>version {final?.version}</b> for publishing. Assignees are notified and the job is marked completed. This is recorded in the audit log.</p>
          : <p style={{ margin: 0 }}>Assignees will no longer be able to submit work. This can't be undone.</p>}
        <Field label={pub ? "Publishing notes (optional)" : "Reason"}><textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} placeholder={pub ? "e.g. schedule for Monday 9am on Instagram & TikTok" : ""} /></Field>
      </div>
    </Modal>
  );
}
