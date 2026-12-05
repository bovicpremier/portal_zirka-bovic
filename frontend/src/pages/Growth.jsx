// Growth: daily tasks (engage with big pages, post consistently), streaks,
// weekly / monthly targets and the list of big pages to target.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useSession, useWorkspace } from "../session";
import {
  Avatar, AvatarStack, Card, CountUp, Empty, Field, Icon, Loading, Modal, MoreMenu, PageHead, Tabs, celebrate, useAction, useAsync,
} from "../ui";

// ------------------------------------------------------------------ shared bits
export const PLATFORMS = {
  instagram: { label: "Instagram", color: "#E1306C" },
  tiktok: { label: "TikTok", color: "#00A3B4" },
  facebook: { label: "Facebook", color: "#1877F2" },
  x: { label: "X", color: "#8A8F98" },
  linkedin: { label: "LinkedIn", color: "#0A66C2" },
  youtube: { label: "YouTube", color: "#FF0000" },
  other: { label: "Other", color: "#8A8F98" },
};
const KINDS = {
  engage: { label: "Engage", icon: "heart", hint: "Like, comment, share on big pages" },
  post: { label: "Post", icon: "send", hint: "Publish content on our pages" },
  other: { label: "Other", icon: "checks", hint: "Any other daily habit" },
};
const METRICS = {
  posts: { label: "Posts published", icon: "send" },
  engagements: { label: "Engagements", icon: "heart" },
  tasks: { label: "Daily tasks completed", icon: "checks" },
  contacts: { label: "Prospects contacted", icon: "phone" },
  meetings: { label: "Meetings booked", icon: "calendar" },
  clients: { label: "New clients won", icon: "star" },
  custom: { label: "Custom number (updated by hand)", icon: "trending" },
};
const DAY_LETTERS = ["M", "T", "W", "T", "F", "S", "S"];
const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Today's date on this device, e.g. "2026-12-05" (the day rolls over at local midnight). */
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
export const fmtCount = (n) => (n == null ? "—" : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, "")}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, "")}K` : String(n));
const daysLabel = (days) => (days === "0123456" ? "Every day" : days === "01234" ? "Weekdays" : days === "56" ? "Weekends" : days.split("").map((d) => DAY_NAMES[d]).join(", "));

export function PlatformBadge({ platform, small }) {
  if (!platform) return null;
  const p = PLATFORMS[platform] || PLATFORMS.other;
  return <span className={`plat ${small ? "sm" : ""}`} style={{ "--pc": p.color }}><i />{p.label}</span>;
}

function Ring({ value, total, size = 92, stroke = 9, children }) {
  const r = (size - stroke) / 2, c = 2 * Math.PI * r;
  const pct = total ? Math.min(1, value / total) : 0;
  return (
    <div className="g-ring" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={pct >= 1 ? "var(--ok)" : "var(--pick)"} strokeWidth={stroke} strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct)} transform={`rotate(-90 ${size / 2} ${size / 2})`} style={{ transition: "stroke-dashoffset .8s cubic-bezier(.2,.8,.2,1)" }} />
      </svg>
      <div className="g-ring-in">{children}</div>
    </div>
  );
}

/** 14 little squares: one per day, filled by how much of that day's tasks were done. */
export function DayStrip({ days, compact }) {
  return (
    <div className={`day-strip ${compact ? "compact" : ""}`} role="img" aria-label="Last 14 days">
      {days.map((d) => {
        const ratio = d.due ? d.done / d.due : null;
        const cls = ratio == null ? "off" : ratio >= 1 ? "full" : ratio > 0 ? "part" : "miss";
        const dt = new Date(d.day + "T00:00");
        return <span key={d.day} className={cls} title={`${dt.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}: ${d.due ? `${d.done} of ${d.due} done` : "nothing due"}`}>{!compact && DAY_LETTERS[(dt.getDay() + 6) % 7]}</span>;
      })}
    </div>
  );
}

// ------------------------------------------------------------------ page
export default function Growth() {
  const { can } = useWorkspace();
  const manage = can("growth.manage");
  const [sp, setSp] = useSearchParams();
  const tabs = [
    { value: "today", label: "My day" },
    ...(manage ? [{ value: "team", label: "Team" }] : []),
    { value: "targets", label: "Targets" },
    { value: "pages", label: "Big pages" },
    ...(manage ? [{ value: "setup", label: "Daily tasks" }] : []),
  ];
  const tab = tabs.some((t) => t.value === sp.get("tab")) ? sp.get("tab") : manage ? "team" : "today";
  return (
    <>
      <PageHead eyebrow="Growth" title="Growth & targets" sub="Daily tasks that grow our reach: engage with big pages, post consistently, and hit the targets." />
      <Tabs tabs={tabs} value={tab} onChange={(v) => setSp({ tab: v })} />
      <div className="swing-in" key={tab}>
        {tab === "today" && <Today />}
        {tab === "team" && <Team />}
        {tab === "targets" && <Targets />}
        {tab === "pages" && <BigPages />}
        {tab === "setup" && <Setup />}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ my day
function Today() {
  const { cid } = useWorkspace();
  const [day] = useState(localDay);
  const { data, loading, error, reload } = useAsync(() => api(`/companies/${cid}/growth/today`, { params: { day } }), [cid, day]);
  const [tasks, setTasks] = useState(null);
  useEffect(() => { if (data) setTasks(data.tasks); }, [data]);
  const wasDone = useRef(null);
  const doneCount = (tasks || []).filter((t) => t.done).length;
  useEffect(() => {
    if (!tasks) return;
    const all = tasks.length > 0 && doneCount === tasks.length;
    if (wasDone.current === false && all) celebrate("All done for today!", "Every daily task is complete. Keep the streak going tomorrow.");
    wasDone.current = all;
  }, [doneCount, tasks]);

  if (loading && !data) return <Card><Loading /></Card>;
  if (error) return <Card><Empty title="Couldn't load your tasks">{error.message}</Empty></Card>;
  const streak = data.streak + (tasks?.length && doneCount === tasks.length && !data.tasks.every((t) => t.done) ? 1 : 0);
  const units = (tasks || []).reduce((a, t) => a + Math.min(t.log.count, t.quantity), 0);
  const need = (tasks || []).reduce((a, t) => a + t.quantity, 0);
  const fu = data.follow_ups?.length || 0;
  const update = (id, patch) => setTasks((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch, log: { ...t.log, ...(patch.log || {}) } } : t)));

  return (
    <div className="stack" style={{ gap: 18 }}>
      <section className="g-hero flip-in" data-tilt="3">
        <Ring value={doneCount} total={tasks?.length || 0} size={104}>
          <b className="z2">{doneCount}<small>/{tasks?.length || 0}</small></b><span>tasks</span>
        </Ring>
        <div className="grow z1">
          <div className="eyebrow">{new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</div>
          <h2>{!tasks?.length ? (fu ? `${fu} prospect${fu === 1 ? "" : "s"} to follow up` : "Nothing due today") : doneCount === tasks.length ? "You're done for today" : `${tasks.length - doneCount} task${tasks.length - doneCount === 1 ? "" : "s"} to go`}</h2>
          <p>{need ? `${units} of ${need} actions done today.${fu ? ` Plus ${fu} prospect follow-up${fu === 1 ? "" : "s"}.` : ""}` : fu ? "No daily tasks today, but these prospects are waiting to hear from you." : data.has_any ? "No daily tasks are scheduled for today. Enjoy the break." : "Your manager hasn't given you daily tasks yet."}</p>
          <DayStrip days={data.days} />
        </div>
        <div className={`streak z2 ${streak ? "on" : ""}`} title="Days in a row with every task done">
          <Icon name="flame" size={26} />
          <b><CountUp value={streak} /></b>
          <span>day streak</span>
        </div>
      </section>

      {tasks?.length > 0 && (
        <div className="task-grid">
          {tasks.map((t, i) => <TaskCard key={t.id} t={t} i={i} day={day} onChange={(patch) => update(t.id, patch)} onError={reload} />)}
        </div>
      )}

      {data.follow_ups?.length > 0 && (
        <section>
          <div className="section-head"><h3>Prospects to follow up</h3><Link className="link-btn" to={`/c/${cid}/prospects`}>All prospects</Link></div>
          <div className="fu-list">
            {data.follow_ups.map((p, i) => (
              <Link key={p.id} to={`/c/${cid}/prospects?open=${p.id}`} className="fu-row flip-in" style={{ "--i": i }}>
                <span className="tk-ico"><Icon name="store" size={16} /></span>
                <span className="grow"><b>{p.name}</b><span className="small faint">{[p.category, p.area, p.phone].filter(Boolean).join(" · ")}</span></span>
                <span className={`fu-chip ${p.next_follow_up < day ? "late" : "now"}`}><Icon name="clock" size={11} />{p.next_follow_up < day ? "Overdue" : "Today"}</span>
                <Icon name="right" size={15} />
              </Link>
            ))}
          </div>
        </section>
      )}

      {data.goals.length > 0 && (
        <section>
          <div className="section-head"><h3>My targets</h3></div>
          <div className="goal-grid">{data.goals.map((g, i) => <GoalCard key={g.id} g={g} i={i} onChanged={reload} />)}</div>
        </section>
      )}
    </div>
  );
}

function TaskCard({ t, i, day, onChange, onError }) {
  const { cid } = useWorkspace();
  const [link, setLink] = useState("");
  const [saving, setSaving] = useState(false);
  const timer = useRef();
  const latest = useRef(t);
  latest.current = t;
  const k = KINDS[t.kind] || KINDS.other;
  const save = (patch, now = false) => {
    const next = { ...latest.current.log, ...(typeof patch === "function" ? patch(latest.current.log) : patch) };
    latest.current = { ...latest.current, log: next }; // so quick taps build on each other before React re-renders
    onChange({ log: next, done: next.count >= t.quantity });
    clearTimeout(timer.current);
    const go = async () => {
      setSaving(true);
      try { await api(`/companies/${cid}/growth/logs`, { method: "PUT", body: { routine_id: t.id, day, count: next.count, links: next.links, note: next.note } }); }
      catch { onError(); }
      finally { setSaving(false); }
    };
    if (now) go(); else timer.current = setTimeout(go, 500);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const pct = Math.min(100, (t.log.count / t.quantity) * 100);
  const addLink = () => { const v = link.trim(); if (!v) return; save((l) => ({ links: [...l.links, /^https?:\/\//i.test(v) ? v : `https://${v}`] }), true); setLink(""); };

  return (
    <article className={`task-card flip-in ${t.done ? "done" : ""}`} style={{ "--i": i }}>
      <header>
        <span className={`tk-ico k-${t.kind}`}><Icon name={k.icon} size={18} /></span>
        <div className="grow">
          <h4>{t.title}</h4>
          <div className="row wrap" style={{ gap: 6 }}><span className="small faint">{k.label}</span>{t.platform && <PlatformBadge platform={t.platform} small />}</div>
        </div>
        {t.done ? <span className="tk-done"><Icon name="check" size={14} />Done</span> : saving ? <span className="spinner sm" /> : null}
      </header>
      {t.description && <p className="tk-desc">{t.description}</p>}

      <div className="tk-counter">
        <button className="tk-step" aria-label="One less" disabled={t.log.count <= 0} onClick={() => save((l) => ({ count: Math.max(0, l.count - 1) }))}><Icon name="minus" size={18} /></button>
        <div className="tk-num"><b>{t.log.count}</b><span>of {t.quantity}</span></div>
        <button className="tk-step plus" aria-label="One more" onClick={() => save((l) => ({ count: l.count + 1 }))}><Icon name="plus" size={18} /></button>
      </div>
      <div className="tk-bar"><i style={{ width: `${pct}%` }} /></div>
      {!t.done && <button className="btn sm ghost tk-all" onClick={() => save({ count: t.quantity }, true)}><Icon name="checks" size={14} />Mark all {t.quantity} done</button>}

      {t.pages.length > 0 && (
        <div className="tk-pages">
          <div className="tk-label">Pages to engage with</div>
          <div className="tk-page-list">
            {t.pages.map((p) => (
              <a key={p.id} className="page-chip" href={p.url || "#"} target="_blank" rel="noreferrer noopener" onClick={(e) => !p.url && e.preventDefault()} style={{ "--pc": (PLATFORMS[p.platform] || PLATFORMS.other).color }}>
                <i />{p.name}{p.followers ? <small>{fmtCount(p.followers)}</small> : null}{p.url && <Icon name="external" size={12} />}
              </a>
            ))}
          </div>
        </div>
      )}

      <div className="tk-proof">
        <div className="tk-label">Proof links <span className="faint">(optional)</span></div>
        {t.log.links.map((l, j) => (
          <div key={j} className="proof-row"><Icon name="link" size={13} /><a href={l} target="_blank" rel="noreferrer noopener">{l.replace(/^https?:\/\/(www\.)?/, "")}</a>
            <button className="icon-btn sm" aria-label="Remove link" onClick={() => save({ links: t.log.links.filter((_, x) => x !== j) }, true)}><Icon name="x" size={13} /></button></div>
        ))}
        <form className="proof-add" onSubmit={(e) => { e.preventDefault(); addLink(); }}>
          <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder={t.kind === "post" ? "Link to the post you published" : "Link to a comment or post"} />
          <button className="btn sm" disabled={!link.trim()}>Add</button>
        </form>
      </div>
    </article>
  );
}

