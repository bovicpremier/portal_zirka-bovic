// Prospects: local businesses we pitch (often ones with no website or social media),
// moved through a pipeline with calls, visits, follow-ups, and help from AI (Gemini and/or Claude).
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useSession, useWorkspace } from "../session";
import {
  Avatar, Card, CountUp, Empty, Field, Icon, Loading, Modal, MoreMenu, PageHead, celebrate, fmtDate, relTime, useAction, useAsync, usePref, useToast,
} from "../ui";
import { localDay } from "./Growth";
import { AccessModal, ConvertModal, PackagesModal, ProjectLink, ProposalModal, QueueModal, ReportModal, WebsitePreview } from "./SalesTools";

export const STAGES = [
  { key: "found", label: "Found", hint: "Not contacted yet", color: "#8A8F98" },
  { key: "contacted", label: "Contacted", hint: "Called, visited or messaged", color: "#2F7FD8" },
  { key: "meeting", label: "Meeting", hint: "Meeting booked", color: "#8B5CF6" },
  { key: "proposal", label: "Proposal", hint: "Offer sent", color: "#D97706" },
  { key: "won", label: "Won", hint: "Now a client", color: "#16A34A" },
  { key: "lost", label: "Lost", hint: "Not interested", color: "#B42318" },
];
const STAGE = Object.fromEntries(STAGES.map((s) => [s.key, s]));
const ACTIONS = [
  { kind: "call", label: "Call", icon: "phone" },
  { kind: "visit", label: "Visit", icon: "walk" },
  { kind: "email", label: "Email", icon: "mail" },
  { kind: "message", label: "DM / text", icon: "chat" },
  { kind: "note", label: "Note", icon: "note" },
];
const ACT_LABEL = { call: "Called", visit: "Visited", email: "Emailed", message: "Messaged", note: "Note", stage: "Moved to" };
const SOURCES = { google_maps: "Google Maps", walk_in: "Walk-in / drive-by", referral: "Referral", sos: "GA Secretary of State", chamber: "Chamber / event", social: "Social media", ai: "Found with AI", other: "Other" };
const CATEGORIES = ["Any small business", "Roofing", "HVAC", "Plumbing", "Landscaping", "Cleaning services", "Auto repair", "Restaurants", "Food trucks", "Barbershops", "Hair & braiding salons", "Nail salons", "Daycares", "Churches", "Trucking", "Contractors", "Moving companies"];
export const NEEDS = [
  { key: "website", label: "No website", short: "No website", icon: "globe", hint: "Busy businesses with good reviews but no website of their own" },
  { key: "social", label: "No social media", short: "No social", icon: "camera", hint: "No Instagram, Facebook or TikTok, or accounts left abandoned" },
  { key: "hiring", label: "Hiring a social media / account manager", short: "Hiring", icon: "users", hint: "Job posts from the last 30 days: offer our team instead of a full-time hire" },
];
const NEED = Object.fromEntries(NEEDS.map((n) => [n.key, n]));
const US_AREAS = ["New York, NY", "Los Angeles, CA", "Chicago, IL", "Houston, TX", "Dallas, TX", "Phoenix, AZ", "Atlanta, GA", "Miami, FL", "Charlotte, NC", "Nashville, TN", "Denver, CO", "Seattle, WA"];
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const daysText = (d) => (d === "0123456" ? "Every day" : d === "01234" ? "Weekdays" : d.split("").map((x) => DAYS[x]).join(", "));
const AREAS = ["Atlanta", "Marietta", "Decatur", "Smyrna", "Sandy Springs", "Duluth", "Norcross", "Lawrenceville", "Stone Mountain", "College Park", "East Point", "Kennesaw", "Alpharetta", "Buford Hwy"];
const DRAFTS = [
  { channel: "call", label: "Call script", icon: "phone" },
  { channel: "visit", label: "Walk-in pitch", icon: "walk" },
  { channel: "email", label: "Email", icon: "mail" },
  { channel: "message", label: "DM / text", icon: "chat" },
  { channel: "follow_up", label: "Follow-up", icon: "refresh" },
];

const addDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return localDay(d); };
const money = (n) => (n ? `$${Number(n).toLocaleString()}` : "$0");

function Flags({ p }) {
  return (
    <span className="pf-flags">
      {!p.has_website && <span className="pflag warn"><Icon name="globe" size={11} />No website</span>}
      {!p.has_social && <span className="pflag warn"><Icon name="camera" size={11} />No social</span>}
      {p.email_opt_out && <span className="pflag bad"><Icon name="ban" size={11} />No emails</span>}
      {p.need === "hiring" && <span className="pflag hire"><Icon name="users" size={11} />Hiring</span>}
      {p.rating ? <span className="pflag"><Icon name="star" size={11} />{p.rating}{p.reviews ? ` (${p.reviews})` : ""}</span> : null}
    </span>
  );
}

function FollowChip({ p }) {
  if (!p.next_follow_up || ["won", "lost"].includes(p.stage)) return null;
  const today = localDay();
  const late = p.next_follow_up < today, now = p.next_follow_up === today;
  return <span className={`fu-chip ${late ? "late" : now ? "now" : ""}`}><Icon name="clock" size={11} />{late ? `Follow up (${fmtDate(p.next_follow_up, { day: "numeric", month: "short" })})` : now ? "Follow up today" : fmtDate(p.next_follow_up, { weekday: "short", day: "numeric", month: "short" })}</span>;
}

// ------------------------------------------------------------------ page
export default function Prospects() {
  const { can } = useWorkspace();
  if (!can("sales.use")) {
    return (
      <>
        <PageHead eyebrow="Sales" title="Prospects" />
        <Card><div className="locked"><span className="lk-ico"><Icon name="lock" size={22} /></span><h3 style={{ margin: 0 }}>Prospects is switched off for you</h3>
          <p className="small muted" style={{ margin: 0, maxWidth: 420 }}>Your company admin chooses who works on sales. Ask them to give you access under Prospects → Who has access.</p></div></Card>
      </>
    );
  }
  return <ProspectsPage />;
}

