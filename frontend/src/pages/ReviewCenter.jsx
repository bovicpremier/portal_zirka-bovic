import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useWorkspace } from "../session";
import { Avatar, Card, Empty, Icon, JOB_TYPES, Loading, PageHead, Priority, fmtBytes, fmtDateTime, relTime, toDate, useAsync } from "../ui";

export default function ReviewCenter() {
  const { cid, tick } = useWorkspace();
  const nav = useNavigate();
  const { data, loading } = useAsync(() => api(`/companies/${cid}/review-queue`), [cid, tick]);
  return (
    <>
      <PageHead title="Review center" sub="Submissions waiting for approval, oldest first. Nothing is approved or published without a decision here." />
      {loading ? <Loading /> : !data.length ? <Card><Empty title="Inbox zero">No submissions are waiting for review.</Empty></Card> : (
        <Card flush>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Submission</th><th>Submitted by</th><th>Stage</th><th>Contents</th><th>Job deadline</th><th>Waiting</th><th /></tr></thead>
              <tbody>
                {data.map((s) => {
                  const late = s.job.deadline && toDate(s.job.deadline) < new Date();
                  return (
                    <tr key={s.id} className="click" onClick={() => nav(`/c/${cid}/jobs/${s.job_id}`)}>
                      <td><div className="cell-title">{s.job.title}</div><div className="cell-sub"><span className="mono">{s.job.reference}</span> · {JOB_TYPES[s.job.job_type]} · <Priority value={s.job.priority} /></div></td>
                      <td><div className="row"><Avatar user={s.submitted_by} />{s.submitted_by?.full_name}</div></td>
                      <td><span className="tag">v{s.version} · {s.stage}</span></td>
                      <td className="small muted">{s.files.length} file(s){s.files.length ? ` · ${fmtBytes(s.files.reduce((a, f) => a + f.size_bytes, 0))}` : ""}{s.links.length ? ` · ${s.links.length} link(s)` : ""}</td>
                      <td style={{ color: late ? "var(--bad)" : undefined }}>{fmtDateTime(s.job.deadline)}</td>
                      <td className="muted nowrap">{relTime(s.created_at)}</td>
                      <td><span className="btn sm">Review<Icon name="right" /></span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </>
  );
}