// ------------------------------------------------------------------ targets
function GoalCard({ g, i, onChanged, onEdit, onDelete }) {
  const { cid, can } = useWorkspace();
  const { user } = useSession();
  const [val, setVal] = useState("");
  const [run, busy] = useAction();
  const m = METRICS[g.metric] || METRICS.custom;
  const canUpdate = g.metric === "custom" && (can("growth.manage") || g.user?.id === user.id);
  const tone = g.pct >= 100 ? "ok" : g.on_track ? "brand" : "warn";
  return (
    <article className={`goal-card flip-in t-${tone}`} style={{ "--i": i }} data-tilt="4">
      <header className="z1">
        <span className="gc-ico"><Icon name={m.icon} size={16} /></span>
        <div className="grow"><h4>{g.title}</h4><span className="small faint">{g.period === "week" ? "This week" : "This month"} · {g.days_left} day{g.days_left === 1 ? "" : "s"} left</span></div>
        {(onEdit || onDelete) && (
          <MoreMenu label={`More for ${g.title}`}>
            {onEdit && <button role="menuitem" onClick={onEdit}><Icon name="edit" size={15} />Edit target</button>}
            {onDelete && <button role="menuitem" className="danger" onClick={onDelete}><Icon name="trash" size={15} />Delete target</button>}
          </MoreMenu>
        )}
      </header>
      <div className="gc-figures z2">
        <b><CountUp value={g.value} /></b><span>/ {g.target.toLocaleString()}</span>
        <em className={`gc-chip ${tone}`}>{g.pct >= 100 ? "Target hit" : g.on_track ? "On track" : "Behind"}</em>
      </div>
      <div className="gc-bar z1" title={`Expected by today: ${g.expected}`}>
        <i style={{ width: `${Math.min(100, g.pct)}%` }} />
        <s style={{ left: `${Math.min(100, (g.expected / g.target) * 100)}%` }} />
      </div>
      <div className="gc-foot z1">
        {g.user ? <span className="row" style={{ gap: 6 }}><Avatar user={g.user} /><span className="small">{g.user.full_name}</span></span> : <span className="chip-tag brand"><Icon name="users" size={11} />Whole team</span>}
        {g.platform && <PlatformBadge platform={g.platform} small />}
      </div>
      {canUpdate && (
        <form className="proof-add z1" onSubmit={async (e) => { e.preventDefault(); if (val === "") return; await run(() => api(`/companies/${cid}/growth/goals/${g.id}/progress`, { method: "POST", body: { value: Number(val) } }), "Progress updated"); setVal(""); onChanged?.(); }}>
          <input className="input" type="number" min="0" value={val} onChange={(e) => setVal(e.target.value)} placeholder={`Current total (now ${g.value})`} />
          <button className="btn sm" disabled={busy || val === ""}>Update</button>
        </form>
      )}
    </article>
  );
}