function ProspectsPage() {
  const { cid, can } = useWorkspace();
  const manage = can("growth.manage");
  const canAI = can("sales.ai"), canEmail = can("sales.email");
  const [tool, setTool] = useState(null); // queue | access | packages | report
  const [sp, setSp] = useSearchParams();
  const [layout, setLayout] = usePref("prospects.layout", "board");
  const [q, setQ] = useState("");
  const [mine, setMine] = usePref("prospects.mine", "0");
  const [dueOnly, setDueOnly] = useState(false);
  const [mailOnly, setMailOnly] = useState(false);
  const day = localDay();
  const list = useAsync(() => api(`/companies/${cid}/prospects`, { params: { day } }), [cid]);
  const sum = useAsync(() => api(`/companies/${cid}/prospects/summary`, { params: { day } }), [cid]);
  const [editing, setEditing] = useState(null);
  const [finding, setFinding] = useState(false);
  const [auto, setAuto] = useState(false);
  const [run] = useAction();
  const { user } = useSession();
  const openId = Number(sp.get("open")) || null;
  const reload = () => { list.reload(); sum.reload(); };
  const open = (id) => setSp((s) => { const n = new URLSearchParams(s); if (id) n.set("open", id); else n.delete("open"); return n; });

  const needle = q.trim().toLowerCase();
  const rows = (list.data || []).filter((p) => (mine !== "1" || p.owner?.id === user?.id) && (!dueOnly || p.follow_up_due) && (!mailOnly || p.email_ready)
    && (!needle || `${p.name} ${p.category || ""} ${p.area || ""} ${p.phone || ""}`.toLowerCase().includes(needle)));

  const move = async (p, stage) => {
    if (p.stage === stage) return;
    await run(() => api(`/companies/${cid}/prospects/${p.id}/stage`, { method: "POST", body: { stage } }), `${p.name} moved to ${STAGE[stage].label}`);
    if (stage === "won") celebrate("New client won!", `${p.name} is now a client. Great work.`);
    reload();
  };

  const s = sum.data;
  const readyCount = (list.data || []).filter((p) => p.email_ready).length;
  const myQueue = (list.data || []).filter((p) => p.email_ready && (!p.owner || p.owner.id === user?.id)).length;
  const tiles = s ? [
    { label: "Follow-ups due", value: s.my_due, suffix: s.due !== s.my_due ? ` mine · ${s.due} all` : "", hint: "Today or overdue", icon: "clock", tone: s.my_due ? "warn" : "ok", on: dueOnly, click: () => setDueOnly((v) => !v) },
    { label: "Contacts this week", value: s.week.contacts, suffix: "", hint: `${s.week.my_contacts} by you · calls, visits, messages`, icon: "phone", tone: "brand" },
    { label: "Meetings this week", value: s.week.meetings, suffix: "", hint: `${s.stages.meeting + s.stages.proposal} in meeting or proposal`, icon: "calendar", tone: "brand" },
    { label: "Clients won", value: s.stages.won, suffix: "", hint: s.won_value ? `${money(s.won_value)}/month` : "Mark a prospect Won", icon: "star", tone: "ok" },
  ] : [];

  return (
    <>
      <PageHead eyebrow="Sales" title="Prospects" sub={`Businesses across the ${s?.market || "US"} with no website, no social media, or hiring for it: find them, reach out, follow up, win them.`}>
        {canEmail && <button className="btn" onClick={() => setTool("queue")}><Icon name="mail" />Today's emails{myQueue ? <span className="n-badge">{myQueue}</span> : null}</button>}
        {canAI && <button className="btn ai-btn" onClick={() => setFinding(true)}><Icon name="sparkle" />Find with {s?.ai_names?.find || "AI"}</button>}
        <button className="btn primary" onClick={() => setEditing({})}><Icon name="plus" />Add prospect</button>
        <span className="p-toolbar-more"><MoreMenu label="More sales tools">
          {manage && canAI && <button role="menuitem" onClick={() => setAuto(true)}><Icon name="refresh" size={15} />Automatic searches{s?.auto_searches ? ` (${s.auto_searches} on)` : ""}</button>}
          <button role="menuitem" onClick={() => setTool("packages")}><Icon name="layers" size={15} />Packages and prices</button>
          {can("sales.report") && <button role="menuitem" onClick={() => setTool("report")}><Icon name="chart" size={15} />Weekly report</button>}
          {can("users.manage") && <button role="menuitem" onClick={() => setTool("access")}><Icon name="lock" size={15} />Who has access</button>}
        </MoreMenu></span>
      </PageHead>

      {s && (
        <div className="stat-tiles p-tiles">
          {tiles.map((t, i) => {
            const Tag = t.click ? "button" : "div";
            return (
              <Tag key={t.label} data-tilt="7" className={`stat-tile flip-in t-${t.tone} ${t.on ? "on" : ""}`} style={{ "--i": i }} onClick={t.click} aria-pressed={t.click ? t.on : undefined}>
                <span className="st-top z1"><span className="st-label">{t.label}</span><span className="st-ico"><Icon name={t.icon} size={16} /></span></span>
                <span className="st-value z2"><CountUp value={t.value} /><small className="st-suffix">{t.suffix}</small></span>
                <span className="st-hint z1">{t.hint}</span>
              </Tag>
            );
          })}
        </div>
      )}

      <div className="toolbar">
        <div className="input-icon"><Icon name="search" size={15} /><input className="input" placeholder="Search name, type, area, phone…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="chips">
          <button className={`chip ${mine === "1" ? "on" : ""}`} onClick={() => setMine(mine === "1" ? "0" : "1")}>Mine</button>
          <button className={`chip ${dueOnly ? "on" : ""}`} onClick={() => setDueOnly((v) => !v)}>Follow-ups due</button>
          <button className={`chip ${mailOnly ? "on" : ""}`} onClick={() => setMailOnly((v) => !v)} title="Have an email address, and are new or due a follow-up">
            <Icon name="mail" size={13} />&nbsp;Ready to email{readyCount ? ` (${readyCount})` : ""}
          </button>
        </div>
        <div className="grow" />
        <div className="layout-toggle" role="group" aria-label="Layout">
          <button className={layout === "board" ? "on" : ""} aria-pressed={layout === "board"} title="Board" onClick={() => setLayout("board")}><Icon name="columns" size={15} /></button>
          <button className={layout === "table" ? "on" : ""} aria-pressed={layout === "table"} title="List" onClick={() => setLayout("table")}><Icon name="menu" size={15} /></button>
        </div>
      </div>

      {list.loading && !list.data ? <Card><Loading /></Card> : !(list.data || []).length ? (
        <Playbook onFind={canAI ? () => setFinding(true) : null} onAdd={() => setEditing({})} market={s?.market} who={s?.ai_names?.find || "AI"} />
      ) : layout === "board" ? (
        <Board rows={rows} onOpen={open} onMove={move} />
      ) : (
        <ProspectTable rows={rows} onOpen={open} />
      )}

      {openId && <ProspectDetail id={openId} manage={manage} writer={s?.ai_names?.write || "AI"} onClose={() => open(null)} onChanged={reload} onEdit={(p) => setEditing(p)} />}
      {editing && <ProspectForm prospect={editing} manage={manage} onClose={() => setEditing(null)} onSaved={(p) => { setEditing(null); reload(); if (!editing.id) open(p.id); }} />}
      {finding && <FindModal ai={s?.ai} who={s?.ai_names?.find || "AI"} market={s?.market} manage={manage} onClose={() => setFinding(false)} onImported={() => { setFinding(false); reload(); }} />}
      {auto && <AutoSearchModal onClose={() => { setAuto(false); reload(); }} />}
      {tool === "queue" && <QueueModal manage={manage} onClose={() => { setTool(null); reload(); }} onOpen={(id) => { setTool(null); open(id); }} onChanged={() => sum.reload()} />}
      {tool === "access" && <AccessModal onClose={() => setTool(null)} />}
      {tool === "packages" && <PackagesModal onClose={() => setTool(null)} />}
      {tool === "report" && <ReportModal onClose={() => setTool(null)} />}
    </>
  );
}

// ------------------------------------------------------------------ empty state: how to find them
function Playbook({ onFind, onAdd, market, who }) {
  const steps = [
    { icon: "pin", title: "Find", text: "Search Google Maps for a trade in one area, e.g. \"roofing Marietta GA\". Listings with no Website button are your prospects. Lots of reviews but no website = busy and ready." },
    { icon: "phone", title: "Reach out", text: "Call or walk in. Offer a free check of how they show up on Google, or a free one-page website mockup with their name on it." },
    { icon: "clock", title: "Follow up", text: "Most yeses come after the 2nd to 5th touch. Set a follow-up date every time; it shows on your My day." },
    { icon: "star", title: "Win", text: "Start small: website + Google profile + Instagram and Facebook + a 30-day local ad campaign, then a monthly plan." },
  ];
  return (
    <Card>
      <div className="playbook">
        <div className="pb-head">
          <span className="pb-ico"><Icon name="store" size={22} /></span>
          <div><h3>Start your prospect list</h3><p>Businesses anywhere in the {market || "US"} with customers but no website or social media, or that are hiring someone to run it, are the easiest to win.</p></div>
        </div>
        <div className="pb-steps">{steps.map((x, i) => <div key={x.title} className="pb-step flip-in" style={{ "--i": i }}><span><Icon name={x.icon} size={16} /></span><b>{i + 1}. {x.title}</b><p>{x.text}</p></div>)}</div>
        <div className="row wrap" style={{ gap: 8 }}>
          {onFind && <button className="btn ai-btn" onClick={onFind}><Icon name="sparkle" />Find businesses with {who}</button>}
          <button className="btn" onClick={onAdd}><Icon name="plus" />Add one yourself</button>
        </div>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------ board
function Board({ rows, onOpen, onMove }) {
  const [over, setOver] = useState(null);
  const [dragId, setDragId] = useState(null);
  const by = useMemo(() => Object.fromEntries(STAGES.map((s) => [s.key, rows.filter((p) => p.stage === s.key)])), [rows]);
  return (
    <div className="pboard">
      {STAGES.map((s) => (
        <section key={s.key} className={`pcol ${over === s.key ? "over" : ""}`} style={{ "--sc": s.color }}
          onDragOver={(e) => { e.preventDefault(); setOver(s.key); }} onDragLeave={() => setOver((o) => (o === s.key ? null : o))}
          onDrop={(e) => { e.preventDefault(); setOver(null); const p = rows.find((x) => x.id === dragId); if (p) onMove(p, s.key); }}>
          <header><i /><b>{s.label}</b><span className="n">{by[s.key].length}</span></header>
          <div className="pcol-body">
            {by[s.key].map((p, i) => (
              <article key={p.id} className={`pcard flip-in ${dragId === p.id ? "dragging" : ""}`} style={{ "--i": Math.min(i, 8) }} draggable
                onDragStart={(e) => { setDragId(p.id); e.dataTransfer.effectAllowed = "move"; }} onDragEnd={() => setDragId(null)}
                onClick={() => onOpen(p.id)} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onOpen(p.id)}>
                <div className="pc-top"><b>{p.name}</b>{p.owner && <Avatar user={p.owner} />}</div>
                <div className="small faint">{[p.category, p.area].filter(Boolean).join(" · ") || " "}</div>
                <Flags p={p} />
                <div className="pc-foot"><FollowChip p={p} />{p.value ? <span className="small faint">{money(p.value)}/mo</span> : null}</div>
              </article>
            ))}
            {!by[s.key].length && <div className="pcol-empty">{s.hint}</div>}
          </div>
        </section>
      ))}
    </div>
  );
}

function ProspectTable({ rows, onOpen }) {
  if (!rows.length) return <Card><Empty title="No prospects match">Try another search or filter.</Empty></Card>;
  return (
    <Card flush>
      <div className="table-wrap"><table className="data">
        <thead><tr><th>Business</th><th>Stage</th><th className="hide-sm">Online</th><th>Next follow-up</th><th className="hide-sm">Owner</th></tr></thead>
        <tbody>{rows.map((p) => (
          <tr key={p.id} className="click" onClick={() => onOpen(p.id)}>
            <td><div className="cell-title">{p.name}</div><div className="cell-sub">{[p.category, p.area, p.phone].filter(Boolean).join(" · ")}</div></td>
            <td><span className="stage-pill" style={{ "--sc": STAGE[p.stage].color }}>{STAGE[p.stage].label}</span></td>
            <td className="hide-sm"><Flags p={p} /></td>
            <td><FollowChip p={p} />{!p.next_follow_up && <span className="faint small">—</span>}</td>
            <td className="hide-sm">{p.owner ? <div className="row" style={{ gap: 6 }}><Avatar user={p.owner} /><span className="small">{p.owner.full_name}</span></div> : <span className="faint small">Nobody</span>}</td>
          </tr>
        ))}</tbody>
      </table></div>
    </Card>
  );
}

// ------------------------------------------------------------------ detail
function ProspectDetail({ id, manage, writer, onClose, onChanged, onEdit }) {
  const { cid } = useWorkspace();
  const { data: p, loading, error, reload } = useAsync(() => api(`/companies/${cid}/prospects/${id}`), [cid, id]);
  const [kind, setKind] = useState(null);
  const [note, setNote] = useState("");
  const [follow, setFollow] = useState(addDays(3));
  const [askLost, setAskLost] = useState(false);
  const [lostReason, setLostReason] = useState("");
  const [del, setDel] = useState(false);
  const [compose, setCompose] = useState(null);
  const [side, setSide] = useState(null); // proposal | convert
  const { can } = useWorkspace();
  const canAI = can("sales.ai"), canEmail = can("sales.email"), canConvert = can("clients.manage") && can("projects.manage");
  const [run, busy] = useAction();
  useEffect(() => { setKind(null); setNote(""); setCompose(null); }, [id]);
  const changed = () => { reload(); onChanged(); };

  const log = async () => {
    await run(() => api(`/companies/${cid}/prospects/${id}/activity`, { method: "POST", body: { kind, note: note.trim() || null, next_follow_up: follow || null, clear_follow_up: !follow } }),
      kind === "note" ? "Note saved" : "Saved. Nice work!");
    setKind(null); setNote(""); changed();
  };
  const stage = async (s) => {
    if (s === "lost") { setAskLost(true); return; }
    await run(() => api(`/companies/${cid}/prospects/${id}/stage`, { method: "POST", body: { stage: s } }), `Moved to ${STAGE[s].label}`);
    if (s === "won") celebrate("New client won!", `${p.name} is now a client. Great work.`);
    changed();
  };

  if (error) return <Modal title="Prospect" onClose={onClose}><Empty title="Couldn't open this prospect">{error.message}</Empty></Modal>;
  return (
    <Modal wide className="job-modal pd-modal" title={p?.name || "Prospect"} icon="store" sub={p ? [p.category, p.area, SOURCES[p.source]].filter(Boolean).join(" · ") : ""} onClose={onClose}>
      {loading && !p ? <Loading /> : (
        <div className="pd">
          <div className="pd-stages" role="group" aria-label="Stage">
            {STAGES.map((s, i) => {
              const idx = STAGES.findIndex((x) => x.key === p.stage);
              const cls = p.stage === s.key ? "on" : s.key !== "lost" && p.stage !== "lost" && i < idx ? "past" : "";
              return <button key={s.key} className={cls} style={{ "--sc": s.color }} onClick={() => stage(s.key)} aria-pressed={p.stage === s.key} disabled={busy}><i />{s.label}</button>;
            })}
          </div>
          {askLost && (
            <div className="discard-bar" role="alert">
              <span className="grow"><b>Why did we lose it?</b> <input className="input" value={lostReason} onChange={(e) => setLostReason(e.target.value)} placeholder="e.g. Not interested, too expensive, has a nephew who does it" autoFocus /></span>
              <button className="btn sm" onClick={() => setAskLost(false)}>Cancel</button>
              <button className="btn sm danger solid" onClick={async () => { await run(() => api(`/companies/${cid}/prospects/${id}/stage`, { method: "POST", body: { stage: "lost", lost_reason: lostReason || null } }), "Marked as lost"); setAskLost(false); changed(); }}>Mark lost</button>
            </div>
          )}

          {p.stage === "won" && (p.project_id ? (
            <div className="next-step"><Icon name="check" size={16} /><span className="grow"><b>{p.name} is a client.</b> <span className="small muted">Their launch project is set up.</span></span><ProjectLink p={p} /></div>
          ) : canConvert ? (
            <div className="next-step"><Icon name="star" size={16} /><span className="grow"><b>Won! Next: set them up as a client.</b> <span className="small muted">Creates the client, a launch project and starter jobs.</span></span>
              <button className="btn sm primary" onClick={() => setSide("convert")}><Icon name="briefcase" size={14} />Set up client</button></div>
          ) : (
            <div className="next-step"><Icon name="star" size={16} /><span className="grow"><b>Won!</b> <span className="small muted">Your managers have been told, so they can set up the client and project.</span></span></div>
          ))}

          <div className="pd-grid">
            <div className="stack" style={{ gap: 16, minWidth: 0 }}>
              <section className="jd-block">
                <div className="jd-block-title">Log what you did</div>
                <div className="pd-actions">
                  {ACTIONS.map((a) => <button key={a.kind} className={`pd-act ${kind === a.kind ? "on" : ""}`} onClick={() => setKind(kind === a.kind ? null : a.kind)} aria-pressed={kind === a.kind}><Icon name={a.icon} size={17} />{a.label}</button>)}
                </div>
                {canEmail && !compose && !p.email_opt_out && <button className="btn sm send-mail-btn" onClick={() => setCompose({ subject: "", body: "" })}><Icon name="send" size={14} />Write and send an email</button>}
                {kind && (
                  <div className="pd-log swing-in">
                    <textarea className="textarea short" value={note} onChange={(e) => setNote(e.target.value)} autoFocus
                      placeholder={{ call: "How did it go? Who did you speak to?", visit: "Who did you meet? What did you leave behind?", email: "What did you send?", message: "Where did you message them and what did you say?", note: "Anything worth remembering" }[kind]} />
                    <div className="field"><span>Next follow-up</span>
                      <div className="chips">
                        {[["Tomorrow", addDays(1)], ["In 3 days", addDays(3)], ["Next week", addDays(7)], ["In 2 weeks", addDays(14)]].map(([l, v]) => <button key={l} type="button" className={`chip ${follow === v ? "on" : ""}`} onClick={() => setFollow(v)}>{l}</button>)}
                        <input type="date" className="input" style={{ width: 150, height: 32 }} value={follow} onChange={(e) => setFollow(e.target.value)} />
                        <button type="button" className={`chip ghost ${!follow ? "on" : ""}`} onClick={() => setFollow("")}>None</button>
                      </div>
                    </div>
                    <div className="row" style={{ justifyContent: "flex-end", gap: 8 }}>
                      <button className="btn" onClick={() => setKind(null)}>Cancel</button>
                      <button className="btn primary" disabled={busy} onClick={log}><Icon name="check" />Save</button>
                    </div>
                  </div>
                )}
              </section>

              {compose && <EmailComposer p={p} draft={compose} onCancel={() => setCompose(null)} onSent={() => { setCompose(null); changed(); }} />}
              {canAI && <ClaudeWriter id={id} who={writer} onSend={p.email_opt_out || !canEmail ? null : (d) => setCompose(d)} />}

              <section className="jd-block">
                <div className="jd-block-title">History</div>
                {!p.activities.length ? <div className="jd-empty"><Icon name="clock" size={18} /><span>Nothing yet. Log your first call or visit above.</span></div> : (
                  <ol className="pd-timeline">
                    {p.activities.map((a) => (
                      <li key={a.id} className={`k-${a.kind}`}>
                        <span className="dot" style={a.stage ? { "--sc": STAGE[a.stage]?.color } : undefined}><Icon name={{ call: "phone", visit: "walk", email: "mail", message: "chat", note: "note", stage: "right" }[a.kind]} size={12} /></span>
                        <div>
                          <div className="small"><b>{a.user?.full_name || "Someone"}</b> {ACT_LABEL[a.kind].toLowerCase()}{a.stage ? <> <b>{STAGE[a.stage]?.label}</b></> : null} <span className="faint">· {relTime(a.created_at)}</span></div>
                          {a.note && <p>{a.note}</p>}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </div>

            <aside className="stack" style={{ gap: 16, minWidth: 0 }}>
              <section className="jd-block">
                <div className="spread"><div className="jd-block-title" style={{ margin: 0 }}>Details</div>
                  <MoreMenu label="More actions">
                    <button role="menuitem" onClick={() => onEdit(p)}><Icon name="edit" size={15} />Edit details</button>
                    {manage && <button role="menuitem" className="danger" onClick={() => setDel(true)}><Icon name="trash" size={15} />Delete prospect</button>}
                  </MoreMenu>
                </div>
                <Flags p={p} />
                <dl className="pd-dl">
                  {p.contact_name && <><dt>Contact</dt><dd>{p.contact_name}</dd></>}
                  {p.phone && <><dt>Phone</dt><dd><a href={`tel:${p.phone.replace(/[^\d+]/g, "")}`}><Icon name="phone" size={13} />{p.phone}</a></dd></>}
                  {p.email && <><dt>Email</dt><dd><a href={`mailto:${p.email}`}>{p.email}</a></dd></>}
                  {p.address && <><dt>Address</dt><dd>{p.address}</dd></>}
                  <dt>Next follow-up</dt><dd>{p.next_follow_up ? <FollowChip p={p} /> : <span className="faint">None set</span>}</dd>
                  <dt>Owner</dt><dd>{p.owner ? <span className="row" style={{ gap: 6 }}><Avatar user={p.owner} />{p.owner.full_name}</span> : <span className="faint">Nobody</span>}</dd>
                  {p.value ? <><dt>Value</dt><dd>{money(p.value)}/month</dd></> : null}
                  {p.lost_reason && <><dt>Lost because</dt><dd>{p.lost_reason}</dd></>}
                </dl>
                <div className="pd-links">
                  {[["maps_url", "pin", "Listing"], ["website", "globe", "Website"], ["instagram", "camera", "Instagram"], ["facebook", "users", "Facebook"]].filter(([k]) => p[k]).map(([k, ic, l]) => (
                    <a key={k} className="btn sm" href={p[k]} target="_blank" rel="noreferrer noopener"><Icon name={ic} size={14} />{l}</a>
                  ))}
                  {!p.maps_url && <a className="btn sm ghost" href={`https://www.google.com/maps/search/${encodeURIComponent(`${p.name} ${p.area || ""}`)}`} target="_blank" rel="noreferrer noopener"><Icon name="pin" size={14} />Find on Google Maps</a>}
                </div>
                {p.notes && <p className="pd-notes">{p.notes}</p>}
                {!["won", "lost"].includes(p.stage) && <button className="btn sm" style={{ marginTop: 12 }} onClick={() => setSide("proposal")}><Icon name="file" size={14} />Make a proposal (PDF)</button>}
              </section>
              <WebsitePreview p={p} canMake={canAI} onChanged={changed}
                onInsert={canEmail && !p.email_opt_out ? (url) => {
                  const text = `I put together a free preview of what a website for ${p.name} could look like:\n${url}\n\nNo cost and no obligation. Happy to walk you through it.`;
                  setCompose((c) => (c ? { ...c, insert: { text, n: Date.now() } } : { subject: `A free website preview for ${p.name}`, body: text }));
                } : null} />
            </aside>
          </div>
        </div>
      )}
      {side === "proposal" && <ProposalModal p={p} onClose={() => setSide(null)} onDone={() => { setSide(null); changed(); }} />}
      {side === "convert" && <ConvertModal p={p} onClose={() => setSide(null)} onDone={() => { setSide(null); changed(); }} />}
      {del && (
        <Modal title={`Delete ${p.name}?`} icon="trash" className="modal-danger" onClose={() => setDel(false)}
          footer={<><button className="btn" autoFocus onClick={() => setDel(false)}>Keep it</button><button className="btn danger solid" onClick={async () => { await run(() => api(`/companies/${cid}/prospects/${id}`, { method: "DELETE" }), "Prospect deleted"); setDel(false); onChanged(); onClose(); }}><Icon name="trash" />Delete</button></>}>
          <p style={{ margin: 0 }}>Its history goes too, and it stops counting towards targets. To keep the record, mark it <b>Lost</b> instead.</p>
        </Modal>
      )}
    </Modal>
  );
}

function ClaudeWriter({ id, who = "AI", onSend }) {
  const { cid } = useWorkspace();
  const toast = useToast();
  const [channel, setChannel] = useState(null);
  const [out, setOut] = useState(null);
  const [err, setErr] = useState(null);
  const [loading, setLoading] = useState(false);
  const write = async (c) => {
    setChannel(c); setOut(null); setErr(null); setLoading(true);
    try { setOut(await api(`/companies/${cid}/prospects/${id}/draft`, { method: "POST", body: { channel: c }, timeout: 120000 })); }
    catch (e) { setErr(e.message); }
    finally { setLoading(false); }
  };
  const copy = async () => {
    const text = (out.subject ? `Subject: ${out.subject}\n\n` : "") + out.message;
    try { await navigator.clipboard.writeText(text); toast("Copied"); } catch { toast("Couldn't copy. Select the text and copy it instead.", "error"); }
  };
  return (
    <section className="jd-block claude-box">
      <div className="jd-block-title"><Icon name="sparkle" size={14} />Write it with {who}</div>
      <div className="chips">
        {DRAFTS.map((d) => <button key={d.channel} className={`chip ${channel === d.channel ? "on" : ""}`} disabled={loading} onClick={() => write(d.channel)}><Icon name={d.icon} size={13} />&nbsp;{d.label}</button>)}
      </div>
      {loading && <div className="claude-wait"><span className="spinner sm" />{who} is writing a {DRAFTS.find((d) => d.channel === channel)?.label.toLowerCase()} for this business…</div>}
      {err && <div className="claude-err"><Icon name="alert" size={15} />{err}</div>}
      {out && (
        <div className="claude-out swing-in">
          {out.subject && <div className="small"><span className="faint">Subject:</span> <b>{out.subject}</b></div>}
          <pre>{out.message}</pre>
          {out.talking_points?.length > 0 && <ul>{out.talking_points.map((t, i) => <li key={i}>{t}</li>)}</ul>}
          {out.next_step && <div className="small"><b>Next:</b> {out.next_step}</div>}
          <div className="row" style={{ gap: 8, justifyContent: "flex-end" }}>
            <button className="btn sm ghost" onClick={() => write(channel)}><Icon name="refresh" size={14} />Try again</button>
            <button className="btn sm" onClick={copy}><Icon name="copy" size={14} />Copy</button>
            {onSend && ["email", "follow_up"].includes(channel) && (
              <button className="btn sm primary" onClick={() => { onSend({ subject: out.subject || "", body: out.message }); setOut(null); setChannel(null); }}><Icon name="send" size={14} />Edit and send</button>
            )}
          </div>
          <div className="tiny faint">Check it before you send it: AI can make mistakes.</div>
        </div>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ send a sales email from the portal
function EmailComposer({ p, draft, onCancel, onSent }) {
  const { cid } = useWorkspace();
  const toast = useToast();
  const [to, setTo] = useState(p.email || "");
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [days, setDays] = useState(3);
  useEffect(() => { if (draft.insert) setBody((b) => (b.trim() ? `${b.trimEnd()}\n\n${draft.insert.text}` : draft.insert.text)); }, [draft.insert?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const [err, setErr] = useState(null);
  const [sending, setSending] = useState(false);
  const ok = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to.trim()) && subject.trim().length >= 3 && body.trim().length >= 20;
  const send = async () => {
    setSending(true); setErr(null);
    try {
      const r = await api(`/companies/${cid}/prospects/${p.id}/email`, { method: "POST", body: { to: to.trim(), subject: subject.trim(), body, follow_up_days: days } });
      toast(r.mail_live ? `Email sent to ${to.trim()}` : "Saved, but not sent: email sending isn't set up on the server yet", r.mail_live ? undefined : "error");
      onSent();
    } catch (e) { setErr(e.message); }
    finally { setSending(false); }
  };
  return (
    <section className="jd-block composer swing-in">
      <div className="jd-block-title"><Icon name="send" size={14} />Email {p.name}</div>
      <div className="form-grid">
        <Field label="To" className="full"><input className="input" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="owner@business.com" /></Field>
        <Field label="Subject" className="full"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} /></Field>
        <Field label="Message" className="full" help="Your business address and an unsubscribe link are added at the bottom. Replies go to your own email.">
          <textarea className="textarea" rows={10} value={body} onChange={(e) => setBody(e.target.value)} />
        </Field>
        <div className="field full"><span>Follow up</span>
          <div className="chips">{[[3, "In 3 days"], [7, "Next week"], [14, "In 2 weeks"], [0, "No follow-up"]].map(([n, l]) => <button key={n} type="button" className={`chip ${days === n ? "on" : ""}`} onClick={() => setDays(n)}>{l}</button>)}</div>
        </div>
      </div>
      {err && <div className="claude-err" style={{ marginTop: 10 }}><Icon name="alert" size={15} />{err}</div>}
      <div className="row" style={{ gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
        <button className="btn" onClick={onCancel} disabled={sending}>Cancel</button>
        <button className="btn primary" onClick={send} disabled={!ok || sending}>{sending ? <span className="spinner sm" /> : <Icon name="send" size={15} />}Send email</button>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ add / edit
function ProspectForm({ prospect, manage, onClose, onSaved }) {
  const { cid } = useWorkspace();
  const { user } = useSession();
  const members = useAsync(() => (manage ? api(`/companies/${cid}/members`) : Promise.resolve([])), [cid, manage]);
  const p = prospect;
  const [f, setF] = useState({
    name: p.name || "", category: p.category || "", area: p.area || "", address: p.address || "", contact_name: p.contact_name || "",
    phone: p.phone || "", email: p.email || "", website: p.website || "", instagram: p.instagram || "", facebook: p.facebook || "",
    maps_url: p.maps_url || "", rating: p.rating ?? "", reviews: p.reviews ?? "", source: p.source || "google_maps", stage: p.stage || "found",
    value: p.value ?? "", owner_id: p.owner?.id ?? user?.id ?? "", next_follow_up: p.next_follow_up || "", notes: p.notes || "", lost_reason: p.lost_reason || "",
  });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const num = (v) => (v === "" || v == null ? null : Number(v));
    const body = { ...f, rating: num(f.rating), reviews: num(f.reviews), value: num(f.value), owner_id: num(f.owner_id), next_follow_up: f.next_follow_up || null };
    for (const k of ["category", "area", "address", "contact_name", "phone", "email", "website", "instagram", "facebook", "maps_url", "notes", "lost_reason"]) body[k] = body[k] || null;
    const saved = await run(() => api(p.id ? `/companies/${cid}/prospects/${p.id}` : `/companies/${cid}/prospects`, { method: p.id ? "PATCH" : "POST", body }), p.id ? "Saved" : "Prospect added");
    onSaved(saved);
  };
  return (
    <Modal wide title={p.id ? `Edit ${p.name}` : "Add a prospect"} icon="store" sub="A local business we could market. Leave blank anything you don't know yet." onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.name.trim()} onClick={save}><Icon name="check" />{p.id ? "Save" : "Add prospect"}</button></>}>
      <div className="form-grid">
        <Field label="Business name"><input className="input" value={f.name} onChange={set("name")} autoFocus placeholder="e.g. Peach State Roofing" /></Field>
        <Field label="Type of business"><input className="input" list="pf-cats" value={f.category} onChange={set("category")} placeholder="e.g. Roofing" /><datalist id="pf-cats">{CATEGORIES.map((c) => <option key={c} value={c} />)}</datalist></Field>
        <Field label="Area"><input className="input" list="pf-areas" value={f.area} onChange={set("area")} placeholder="e.g. Marietta" /><datalist id="pf-areas">{AREAS.map((c) => <option key={c} value={c} />)}</datalist></Field>
        <Field label="Contact person"><input className="input" value={f.contact_name} onChange={set("contact_name")} placeholder="Owner or manager" /></Field>
        <Field label="Phone"><input className="input" type="tel" value={f.phone} onChange={set("phone")} placeholder="(404) 555-0101" /></Field>
        <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} /></Field>
        <Field label="Address" className="full"><input className="input" value={f.address} onChange={set("address")} /></Field>
        <Field label="Google Maps / Yelp listing" className="full"><input className="input" value={f.maps_url} onChange={set("maps_url")} placeholder="Paste the link to their listing" /></Field>
        <Field label="Website" help="Leave empty if they don't have one"><input className="input" value={f.website} onChange={set("website")} /></Field>
        <Field label="Instagram"><input className="input" value={f.instagram} onChange={set("instagram")} /></Field>
        <Field label="Facebook"><input className="input" value={f.facebook} onChange={set("facebook")} /></Field>
        <Field label="Google rating"><div className="row" style={{ gap: 6 }}><input className="input" type="number" step="0.1" min="0" max="5" value={f.rating} onChange={set("rating")} placeholder="4.7" /><input className="input" type="number" min="0" value={f.reviews} onChange={set("reviews")} placeholder="reviews" /></div></Field>
        <Field label="Where we found them"><select className="select" value={f.source} onChange={set("source")}>{Object.entries(SOURCES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Stage"><select className="select" value={f.stage} onChange={set("stage")}>{STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></Field>
        <Field label="Monthly value ($)" help="What they'd pay per month if won"><input className="input" type="number" min="0" value={f.value} onChange={set("value")} placeholder="e.g. 500" /></Field>
        <Field label="Next follow-up"><input className="input" type="date" value={f.next_follow_up} onChange={set("next_follow_up")} /></Field>
        {manage && <Field label="Owner"><select className="select" value={f.owner_id} onChange={set("owner_id")}><option value="">Nobody</option>{(members.data || []).map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select></Field>}
        <Field label="Notes" className="full"><textarea className="textarea short" value={f.notes} onChange={set("notes")} placeholder="What they need, best time to visit, who decides…" /></Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ find with AI (Gemini or Claude)
function FindModal({ ai, who, market, manage, onClose, onImported }) {
  const { cid } = useWorkspace();
  const { user } = useSession();
  const members = useAsync(() => (manage ? api(`/companies/${cid}/members`) : Promise.resolve([])), [cid, manage]);
  const [need, setNeed] = useState("website");
  const [category, setCategory] = useState("Roofing");
  const [area, setArea] = useState("");
  const [count, setCount] = useState(8);
  const [owner, setOwner] = useState(user?.id || "");
  const [state, setState] = useState({ loading: false, results: null, error: null });
  const [picked, setPicked] = useState(new Set());
  const [run, busy] = useAction();
  const [tick, setTick] = useState(0);
  useEffect(() => { if (!state.loading) return; const t = setInterval(() => setTick((x) => x + 1), 4000); return () => clearInterval(t); }, [state.loading]);
  const waitMsg = (need === "hiring"
    ? ["Searching Indeed, LinkedIn and ZipRecruiter…", "Reading recent job posts…", "Checking the companies behind them…", "Looking up phone numbers and pages…", "Putting the list together…"]
    : ["Searching Google Maps, Yelp and BBB…", need === "social" ? "Looking for Instagram, Facebook and TikTok…" : "Checking which ones have a website…", "Looking for Instagram and Facebook pages…", "Reading reviews and ratings…", "Putting the list together…"])[Math.min(4, Math.floor(tick / 2))];
  const pickNeed = (k) => { setNeed(k); if (k === "hiring" && category === "Roofing") setCategory("Any small business"); };

  const search = async () => {
    setState({ loading: true, results: null, error: null }); setTick(0);
    try {
      const r = await api(`/companies/${cid}/prospects/find`, { method: "POST", body: { category, area: area.trim() || null, count, need }, timeout: 300000 });
      setState({ loading: false, results: r.results, error: null });
      setPicked(new Set(r.results.map((x, i) => (!x.duplicate && (need !== "website" || !x.website) ? i : null)).filter((x) => x != null)));
    } catch (e) { setState({ loading: false, results: null, error: e.message }); }
  };
  const add = async () => {
    const items = state.results.filter((_, i) => picked.has(i)).map(({ duplicate, ...x }) => ({ ...x, reviews: x.reviews || null }));
    const r = await run(() => api(`/companies/${cid}/prospects/import`, { method: "POST", body: { items, need, owner_id: owner ? Number(owner) : null } }), `${items.length} added to prospects`);
    if (r) onImported();
  };
  const toggle = (i) => setPicked((s) => { const n = new Set(s); n.has(i) ? n.delete(i) : n.add(i); return n; });

  return (
    <Modal wide className="job-modal" title={`Find businesses with ${who}`} icon="sparkle" sub={`${who} searches ${who === "Gemini" ? "Google Maps and Google Search" : "the web"} for businesses anywhere in the ${market || "US"} that need marketing help, then you choose which to add.`} onClose={onClose}
      footer={state.results?.length ? <>
        {manage && <select className="select" style={{ width: "auto" }} value={owner} onChange={(e) => setOwner(e.target.value)} aria-label="Give them to">{(members.data || []).map((m) => <option key={m.user.id} value={m.user.id}>For {m.user.full_name}</option>)}</select>}
        <span className="grow" />
        <button className="btn" onClick={() => setState({ loading: false, results: null, error: null })}>New search</button>
        <button className="btn primary" disabled={busy || !picked.size} onClick={add}><Icon name="plus" />Add {picked.size || ""} to prospects</button>
      </> : <><button className="btn" onClick={onClose}>Close</button><button className="btn primary ai-solid" disabled={!ai || state.loading || category.trim().length < 2} onClick={search}><Icon name="sparkle" />{state.loading ? "Searching…" : "Search"}</button></>}>
      {!ai && (
        <div className="claude-err" style={{ marginBottom: 14 }}><Icon name="alert" size={15} /><span>The AI helper is off. An admin needs to add <code>GEMINI_API_KEY</code> or <code>ANTHROPIC_API_KEY</code> to <code>backend/.env</code> and restart the server.</span></div>
      )}
      {state.results ? (
        !state.results.length ? <Empty title="No businesses found">Try a different type of business or a different area.</Empty> : (
          <div className="find-list">
            {state.results.map((x, i) => (
              <label key={i} className={`find-row ${picked.has(i) ? "on" : ""} ${x.duplicate ? "dup" : ""}`}>
                <input type="checkbox" checked={picked.has(i)} disabled={x.duplicate} onChange={() => toggle(i)} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row wrap" style={{ gap: 8 }}><b>{x.name}</b>{x.duplicate && <span className="chip-tag">Already in your list</span>}</div>
                  <div className="small faint">{[x.category, x.area, x.phone, x.address].filter(Boolean).join(" · ")}</div>
                  <Flags p={{ has_website: !!x.website, has_social: !!(x.instagram || x.facebook), rating: x.rating, reviews: x.reviews }} />
                  {x.why && <p className="find-why">{x.why}</p>}
                </div>
                {x.maps_url && (x.listing === "Google Maps"
                  ? <a className="maps-src" href={x.maps_url} target="_blank" rel="noreferrer noopener" translate="no" onClick={(e) => e.stopPropagation()}><Icon name="pin" size={13} />Google Maps</a>
                  : <a className="icon-btn" href={x.maps_url} target="_blank" rel="noreferrer noopener" title="Open listing" onClick={(e) => e.stopPropagation()}><Icon name="external" size={15} /></a>)}
              </label>
            ))}
            <div className="tiny faint">Found by {who} from public listings. Check details before you call: listings can be out of date.</div>
          </div>
        )
      ) : (
        <div className="form-grid">
          <div className="field full"><span>What they need</span>
            <div className="need-pick">{NEEDS.map((n) => (
              <button type="button" key={n.key} className={need === n.key ? "on" : ""} aria-pressed={need === n.key} disabled={state.loading} onClick={() => pickNeed(n.key)}>
                <Icon name={n.icon} size={16} /><b>{n.label}</b><small>{n.hint}</small>
              </button>
            ))}</div>
          </div>
          <div className="field full"><span>Type of business</span>
            <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} disabled={state.loading} />
            <div className="chips" style={{ marginTop: 8 }}>{CATEGORIES.map((c) => <button type="button" key={c} className={`chip ${category === c ? "on" : ""}`} disabled={state.loading} onClick={() => setCategory(c)}>{c}</button>)}</div>
          </div>
          <div className="field full"><span>Where</span>
            <input className="input" value={area} onChange={(e) => setArea(e.target.value)} disabled={state.loading} placeholder="Anywhere in the US, or a city, state or ZIP" />
            <div className="chips" style={{ marginTop: 8 }}>
              <button type="button" className={`chip ${!area.trim() ? "on" : ""}`} disabled={state.loading} onClick={() => setArea("")}>Anywhere in the US</button>
              {US_AREAS.map((c) => <button type="button" key={c} className={`chip ${area === c ? "on" : ""}`} disabled={state.loading} onClick={() => setArea(c)}>{c}</button>)}
            </div>
          </div>
          <Field label="How many"><div className="prio-pick">{[5, 8, 12].map((n) => <button key={n} type="button" className={count === n ? "on" : ""} style={{ "--c": "var(--pick)" }} disabled={state.loading} onClick={() => setCount(n)}>{n}</button>)}</div></Field>
          {state.loading && <div className="field full"><div className="claude-wait big"><span className="spinner" /><div><b>{waitMsg}</b><span>This usually takes one to two minutes.</span></div></div></div>}
          {state.error && <div className="field full"><div className="claude-err"><Icon name="alert" size={15} />{state.error}</div></div>}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ searches the AI runs by itself
const BLANK_SEARCH = { need: "website", category: "Any small business", location: "", count: 10, days: "01234", owner_id: "", is_active: true };

function AutoSearchModal({ onClose }) {
  const { cid } = useWorkspace();
  const toast = useToast();
  const data = useAsync(() => api(`/companies/${cid}/prospects/searches`), [cid]);
  const members = useAsync(() => api(`/companies/${cid}/members`), [cid]);
  const [form, setForm] = useState(null);
  const [running, setRunning] = useState(null);
  const [run, busy] = useAction();
  const d = data.data;

  const save = async () => {
    const body = { ...form, location: form.location.trim() || null, owner_id: form.owner_id ? Number(form.owner_id) : null };
    const r = await run(() => api(`/companies/${cid}/prospects/searches${form.id ? `/${form.id}` : ""}`, { method: form.id ? "PATCH" : "POST", body }), form.id ? "Search saved" : "The AI will run this search by itself");
    if (r) { setForm(null); data.reload(); }
  };
  const toggle = async (x) => { await run(() => api(`/companies/${cid}/prospects/searches/${x.id}`, { method: "PATCH", body: { ...toForm(x), is_active: !x.is_active, location: x.location || null, owner_id: x.owner?.id || null } }), x.is_active ? "Paused" : "Turned on"); data.reload(); };
  const remove = async (x) => { if (!window.confirm("Delete this automatic search? Prospects it already found stay in your list.")) return; await run(() => api(`/companies/${cid}/prospects/searches/${x.id}`, { method: "DELETE" }), "Search deleted"); data.reload(); };
  const runNow = async (x) => {
    setRunning(x.id);
    try {
      const r = await api(`/companies/${cid}/prospects/searches/${x.id}/run`, { method: "POST", timeout: 300000 });
      if (r.error) toast(r.error, "error");
      else toast(`${r.added} new prospect${r.added === 1 ? "" : "s"} from ${r.location}${r.skipped ? ` (${r.skipped} already in your list)` : ""}`);
    } catch (e) { toast(e.message, "error"); }
    setRunning(null); data.reload();
  };
  const toForm = (x) => ({ id: x.id, need: x.need, category: x.category, location: x.location || "", count: x.count, days: x.days, owner_id: x.owner?.id || "", is_active: x.is_active });
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const flipDay = (i) => setForm((f) => { const has = f.days.includes(String(i)); const next = has ? f.days.replace(String(i), "") : [...f.days, String(i)].sort().join(""); return { ...f, days: next || f.days }; });

  return (
    <Modal wide className="job-modal" title={form ? (form.id ? "Edit automatic search" : "New automatic search") : "Automatic searches"} icon="refresh"
      sub={form ? "It runs once a day on the days you pick, adds new businesses to Found, and tells the owner." : `${d?.ai_names?.find || "The AI"} looks for new clients across the ${d?.region || "US"} every day by itself. New businesses land in Found.`}
      onClose={onClose}
      footer={form ? <><button className="btn" onClick={() => setForm(null)}>Back</button><span className="grow" /><button className="btn primary" disabled={busy || form.category.trim().length < 2} onClick={save}><Icon name="check" />{form.id ? "Save" : "Start searching"}</button></>
        : <><button className="btn" onClick={onClose}>Close</button><span className="grow" /><button className="btn primary" onClick={() => setForm({ ...BLANK_SEARCH })}><Icon name="plus" />New search</button></>}>
      {d && !d.ai && <div className="claude-err" style={{ marginBottom: 14 }}><Icon name="alert" size={15} /><span>The AI helper is off, so these won't run yet. Add <code>GEMINI_API_KEY</code> or <code>ANTHROPIC_API_KEY</code> to <code>backend/.env</code> and restart the server and worker.</span></div>}
      {form ? (
        <div className="form-grid">
          <div className="field full"><span>Look for businesses with</span>
            <div className="need-pick">{NEEDS.map((n) => (
              <button type="button" key={n.key} className={form.need === n.key ? "on" : ""} aria-pressed={form.need === n.key} onClick={() => setForm((f) => ({ ...f, need: n.key }))}>
                <Icon name={n.icon} size={16} /><b>{n.label}</b><small>{n.hint}</small>
              </button>
            ))}</div>
          </div>
          <div className="field full"><span>Type of business</span>
            <input className="input" value={form.category} onChange={set("category")} />
            <div className="chips" style={{ marginTop: 8 }}>{CATEGORIES.map((c) => <button type="button" key={c} className={`chip ${form.category === c ? "on" : ""}`} onClick={() => setForm((f) => ({ ...f, category: c }))}>{c}</button>)}</div>
          </div>
          <div className="field full"><span>Where</span>
            <input className="input" value={form.location} onChange={set("location")} placeholder="Leave empty for anywhere in the US" />
            <small className="help">{form.location.trim() ? "It searches this place every time." : "It moves to a different US city each run: Atlanta, Houston, Dallas, Charlotte, Phoenix and 45 more."}</small>
          </div>
          <Field label="Days">
            <div className="day-pick">{DAYS.map((x, i) => <button type="button" key={x} className={form.days.includes(String(i)) ? "on" : ""} aria-pressed={form.days.includes(String(i))} onClick={() => flipDay(i)}>{x}</button>)}</div>
          </Field>
          <Field label="Businesses per run"><div className="prio-pick">{[5, 10, 15].map((n) => <button key={n} type="button" className={form.count === n ? "on" : ""} style={{ "--c": "var(--pick)" }} onClick={() => setForm((f) => ({ ...f, count: n }))}>{n}</button>)}</div></Field>
          <Field label="Give new prospects to" className="full"><select className="select" value={form.owner_id} onChange={set("owner_id")}><option value="">Nobody (I'll get the alert)</option>{(members.data || []).map((m) => <option key={m.user.id} value={m.user.id}>{m.user.full_name}</option>)}</select></Field>
        </div>
      ) : data.loading && !d ? <Loading /> : !d?.searches.length ? (
        <Empty title="No automatic searches yet">Add one and the AI will look for new clients every day: for example, any small business with no website, anywhere in the US.</Empty>
      ) : (
        <div className="auto-list">
          {d.searches.map((x) => (
            <div key={x.id} className={`auto-row ${x.is_active ? "" : "off"}`}>
              <button className="switch" role="switch" aria-checked={x.is_active} aria-label={x.is_active ? "Pause" : "Turn on"} disabled={busy} onClick={() => toggle(x)} />
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="row wrap" style={{ gap: 8 }}><b>{x.category}</b><span className={`pflag ${x.need === "hiring" ? "hire" : "warn"}`}><Icon name={NEED[x.need]?.icon || "globe"} size={11} />{NEED[x.need]?.short}</span></div>
                <div className="small faint">
                  {x.location || <>Anywhere in the US · next: {x.next_location}</>} · {daysText(x.days)} · {x.count} per run{x.owner ? ` · for ${x.owner.full_name}` : ""}
                </div>
                <div className="tiny faint" style={{ marginTop: 3 }}>
                  {running === x.id ? "Searching now… this takes one to two minutes."
                    : x.last_error ? <span className="danger-text">Last run ({relTime(x.last_run_at)}): {x.last_error}</span>
                    : x.last_run_at ? `Last run ${relTime(x.last_run_at)} in ${x.last_location}: ${x.last_added} new · ${x.total_added} found in total`
                    : "Hasn't run yet"}
                </div>
              </div>
              <button className="btn sm ai-btn" disabled={!d.ai || running != null} onClick={() => runNow(x)}>{running === x.id ? <span className="spinner" /> : <Icon name="sparkle" size={14} />}Run now</button>
              <MoreMenu label="More">
                <button role="menuitem" onClick={() => setForm(toForm(x))}><Icon name="edit" size={14} />Edit</button>
                <button role="menuitem" className="danger" onClick={() => remove(x)}><Icon name="trash" size={14} />Delete</button>
              </MoreMenu>
            </div>
          ))}
          <div className="tiny faint">Each run is one AI web search. With Gemini, Google includes some free searches each month, then charges per search; with Claude, a run costs roughly a few cents to about $1. Runs happen in the background worker, once a day per search.</div>
        </div>
      )}
    </Modal>
  );
}
