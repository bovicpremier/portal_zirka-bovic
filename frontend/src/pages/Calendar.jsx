import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useWorkspace } from "../session";
import { Icon, JOB_STATUS, Loading, PageHead, Segmented, toDate, useAsync } from "../ui";

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const TONE = { overdue: "bad", approved: "ok", completed: "ok", under_review: "warn", revision_required: "warn", in_progress: "info" };

export default function CalendarPage() {
  const { cid, can } = useWorkspace();
  const nav = useNavigate();
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); });
  const [scope, setScope] = useState(can("jobs.view_all") ? "all" : "mine");
  const days = useMemo(() => {
    const start = new Date(month);
    start.setDate(1 - ((start.getDay() + 6) % 7));
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [month]);
  const { data, loading } = useAsync(() => api(`/companies/${cid}/calendar`, { params: { start: iso(days[0]), end: iso(days[41]), mine: scope === "mine" } }), [cid, month, scope]);
  const byDay = useMemo(() => {
    const m = {};
    (data || []).forEach((j) => { const k = iso(toDate(j.deadline)); (m[k] = m[k] || []).push(j); });
    return m;
  }, [data]);
  const today = iso(new Date());
  const shift = (n) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  return (
    <>
      <PageHead title="Calendar" sub="Deadlines across your jobs.">
        {can("jobs.view_all") && <Segmented options={[{ value: "all", label: "Everyone" }, { value: "mine", label: "Mine" }]} value={scope} onChange={setScope} />}
        <button className="btn" onClick={() => shift(-1)} aria-label="Previous month"><Icon name="left" /></button>
        <b style={{ minWidth: 140, textAlign: "center" }}>{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</b>
        <button className="btn" onClick={() => shift(1)} aria-label="Next month"><Icon name="right" /></button>
        <button className="btn ghost" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)); }}>Today</button>
      </PageHead>
      {loading ? <Loading /> : (
        <div className="card" style={{ overflow: "hidden" }}>
          <div className="cal">
            {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="dow">{d}</div>)}
            {days.map((d) => {
              const k = iso(d);
              const evs = byDay[k] || [];
              return (
                <div key={k} className={`day ${d.getMonth() !== month.getMonth() ? "out" : ""} ${k === today ? "today" : ""}`}>
                  <span className="d">{d.getDate()}</span>
                  {evs.slice(0, 4).map((j) => (
                    <div key={j.id} className={`ev ${TONE[j.status] || ""}`} onClick={() => nav(`/c/${cid}/jobs/${j.id}`)} title={`${j.reference} · ${j.title} · ${JOB_STATUS[j.status][0]}`}>
                      {toDate(j.deadline).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })} {j.title}
                    </div>
                  ))}
                  {evs.length > 4 && <div className="small faint">+{evs.length - 4} more</div>}
                </div>
              );
            })}
          </div>
        </div>
      )}
      <div className="row wrap small muted" style={{ marginTop: 10, gap: 14 }}>
        <span><span className="pill bad">Overdue</span></span><span><span className="pill warn">In review / revisions</span></span><span><span className="pill info">In progress</span></span><span><span className="pill ok">Approved / done</span></span>
      </div>
    </>
  );
}