function Targets() {
  const { cid, can } = useWorkspace();
  const manage = can("growth.manage");
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/growth/goals`, { params: { day: localDay() } }), [cid]);
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const [run] = useAction();
  const active = (data || []).filter((g) => g.is_active);
  const hit = active.filter((g) => g.pct >= 100).length;
  const onTrack = active.filter((g) => g.on_track).length;
  return (
    <>
      <div className="toolbar">
        <span className="count-note">{active.length ? `${hit} hit · ${onTrack} of ${active.length} on track` : ""}</span>
        <div className="grow" />
        {manage && <button className="btn primary" onClick={() => setEdit({})}><Icon name="plus" />New target</button>}
      </div>
      {loading && !data ? <Card><Loading /></Card> : !data.length ? (
        <Card><Empty title="No targets yet">{manage ? "Set a weekly or monthly target, e.g. 60 posts this month or 300 engagements this week." : "Your manager hasn't set any targets yet."}</Empty></Card>
      ) : (
        <div className="goal-grid">
          {data.map((g, i) => <GoalCard key={g.id} g={g} i={i} onChanged={reload} onEdit={manage ? () => setEdit(g) : null} onDelete={manage ? () => setDel(g) : null} />)}
        </div>
      )}
      {edit && <GoalModal goal={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {del && (
        <Modal title={`Delete "${del.title}"?`} icon="trash" className="modal-danger" onClose={() => setDel(null)}
          footer={<><button className="btn" autoFocus onClick={() => setDel(null)}>Keep it</button><button className="btn danger solid" onClick={async () => { await run(() => api(`/companies/${cid}/growth/goals/${del.id}`, { method: "DELETE" }), "Target deleted"); setDel(null); reload(); }}><Icon name="trash" />Delete</button></>}>
          <p style={{ margin: 0 }}>The daily task history stays; only this target is removed.</p>
        </Modal>
      )}
    </>
  );
}

function GoalModal({ goal, onClose, onSaved }) {
  const { cid } = useWorkspace();
  const members = useAsync(() => api(`/companies/${cid}/members`), [cid]);
  const [f, setF] = useState({ title: goal.title || "", metric: goal.metric || "posts", platform: goal.platform || "", target: goal.target || "", period: goal.period || "month", user_id: goal.user?.id || "", is_active: goal.is_active ?? true });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const suggested = `${{ posts: "Posts", engagements: "Engagements", tasks: "Daily tasks done", custom: "Followers gained", contacts: "Prospects contacted", meetings: "Meetings booked", clients: "New clients" }[f.metric]}${f.platform && !["contacts", "meetings", "clients"].includes(f.metric) ? ` on ${PLATFORMS[f.platform].label}` : ""} this ${f.period}`;
  const save = async () => {
    await run(() => api(goal.id ? `/companies/${cid}/growth/goals/${goal.id}` : `/companies/${cid}/growth/goals`, {
      method: goal.id ? "PATCH" : "POST",
      body: { ...f, title: f.title.trim() || suggested, target: Number(f.target), platform: ["contacts", "meetings", "clients"].includes(f.metric) ? null : f.platform || null, user_id: f.user_id ? Number(f.user_id) : null },
    }), goal.id ? "Target updated" : "Target set");
    onSaved();
  };
  return (
    <Modal title={goal.id ? "Edit target" : "New target"} icon="target" sub="Progress is counted from daily tasks, or updated by hand for custom numbers." onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !(Number(f.target) > 0)} onClick={save}><Icon name="check" />{goal.id ? "Save" : "Set target"}</button></>}>
      <div className="form-grid">
        <div className="field full">
          <span>What to measure</span>
          <div className="type-cards metric-cards">
            {Object.entries(METRICS).map(([k, m]) => (
              <button type="button" key={k} className={`type-card ${f.metric === k ? "on" : ""}`} onClick={() => setF({ ...f, metric: k })}>
                <span className="tc-icon"><Icon name={m.icon} size={16} /></span><b>{m.label.replace(" (updated by hand)", "")}</b>
                {f.metric === k && <span className="tc-check"><Icon name="check" size={12} /></span>}
              </button>
            ))}
          </div>
        </div>
        <Field label="Target number"><input className="input lg" type="number" min="1" value={f.target} onChange={set("target")} placeholder="e.g. 60" autoFocus /></Field>
        <Field label="Period"><div className="prio-pick">{[["week", "Per week"], ["month", "Per month"]].map(([v, l]) => <button key={v} type="button" className={f.period === v ? "on" : ""} style={{ "--c": "var(--pick)" }} onClick={() => setF({ ...f, period: v })}>{l}</button>)}</div></Field>
        <Field label="Who"><select className="select" value={f.user_id} onChange={set("user_id")}><option value="">Whole team</option>{(members.data || []).map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select></Field>
        {!["contacts", "meetings", "clients"].includes(f.metric) && <Field label="Platform" help={f.metric === "tasks" ? "Counts only tasks on this platform" : undefined}><select className="select" value={f.platform} onChange={set("platform")}><option value="">Any platform</option>{Object.entries(PLATFORMS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}</select></Field>}
        <Field label="Name" className="full" help="Leave empty to use the suggestion"><input className="input" value={f.title} onChange={set("title")} placeholder={suggested} /></Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ big pages
function BigPages() {
  const { cid, can } = useWorkspace();
  const manage = can("growth.manage");
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/growth/pages`), [cid]);
  const [q, setQ] = useState("");
  const [plat, setPlat] = useState("");
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const [run] = useAction();
  const needle = q.trim().toLowerCase();
  const rows = (data || []).filter((p) => (!plat || p.platform === plat) && (!needle || `${p.name} ${p.handle || ""} ${p.niche || ""}`.toLowerCase().includes(needle)));
  const reach = (data || []).reduce((a, p) => a + (p.followers || 0), 0);
  return (
    <>
      <div className="toolbar">
        <div className="input-icon"><Icon name="search" size={15} /><input className="input" placeholder="Search pages or niche…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="chips">
          <button className={`chip ${!plat ? "on" : ""}`} onClick={() => setPlat("")}>All</button>
          {Object.entries(PLATFORMS).filter(([k]) => (data || []).some((p) => p.platform === k)).map(([k, p]) => <button key={k} className={`chip ${plat === k ? "on" : ""}`} onClick={() => setPlat(k)}>{p.label}</button>)}
        </div>
        <div className="grow" />
        {data?.length > 0 && <span className="count-note">{data.length} pages · {fmtCount(reach)} combined followers</span>}
        {manage && <button className="btn primary" onClick={() => setEdit({})}><Icon name="plus" />Add page</button>}
      </div>
      {loading && !data ? <Card><Loading /></Card> : !rows.length ? (
        <Card><Empty title={data?.length ? "No pages match" : "No big pages yet"}>{data?.length ? "Try another search." : manage ? "Add the big accounts in your niche that the team should engage with every day." : "Your manager hasn't added any pages yet."}</Empty></Card>
      ) : (
        <div className="bp-grid">
          {rows.map((p, i) => {
            const pl = PLATFORMS[p.platform] || PLATFORMS.other;
            return (
              <article key={p.id} className={`bp-card flip-in ${p.is_active ? "" : "inactive"}`} style={{ "--i": Math.min(i, 12), "--pc": pl.color }} data-tilt="7">
                <div className="bp-band" />
                <div className="bp-top z1">
                  <span className="bp-avatar z2">{p.name.replace(/^@/, "").slice(0, 1).toUpperCase()}</span>
                  {manage && (
                    <MoreMenu label={`More for ${p.name}`}>
                      <button role="menuitem" onClick={() => setEdit(p)}><Icon name="edit" size={15} />Edit</button>
                      <button role="menuitem" className="danger" onClick={() => setDel(p)}><Icon name="trash" size={15} />Remove</button>
                    </MoreMenu>
                  )}
                </div>
                <h4 className="z1">{p.name}</h4>
                <div className="small faint z1">{p.handle || " "}</div>
                <div className="bp-stats z2">
                  <div><b>{fmtCount(p.followers)}</b><span>followers</span></div>
                  <div><PlatformBadge platform={p.platform} /></div>
                </div>
                {(p.niche || p.notes) && <div className="z1">{p.niche && <span className="chip-tag brand">{p.niche}</span>}{p.notes && <p className="bp-notes">{p.notes}</p>}</div>}
                <div className="bp-foot z1">
                  {p.url ? <a className="btn sm" href={p.url} target="_blank" rel="noreferrer noopener"><Icon name="external" size={14} />Open page</a> : <span className="small faint">No link</span>}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {edit && <PageModal page={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {del && (
        <Modal title={`Remove ${del.name}?`} icon="trash" className="modal-danger" onClose={() => setDel(null)}
          footer={<><button className="btn" autoFocus onClick={() => setDel(null)}>Keep it</button><button className="btn danger solid" onClick={async () => { await run(() => api(`/companies/${cid}/growth/pages/${del.id}`, { method: "DELETE" }), "Page removed"); setDel(null); reload(); }}><Icon name="trash" />Remove</button></>}>
          <p style={{ margin: 0 }}>It will no longer appear on anyone's daily tasks.</p>
        </Modal>
      )}
    </>
  );
}

function PageModal({ page, onClose, onSaved }) {
  const { cid } = useWorkspace();
  const [f, setF] = useState({ platform: page.platform || "instagram", name: page.name || "", handle: page.handle || "", url: page.url || "", followers: page.followers ?? "", niche: page.niche || "", notes: page.notes || "" });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    await run(() => api(page.id ? `/companies/${cid}/growth/pages/${page.id}` : `/companies/${cid}/growth/pages`, {
      method: page.id ? "PATCH" : "POST",
      body: { ...f, handle: f.handle || null, url: f.url || null, niche: f.niche || null, notes: f.notes || null, followers: f.followers === "" ? null : Number(f.followers) },
    }), page.id ? "Page updated" : "Page added");
    onSaved();
  };
  return (
    <Modal title={page.id ? "Edit big page" : "Add a big page"} icon="target" sub="A big account in your niche the team should engage with." onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.name.trim()} onClick={save}><Icon name="check" />{page.id ? "Save" : "Add page"}</button></>}>
      <div className="form-grid">
        <div className="field full">
          <span>Platform</span>
          <div className="chips">{Object.entries(PLATFORMS).map(([k, p]) => <button type="button" key={k} className={`chip ${f.platform === k ? "on" : ""}`} onClick={() => setF({ ...f, platform: k })}><span className="plat-dot" style={{ background: p.color }} />{p.label}</button>)}</div>
        </div>
        <Field label="Page name"><input className="input" value={f.name} onChange={set("name")} autoFocus placeholder="e.g. Lagos Foodies" /></Field>
        <Field label="Handle"><input className="input" value={f.handle} onChange={set("handle")} placeholder="@lagosfoodies" /></Field>
        <Field label="Link" className="full"><input className="input" value={f.url} onChange={set("url")} placeholder="https://instagram.com/lagosfoodies" /></Field>
        <Field label="Followers"><input className="input" type="number" min="0" value={f.followers} onChange={set("followers")} placeholder="e.g. 250000" /></Field>
        <Field label="Niche"><input className="input" value={f.niche} onChange={set("niche")} placeholder="e.g. Food, Real estate" /></Field>
        <Field label="Notes" className="full"><textarea className="textarea short" value={f.notes} onChange={set("notes")} placeholder="What kind of comments work well, best times to engage…" /></Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ team (managers)
function Team() {
  const { cid } = useWorkspace();
  const [day] = useState(localDay);
  const { data, loading } = useAsync(() => api(`/companies/${cid}/growth/team`, { params: { day } }), [cid, day]);
  const goals = useAsync(() => api(`/companies/${cid}/growth/goals`, { params: { day } }), [cid, day]);
  const [, setSp] = useSearchParams();
  if (loading && !data) return <Card><Loading /></Card>;
  const people = data.people;
  const withScore = people.filter((p) => p.consistency != null);
  const avg = withScore.length ? Math.round(withScore.reduce((a, p) => a + p.consistency, 0) / withScore.length) : null;
  const best = people.reduce((b, p) => (p.streak > (b?.streak || 0) ? p : b), null);
  const activeGoals = (goals.data || []).filter((g) => g.is_active);
  const tiles = [
    { label: "Finished today", value: data.complete_people, suffix: ` / ${people.filter((p) => p.due).length}`, hint: "People with every task done", icon: "checks", tone: "ok" },
    { label: "Tasks done today", value: data.done, suffix: ` / ${data.due}`, hint: "Across the whole team", icon: "target", tone: "brand" },
    { label: "Consistency", value: avg ?? 0, suffix: avg == null ? "" : "%", hint: "Days fully done, last 14 days", icon: "trending", tone: avg == null || avg >= 80 ? "ok" : "warn" },
    { label: "Best streak", value: best?.streak || 0, suffix: best?.streak === 1 ? " day" : " days", hint: best ? best.user.full_name : "No streaks yet", icon: "flame", tone: "warn" },
  ];
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="stat-tiles" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", marginBottom: 0 }}>
        {tiles.map((t, i) => (
          <div key={t.label} data-tilt="7" className={`stat-tile flip-in t-${t.tone}`} style={{ "--i": i }}>
            <span className="st-top z1"><span className="st-label">{t.label}</span><span className="st-ico"><Icon name={t.icon} size={16} /></span></span>
            <span className="st-value z2"><CountUp value={t.value} /><small className="st-suffix">{t.suffix}</small></span>
            <span className="st-hint z1">{t.hint}</span>
          </div>
        ))}
      </div>
      <Card title="Today, person by person" sub="Daily tasks done, streak and the last 14 days" flush
        actions={<button className="btn sm" onClick={() => setSp({ tab: "setup" })}><Icon name="settings" size={14} />Daily tasks</button>}>
        {!people.length ? <Empty title="No daily tasks yet">Create daily tasks (like "Engage with 10 posts on big pages" or "Publish 2 posts") and assign them to people.</Empty> : (
          <div className="table-wrap"><table className="data team-growth">
            <thead><tr><th>Person</th><th>Today</th><th className="hide-sm">Last 14 days</th><th className="num">Streak</th><th className="num hide-sm">Consistency</th></tr></thead>
            <tbody>{people.map((p) => {
              const ratio = p.units_needed ? p.units / p.units_needed : 0;
              return (
                <tr key={p.user.id}>
                  <td><div className="row"><Avatar user={p.user} /><div className="cell-title">{p.user.full_name}</div></div></td>
                  <td style={{ minWidth: 170 }}>
                    {p.due ? <>
                      <div className="row" style={{ gap: 8 }}><div className="tk-bar grow" style={{ margin: 0 }}><i style={{ width: `${ratio * 100}%`, background: p.done >= p.due ? "var(--ok)" : undefined }} /></div><b className="small nowrap">{p.done}/{p.due}</b></div>
                      <div className="cell-sub">{p.units} of {p.units_needed} actions</div>
                    </> : <span className="faint small">Nothing due today</span>}
                  </td>
                  <td className="hide-sm"><DayStrip days={p.days} compact /></td>
                  <td className="num"><span className={`streak-chip ${p.streak ? "on" : ""}`}><Icon name="flame" size={13} />{p.streak}</span></td>
                  <td className="num hide-sm">{p.consistency == null ? "—" : <b style={{ color: p.consistency >= 80 ? "var(--ok)" : p.consistency >= 50 ? "var(--warn)" : "var(--bad)" }}>{p.consistency}%</b>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
        )}
      </Card>
      {activeGoals.length > 0 && (
        <section>
          <div className="section-head"><h3>Targets</h3><button className="link-btn" onClick={() => setSp({ tab: "targets" })}>Manage targets</button></div>
          <div className="goal-grid">{activeGoals.slice(0, 6).map((g, i) => <GoalCard key={g.id} g={g} i={i} onChanged={goals.reload} />)}</div>
        </section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ set up daily tasks (managers)
function Setup() {
  const { cid } = useWorkspace();
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/growth/routines`), [cid]);
  const [edit, setEdit] = useState(null);
  const [del, setDel] = useState(null);
  const [run] = useAction();
  const toggle = async (r) => {
    await run(() => api(`/companies/${cid}/growth/routines/${r.id}`, { method: "PATCH", body: { ...toBody(r), is_active: !r.is_active } }), r.is_active ? "Daily task paused" : "Daily task resumed");
    reload();
  };
  return (
    <>
      <div className="toolbar">
        <span className="count-note">{data ? `${data.filter((r) => r.is_active).length} active daily task${data.filter((r) => r.is_active).length === 1 ? "" : "s"}` : ""}</span>
        <div className="grow" />
        <button className="btn primary" onClick={() => setEdit({})}><Icon name="plus" />New daily task</button>
      </div>
      {loading && !data ? <Card><Loading /></Card> : !data.length ? (
        <Card><Empty title="No daily tasks yet">Examples: "Engage with 10 posts on our big pages" (Instagram, every day) or "Publish 2 posts" (weekdays).</Empty></Card>
      ) : (
        <div className="routine-list">
          {data.map((r, i) => {
            const k = KINDS[r.kind] || KINDS.other;
            return (
              <article key={r.id} className={`routine flip-in ${r.is_active ? "" : "paused"}`} style={{ "--i": Math.min(i, 12) }}>
                <span className={`tk-ico k-${r.kind}`}><Icon name={k.icon} size={18} /></span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 8 }}><h4>{r.title}</h4>{!r.is_active && <span className="chip-tag">Paused</span>}</div>
                  <div className="rt-meta">
                    <span><b>{r.quantity}</b> a day</span>
                    {r.platform && <PlatformBadge platform={r.platform} small />}
                    <span className="rt-days">{DAY_LETTERS.map((l, d) => <i key={d} className={r.days.includes(String(d)) ? "on" : ""}>{l}</i>)}</span>
                    {r.pages.length > 0 && <span className="small faint">{r.pages.length} big page{r.pages.length === 1 ? "" : "s"}</span>}
                  </div>
                </div>
                {r.assignees.length ? <AvatarStack users={r.assignees} max={4} /> : <span className="small faint">Nobody assigned</span>}
                <MoreMenu label={`More for ${r.title}`}>
                  <button role="menuitem" onClick={() => setEdit(r)}><Icon name="edit" size={15} />Edit</button>
                  <button role="menuitem" onClick={() => toggle(r)}><Icon name={r.is_active ? "pause" : "play"} size={15} />{r.is_active ? "Pause" : "Resume"}</button>
                  <button role="menuitem" className="danger" onClick={() => setDel(r)}><Icon name="trash" size={15} />Delete</button>
                </MoreMenu>
              </article>
            );
          })}
        </div>
      )}
      {edit && <RoutineModal routine={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); }} />}
      {del && (
        <Modal title={`Delete "${del.title}"?`} icon="trash" className="modal-danger" onClose={() => setDel(null)}
          footer={<><button className="btn" autoFocus onClick={() => setDel(null)}>Keep it</button><button className="btn danger solid" onClick={async () => { await run(() => api(`/companies/${cid}/growth/routines/${del.id}`, { method: "DELETE" }), "Daily task deleted"); setDel(null); reload(); }}><Icon name="trash" />Delete</button></>}>
          <p style={{ margin: 0 }}>Its history is deleted too, which lowers streaks and targets. To stop it without losing history, choose <b>Pause</b> instead.</p>
        </Modal>
      )}
    </>
  );
}

const toBody = (r) => ({ title: r.title, description: r.description || null, kind: r.kind, platform: r.platform || null, quantity: r.quantity, days: r.days,
  page_ids: (r.pages || []).map((p) => p.id), assignee_ids: (r.assignees || []).map((u) => u.id), is_active: r.is_active ?? true });

function RoutineModal({ routine, onClose, onSaved }) {
  const { cid } = useWorkspace();
  const lookups = useAsync(() => Promise.all([api(`/companies/${cid}/members`), api(`/companies/${cid}/growth/pages`)]), [cid]);
  const [f, setF] = useState(() => routine.id ? toBody(routine) : { title: "", description: "", kind: "engage", platform: "instagram", quantity: 10, days: "0123456", page_ids: [], assignee_ids: [], is_active: true });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const toggleIn = (key, id) => setF({ ...f, [key]: f[key].includes(id) ? f[key].filter((x) => x !== id) : [...f[key], id] });
  const toggleDay = (d) => { const s = String(d); const next = f.days.includes(s) ? f.days.replace(s, "") : [...f.days, s].sort().join(""); if (next) setF({ ...f, days: next }); };
  const suggested = f.kind === "engage" ? `Engage with ${f.quantity} posts on big pages` : f.kind === "post" ? `Publish ${f.quantity} post${f.quantity == 1 ? "" : "s"}` : "";
  const [members, pages] = lookups.data || [[], []];
  const shownPages = pages.filter((p) => !f.platform || p.platform === f.platform || f.page_ids.includes(p.id));
  const save = async () => {
    await run(() => api(routine.id ? `/companies/${cid}/growth/routines/${routine.id}` : `/companies/${cid}/growth/routines`, {
      method: routine.id ? "PATCH" : "POST",
      body: { ...f, title: (f.title.trim() || suggested), quantity: Number(f.quantity) || 1, platform: f.platform || null, description: f.description || null },
    }), routine.id ? "Daily task updated" : "Daily task created");
    onSaved();
  };
  return (
    <Modal wide className="job-modal" title={routine.id ? "Edit daily task" : "New daily task"} icon="target" sub="Repeats on the days you choose. Each person logs their progress every day." onClose={onClose}
      footer={<><span className="grow small faint">{f.assignee_ids.length ? `${f.assignee_ids.length} ${f.assignee_ids.length === 1 ? "person" : "people"} · ${daysLabel(f.days)}` : "Pick who does it"}</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !(f.title.trim() || suggested).length || f.title.trim().length === 1 || f.title.trim().length === 2} onClick={save}><Icon name="check" />{routine.id ? "Save" : "Create daily task"}</button></>}>
      {lookups.loading ? <Loading /> : (
        <div className="jf">
          <section className="jf-section">
            <header className="jf-head"><span className="jf-num">1</span><div className="grow"><h3>What to do</h3><p>The habit and how many times a day</p></div></header>
            <div className="jf-body">
              <div className="type-cards" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
                {Object.entries(KINDS).map(([k, m]) => (
                  <button type="button" key={k} className={`type-card ${f.kind === k ? "on" : ""}`} onClick={() => setF({ ...f, kind: k })}>
                    <span className="tc-icon"><Icon name={m.icon} size={18} /></span><b>{m.label}</b><small>{m.hint}</small>
                    {f.kind === k && <span className="tc-check"><Icon name="check" size={12} /></span>}
                  </button>
                ))}
              </div>
              <div className="form-grid">
                <Field label="Times a day"><input className="input lg" type="number" min="1" max="500" value={f.quantity} onChange={set("quantity")} /></Field>
                <Field label="Platform"><select className="select" value={f.platform || ""} onChange={set("platform")}><option value="">Any platform</option>{Object.entries(PLATFORMS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}</select></Field>
                <Field label="Name" className="full" help="Leave empty to use the suggestion"><input className="input" value={f.title} onChange={set("title")} placeholder={suggested || "e.g. Reply to all comments"} /></Field>
                <Field label="How to do it well (optional)" className="full"><textarea className="textarea short" value={f.description || ""} onChange={set("description")} placeholder="e.g. Leave thoughtful comments (not just emojis) in the first hour after they post." /></Field>
              </div>
            </div>
          </section>
          <section className="jf-section">
            <header className="jf-head"><span className="jf-num">2</span><div className="grow"><h3>Which days</h3><p>{daysLabel(f.days)}</p></div></header>
            <div className="jf-body">
              <div className="row wrap" style={{ gap: 10 }}>
                <div className="day-pick">{DAY_NAMES.map((n, d) => <button type="button" key={n} className={f.days.includes(String(d)) ? "on" : ""} onClick={() => toggleDay(d)} aria-pressed={f.days.includes(String(d))} title={n}>{n.slice(0, 2)}</button>)}</div>
                <div className="chips">{[["0123456", "Every day"], ["01234", "Weekdays"], ["56", "Weekends"]].map(([v, l]) => <button type="button" key={v} className={`chip ${f.days === v ? "on" : ""}`} onClick={() => setF({ ...f, days: v })}>{l}</button>)}</div>
              </div>
            </div>
          </section>
          <section className="jf-section">
            <header className="jf-head"><span className="jf-num">3</span><div className="grow"><h3>Who does it</h3><p>Each person does the full amount</p></div></header>
            <div className="jf-body">
              <div className="people-pick">
                {members.map((m) => {
                  const on = f.assignee_ids.includes(m.user.id);
                  return (
                    <button type="button" key={m.user.id} className={`person ${on ? "on" : ""}`} aria-pressed={on} onClick={() => toggleIn("assignee_ids", m.user.id)}>
                      <Avatar user={m.user} /><span className="grow"><b>{m.user.full_name}</b><small>{m.role_label}</small></span><span className="tick">{on && <Icon name="check" size={12} />}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
          {f.kind !== "post" && (
            <section className="jf-section">
              <header className="jf-head"><span className="jf-num">4</span><div className="grow"><h3>Big pages to target</h3><p>Shown on the task with a link, so people know where to engage</p></div></header>
              <div className="jf-body">
                {!pages.length ? <div className="jd-empty"><Icon name="target" size={18} /><span>No big pages yet. Add them on the Big pages tab first.</span></div> : (
                  <div className="chips">
                    {shownPages.map((p) => (
                      <button type="button" key={p.id} className={`chip ${f.page_ids.includes(p.id) ? "on" : ""}`} onClick={() => toggleIn("page_ids", p.id)}>
                        <span className="plat-dot" style={{ background: (PLATFORMS[p.platform] || PLATFORMS.other).color }} />{p.name}{p.followers ? <small className="faint">&nbsp;{fmtCount(p.followers)}</small> : null}
                      </button>
                    ))}
                    {!shownPages.length && <span className="small faint">No big pages on {PLATFORMS[f.platform]?.label}. Choose "Any platform" to see all.</span>}
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Compact "today" card for the worker home page. */
export function TodayMini({ cid, onOpen }) {
  const { data } = useAsync(() => api(`/companies/${cid}/growth/today`, { params: { day: localDay() } }), [cid]);
  const tasks = useMemo(() => data?.tasks || [], [data]);
  if (!data || !tasks.length) return null;
  const done = tasks.filter((t) => t.done).length;
  return (
    <button className="today-mini flip-in" data-tilt="5" onClick={onOpen}>
      <Ring value={done} total={tasks.length} size={58} stroke={6}><b className="z2" style={{ fontSize: 15 }}>{done}<small>/{tasks.length}</small></b></Ring>
      <div className="grow z1" style={{ textAlign: "left" }}>
        <b>{done === tasks.length ? "Daily tasks done" : "Today's daily tasks"}</b>
        <span>{tasks.filter((t) => !t.done).map((t) => t.title).slice(0, 2).join(" · ") || "Great work. See you tomorrow."}</span>
      </div>
      <span className={`streak-chip ${data.streak ? "on" : ""} z2`}><Icon name="flame" size={14} />{data.streak}</span>
      <Icon name="right" size={16} />
    </button>
  );
}
