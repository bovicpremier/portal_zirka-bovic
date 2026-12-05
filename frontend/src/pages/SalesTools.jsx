// Sales tools around Prospects: today's emails, who has access, packages, proposals,
// won → client setup, website previews and the weekly report.
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, download } from "../api";
import { useWorkspace } from "../session";
import { Avatar, Empty, Field, Icon, Loading, Modal, relTime, useAction, useAsync, useToast } from "../ui";

const money = (n) => (n || n === 0 ? `$${Number(n).toLocaleString()}` : "Ask us");

// ------------------------------------------------------------------ today's emails
export function QueueModal({ manage, onClose, onOpen, onChanged }) {
  const { cid } = useWorkspace();
  const [everyone, setEveryone] = useState(false);
  const q = useAsync(() => api(`/companies/${cid}/prospects/queue`, { params: { everyone: everyone || undefined } }), [cid, everyone]);
  const [openId, setOpenId] = useState(null);
  const [gone, setGone] = useState(new Set());
  const d = q.data;
  const items = (d?.items || []).filter((x) => !gone.has(x.prospect.id));
  const drafted = items.filter((x) => x.draft).length;
  const done = (id) => { setGone((s) => new Set(s).add(id)); setOpenId(null); onChanged(); };
  useEffect(() => { if (!openId && items.length) setOpenId(items[0].prospect.id); }, [items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const blocked = d && (!d.address ? "Sales emails need your business mailing address. The super admin can add it in Admin → System." : null);
  return (
    <Modal wide className="job-modal" title="Today's emails" icon="mail" onClose={onClose}
      sub={d ? `${items.length} to send${drafted ? ` · ${drafted} already written by AI` : ""} · ${d.sent_today} of ${d.limit} sent today` : "Prospects due a first email or a follow-up"}
      footer={<><button className="btn" onClick={onClose}>Close</button><span className="grow" />
        {manage && <label className="row small" style={{ gap: 6 }}><input type="checkbox" checked={everyone} onChange={(e) => setEveryone(e.target.checked)} />Everyone's, not just mine</label>}</>}>
      {blocked && <div className="claude-err" style={{ marginBottom: 12 }}><Icon name="alert" size={15} /><span>{blocked}</span></div>}
      {d && !d.live && !blocked && <div className="note-bar" style={{ marginBottom: 12 }}><Icon name="alert" size={15} /><span>Email sending isn't switched on yet, so emails are saved but not delivered. The super admin can add the sending key in Admin → System.</span></div>}
      {q.loading && !d ? <Loading /> : !items.length ? (
        <Empty title="Nothing to send today">New prospects with an email address, and follow-ups that are due, show up here. The AI writes the first draft for each one early every morning.</Empty>
      ) : (
        <div className="queue">
          {items.map((x) => (
            <QueueItem key={x.prospect.id} x={x} ai={d.ai} open={openId === x.prospect.id} disabled={!!blocked}
              onToggle={() => setOpenId(openId === x.prospect.id ? null : x.prospect.id)} onOpen={() => onOpen(x.prospect.id)} onDone={() => done(x.prospect.id)} />
          ))}
        </div>
      )}
    </Modal>
  );
}

function QueueItem({ x, ai, open, disabled, onToggle, onOpen, onDone }) {
  const { cid } = useWorkspace();
  const toast = useToast();
  const p = x.prospect;
  const [draft, setDraft] = useState(x.draft);
  const [subject, setSubject] = useState(x.draft?.subject || "");
  const [body, setBody] = useState(x.draft?.body || "");
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const follow = p.last_contacted_at != null;
  const write = async () => {
    setBusy("write"); setErr(null);
    try { const r = await api(`/companies/${cid}/prospects/${p.id}/queue/write`, { method: "POST", timeout: 120000 }); setDraft(r); setSubject(r.subject); setBody(r.body); }
    catch (e) { setErr(e.message); } finally { setBusy(null); }
  };
  const send = async () => {
    setBusy("send"); setErr(null);
    try {
      const r = await api(`/companies/${cid}/prospects/${p.id}/email`, { method: "POST", body: { subject: subject.trim(), body, follow_up_days: follow ? 7 : 3 } });
      toast(r.mail_live ? `Sent to ${p.email}` : "Saved, but not delivered: email sending isn't switched on yet", r.mail_live ? undefined : "error");
      onDone();
    } catch (e) { setErr(e.message); setBusy(null); }
  };
  const skip = async (days) => {
    setBusy("skip");
    try { await api(`/companies/${cid}/prospects/${p.id}/queue/skip`, { method: "POST", body: { days } }); toast(days === 1 ? "Moved to tomorrow" : `Moved ${days} days ahead`); onDone(); }
    catch (e) { setErr(e.message); setBusy(null); }
  };
  const ok = subject.trim().length >= 3 && body.trim().length >= 20;
  return (
    <article className={`q-item ${open ? "open" : ""}`}>
      <button className="q-head" onClick={onToggle} aria-expanded={open}>
        <span className={`q-dot ${draft ? "ready" : ""}`} aria-hidden />
        <span className="grow" style={{ minWidth: 0 }}>
          <b>{p.name}</b>
          <span className="small faint">{follow ? "Follow-up" : "First email"} · {p.email}{p.owner ? ` · ${p.owner.full_name}` : ""}</span>
        </span>
        <span className={`chip-tag ${draft ? "ok" : ""}`}>{draft ? `Written by ${draft.written_by || "AI"}` : "Not written yet"}</span>
        <Icon name="chevron" size={15} className="q-chev" />
      </button>
      {open && (
        <div className="q-body swing-in">
          {!draft && !subject && !body ? (
            <div className="q-empty">
              {ai ? <button className="btn ai-btn" disabled={busy === "write"} onClick={write}>{busy === "write" ? <span className="spinner sm" /> : <Icon name="sparkle" size={14} />}{busy === "write" ? "Writing…" : "Write it with AI"}</button> : null}
              <button className="btn" onClick={() => { setSubject(follow ? `Following up, ${p.name}` : `A quick idea for ${p.name}`); setBody(""); setDraft({ manual: true }); }}><Icon name="edit" size={14} />Write it myself</button>
            </div>
          ) : (
            <>
              <Field label="Subject"><input className="input" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} /></Field>
              <Field label="Message" help="Your mailing address and an unsubscribe link are added automatically. Replies come to your own inbox.">
                <textarea className="textarea" rows={9} value={body} onChange={(e) => setBody(e.target.value)} />
              </Field>
            </>
          )}
          {err && <div className="claude-err"><Icon name="alert" size={15} />{err}</div>}
          <div className="q-actions">
            <button className="btn sm ghost" onClick={onOpen}><Icon name="external" size={14} />Open prospect</button>
            <span className="grow" />
            <button className="btn sm" disabled={!!busy} onClick={() => skip(1)}>Tomorrow</button>
            <button className="btn sm" disabled={!!busy} onClick={() => skip(7)}>Next week</button>
            {(draft || body) && <button className="btn sm primary" disabled={!ok || !!busy || disabled} onClick={send}>{busy === "send" ? <span className="spinner sm" /> : <Icon name="send" size={14} />}Send</button>}
          </div>
        </div>
      )}
    </article>
  );
}

// ------------------------------------------------------------------ who has access (admins)
const FEATURES = [
  { key: "sales.use", label: "Prospects", hint: "Pipeline, calls, notes, proposals" },
  { key: "sales.ai", label: "AI helper", hint: "Find businesses, write, website previews" },
  { key: "sales.email", label: "Send emails", hint: "From the portal, with today's queue" },
  { key: "sales.report", label: "Weekly report", hint: "Emailed every Monday" },
];

export function AccessModal({ onClose }) {
  const { cid, company } = useWorkspace();
  return (
    <Modal wide className="job-modal" title="Who can use sales features" icon="lock" onClose={onClose}
      sub={`${company?.name || "This workspace"}: switch features on for the people you choose. They see the change the next time they open the page.`}
      footer={<button className="btn primary" onClick={onClose}>Done</button>}>
      <AccessTable cid={cid} />
    </Modal>
  );
}

export function AccessTable({ cid }) {
  const members = useAsync(() => api(`/companies/${cid}/members`), [cid]);
  const [rows, setRows] = useState(null);
  const [saving, setSaving] = useState(null);
  const toast = useToast();
  useEffect(() => { if (members.data) setRows(members.data); }, [members.data]);
  const flip = async (m, key) => {
    const has = new Set(m.features || []);
    if (has.has(key)) { has.delete(key); if (key === "sales.use") { has.delete("sales.ai"); has.delete("sales.email"); } }
    else has.add(key);
    setSaving(m.membership_id);
    try {
      const r = await api(`/companies/${cid}/members/${m.membership_id}/features`, { method: "PUT", body: { features: [...has] } });
      setRows((rs) => rs.map((x) => (x.membership_id === m.membership_id ? r : x)));
    } catch (e) { toast(e.message, "error"); }
    setSaving(null);
  };
  const people = (rows || []).filter((m) => m.is_active);
  return (
    <>
      {!rows ? <Loading /> : !people.length ? <Empty title="No people in this workspace yet" /> : (
        <div className="access">
          <div className="access-head" aria-hidden><span>Person</span>{FEATURES.map((f) => <span key={f.key} title={f.hint}>{f.label}</span>)}</div>
          {people.map((m) => {
            return (
              <div key={m.membership_id} className={`access-row ${saving === m.membership_id ? "saving" : ""}`}>
                <span className="access-who"><Avatar user={m.user} /><span style={{ minWidth: 0 }}><b>{m.user.full_name}</b><small className="faint">{m.role_label}</small></span></span>
                {FEATURES.map((f) => {
                  const on = (m.features || []).includes(f.key);
                  const needsBase = (f.key === "sales.ai" || f.key === "sales.email") && !(m.features || []).includes("sales.use");
                  return (
                    <span key={f.key} className="access-cell" data-label={f.label}>
                      <button className="switch" role="switch" aria-checked={on} aria-label={`${f.label} for ${m.user.full_name}`}
                        disabled={saving === m.membership_id} title={needsBase ? "Also switches on Prospects" : f.hint}
                        onClick={() => flip(m, f.key)} />
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ packages (price list for proposals)
export function PackagesModal({ onClose }) {
  const { cid } = useWorkspace();
  const data = useAsync(() => api(`/companies/${cid}/prospects/packages`), [cid]);
  const [list, setList] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => { if (data.data) setList(data.data.packages.map((p) => ({ ...p, price: p.price ?? "", text: (p.items || []).join("\n") }))); }, [data.data]);
  const edit = data.data?.can_edit;
  const set = (i, k, v) => setList((l) => l.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
  const save = async () => {
    const packages = list.filter((p) => p.name.trim()).map((p) => ({ name: p.name.trim(), price: p.price === "" ? null : Number(p.price), period: p.period, items: p.text.split("\n") }));
    const r = await run(() => api(`/companies/${cid}/prospects/packages`, { method: "PUT", body: { packages } }), "Packages saved");
    if (r) onClose();
  };
  return (
    <Modal wide className="job-modal" title="Packages and prices" icon="layers" onClose={onClose}
      sub={edit ? "What you sell and for how much. Proposals are built from these." : "What we sell. A manager sets the prices."}
      footer={edit ? <><button className="btn" onClick={onClose}>Cancel</button><span className="grow" />
        <button className="btn" onClick={() => setList((l) => [...l, { name: "", price: "", period: "month", text: "" }])} disabled={(list || []).length >= 12}><Icon name="plus" />Add package</button>
        <button className="btn primary" disabled={busy} onClick={save}><Icon name="check" />Save</button></> : <button className="btn" onClick={onClose}>Close</button>}>
      {!list ? <Loading /> : (
        <div className="pk-list">
          {list.map((p, i) => (
            <div key={i} className="pk-card">
              {edit ? (
                <>
                  <div className="pk-top">
                    <input className="input pk-name" value={p.name} onChange={(e) => set(i, "name", e.target.value)} placeholder="Package name" aria-label="Package name" />
                    <div className="pk-price"><span>$</span><input className="input" inputMode="decimal" value={p.price} onChange={(e) => set(i, "price", e.target.value.replace(/[^\d.]/g, ""))} placeholder="Price" aria-label="Price" /></div>
                    <select className="select" value={p.period} onChange={(e) => set(i, "period", e.target.value)} aria-label="Billed"><option value="month">a month</option><option value="one-time">one-time</option></select>
                    <button className="icon-btn" title="Remove" aria-label="Remove package" onClick={() => setList((l) => l.filter((_, j) => j !== i))}><Icon name="trash" size={15} /></button>
                  </div>
                  <textarea className="textarea short" rows={4} value={p.text} onChange={(e) => set(i, "text", e.target.value)} placeholder="What's included, one per line" aria-label="What's included" />
                </>
              ) : (
                <>
                  <div className="spread"><b>{p.name}</b><b>{money(p.price === "" ? null : p.price)}{p.period === "month" && p.price !== "" ? " / month" : ""}</b></div>
                  <ul>{(p.items || []).map((t, j) => <li key={j}>{t}</li>)}</ul>
                </>
              )}
            </div>
          ))}
          {edit && list.some((p) => p.price === "") && <div className="tiny faint">Packages without a price show “Ask us” on proposals.</div>}
        </div>
      )}
    </Modal>
  );
}

export function ProposalModal({ p, onClose, onDone }) {
  const { cid } = useWorkspace();
  const data = useAsync(() => api(`/companies/${cid}/prospects/packages`), [cid]);
  const pk = data.data?.packages || [];
  const [picked, setPicked] = useState(null);
  const [note, setNote] = useState("");
  const [days, setDays] = useState(30);
  const [run, busy] = useAction();
  const suggested = useMemo(() => new Set(pk.map((x, i) => {
    const n = x.name.toLowerCase();
    if (p.need === "hiring") return /social|content|manage/.test(n) ? i : null;
    if (!p.has_website && /web/.test(n)) return i;
    if (!p.has_social && /social|found|google/.test(n)) return i;
    return null;
  }).filter((x) => x != null)), [pk, p]);
  const sel = picked || suggested;
  const toggle = (i) => setPicked(() => { const s = new Set(sel); s.has(i) ? s.delete(i) : s.add(i); return s; });
  const total = [...sel].reduce((a, i) => { const x = pk[i]; if (!x || x.price == null) return a; a[x.period === "month" ? "m" : "o"] += Number(x.price); return a; }, { m: 0, o: 0 });
  const make = async () => {
    const r = await run(() => download(`/companies/${cid}/prospects/${p.id}/proposal`, `Proposal-${p.name}.pdf`, { body: { packages: [...sel].sort(), note: note.trim() || null, valid_days: days } }), "Proposal downloaded");
    if (r !== undefined) onDone();
  };
  return (
    <Modal wide title={`Proposal for ${p.name}`} icon="file" onClose={onClose} sub="Pick what to offer. You get a branded PDF to email, print or show on your phone."
      footer={<><button className="btn" onClick={onClose}>Cancel</button><span className="grow" />
        <span className="small faint">{total.o ? `${money(total.o)} setup` : ""}{total.o && total.m ? " + " : ""}{total.m ? `${money(total.m)}/month` : ""}</span>
        <button className="btn primary" disabled={busy || !sel.size} onClick={make}><Icon name="download" />Download PDF</button></>}>
      {data.loading && !data.data ? <Loading /> : (
        <div className="form-grid">
          <div className="field full"><span>Packages</span>
            <div className="pk-pick">{pk.map((x, i) => (
              <label key={i} className={`find-row ${sel.has(i) ? "on" : ""}`}>
                <input type="checkbox" checked={sel.has(i)} onChange={() => toggle(i)} />
                <div className="grow"><div className="spread"><b>{x.name}</b><span className="small">{money(x.price)}{x.period === "month" && x.price != null ? "/mo" : ""}</span></div>
                  <div className="small faint">{(x.items || []).slice(0, 3).join(" · ")}</div></div>
              </label>
            ))}</div>
          </div>
          <Field label="A personal note (optional)" className="full"><textarea className="textarea short" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1500} placeholder="e.g. Great to meet you on Tuesday. As promised, here's what we'd do first…" /></Field>
          <Field label="Valid for"><div className="chips">{[14, 30, 60].map((n) => <button key={n} type="button" className={`chip ${days === n ? "on" : ""}`} onClick={() => setDays(n)}>{n} days</button>)}</div></Field>
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ won → client
const STARTERS = [
  { key: "website", label: "Build their website" },
  { key: "google", label: "Google Business Profile" },
  { key: "social", label: "Instagram and Facebook" },
  { key: "ads", label: "30-day local ad campaign" },
  { key: "content", label: "Monthly content and management" },
];

export function ConvertModal({ p, onClose, onDone }) {
  const { cid } = useWorkspace();
  const [jobs, setJobs] = useState(() => new Set([!p.has_website && "website", "google", !p.has_social && "social", p.need === "hiring" && "content"].filter(Boolean)));
  const [days, setDays] = useState(14);
  const [run, busy] = useAction();
  const flip = (k) => setJobs((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const go = async () => {
    const r = await run(() => api(`/companies/${cid}/prospects/${p.id}/convert`, { method: "POST", body: { jobs: [...jobs], due_days: days } }), `${p.name} is set up as a client`);
    if (r) onDone(r);
  };
  return (
    <Modal title={`Set up ${p.name} as a client`} icon="briefcase" onClose={onClose}
      sub="Creates the client, a launch project, and a job for each part of the work. You assign people from Jobs."
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={go}><Icon name="check" />Set up client</button></>}>
      <div className="form-grid">
        <div className="field full"><span>Starter jobs</span>
          <div className="stack" style={{ gap: 6 }}>{STARTERS.map((s) => (
            <label key={s.key} className={`find-row ${jobs.has(s.key) ? "on" : ""}`}><input type="checkbox" checked={jobs.has(s.key)} onChange={() => flip(s.key)} /><b>{s.label}</b></label>
          ))}</div>
        </div>
        <Field label="Due in"><div className="chips">{[7, 14, 30].map((n) => <button key={n} type="button" className={`chip ${days === n ? "on" : ""}`} onClick={() => setDays(n)}>{n} days</button>)}</div></Field>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ website preview
export function WebsitePreview({ p, canMake, onChanged, onInsert }) {
  const { cid } = useWorkspace();
  const toast = useToast();
  const [making, setMaking] = useState(false);
  const [err, setErr] = useState(null);
  const [html, setHtml] = useState(null);
  const [big, setBig] = useState(false);
  const m = p.mockup;
  useEffect(() => {
    setHtml(null);
    if (m) api(`/companies/${cid}/prospects/${p.id}/mockup`).then((r) => setHtml(r.html)).catch(() => {});
  }, [cid, p.id, m?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  const make = async () => {
    setMaking(true); setErr(null);
    try { await api(`/companies/${cid}/prospects/${p.id}/mockup`, { method: "POST", timeout: 240000 }); onChanged(); toast("Website preview ready"); }
    catch (e) { setErr(e.message); } finally { setMaking(false); }
  };
  const remove = async () => {
    if (!window.confirm("Remove this preview? The link stops working.")) return;
    try { await api(`/companies/${cid}/prospects/${p.id}/mockup`, { method: "DELETE" }); onChanged(); } catch (e) { toast(e.message, "error"); }
  };
  const copy = async () => { try { await navigator.clipboard.writeText(m.url); toast("Link copied"); } catch { toast("Couldn't copy the link", "error"); } };
  if (!m && !canMake) return null;
  return (
    <section className="jd-block">
      <div className="jd-block-title"><Icon name="globe" size={14} />Free website preview</div>
      {!m ? (
        <div className="wp-empty">
          <p className="small muted" style={{ margin: 0 }}>The AI designs a one-page website with {p.name}'s name, services and reviews. Send them the link: seeing their own website is very convincing.</p>
          {making ? <div className="claude-wait"><span className="spinner sm" />Designing their page… this takes about a minute.</div>
            : <button className="btn ai-btn" onClick={make}><Icon name="sparkle" size={14} />Make a website preview</button>}
          {err && <div className="claude-err"><Icon name="alert" size={15} />{err}</div>}
        </div>
      ) : (
        <>
          <button className="wp-thumb" onClick={() => setBig(true)} aria-label="Open the website preview">
            {html ? <iframe title={`Website preview for ${p.name}`} srcDoc={html} sandbox="" tabIndex={-1} loading="lazy" /> : <span className="spinner" />}
          </button>
          <div className="small faint" style={{ marginTop: 8 }}>
            {m.views ? <><b className="ok-text">Opened {m.views} time{m.views === 1 ? "" : "s"}</b> · last {relTime(m.viewed_at)}</> : "Not opened yet"} · made {relTime(m.at)}
          </div>
          <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
            <button className="btn sm" onClick={copy}><Icon name="copy" size={14} />Copy link</button>
            {onInsert && <button className="btn sm" onClick={() => onInsert(m.url)}><Icon name="mail" size={14} />Put in an email</button>}
            <a className="btn sm ghost" href={m.url} target="_blank" rel="noreferrer noopener"><Icon name="external" size={14} />Open</a>
            {canMake && <button className="btn sm ghost" disabled={making} onClick={make}>{making ? <span className="spinner sm" /> : <Icon name="refresh" size={14} />}Remake</button>}
            {canMake && <button className="btn sm ghost danger" onClick={remove}><Icon name="trash" size={14} />Remove</button>}
          </div>
          {err && <div className="claude-err" style={{ marginTop: 8 }}><Icon name="alert" size={15} />{err}</div>}
        </>
      )}
      {big && html && (
        <Modal wide className="wp-modal" title={`Website preview: ${p.name}`} icon="globe" onClose={() => setBig(false)}
          footer={<><button className="btn" onClick={copy}><Icon name="copy" />Copy link</button><span className="grow" /><button className="btn primary" onClick={() => setBig(false)}>Done</button></>}>
          <iframe className="wp-full" title={`Website preview for ${p.name}`} srcDoc={html} sandbox="" />
        </Modal>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ weekly report
export function ReportModal({ onClose }) {
  const { cid } = useWorkspace();
  const [week, setWeek] = useState(null);
  const r = useAsync(() => api(`/companies/${cid}/prospects/report`, { params: { week } }), [cid, week]);
  const [run, busy] = useAction();
  const d = r.data;
  const shift = (n) => { const base = new Date(`${d.start}T12:00:00`); base.setDate(base.getDate() + 7 * n); setWeek(base.toISOString().slice(0, 10)); };
  const fmt = (s) => new Date(`${s}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const tiles = d ? [["New prospects", d.new], ["Contacts", d.contacts], ["Emails sent", d.emails], ["Meetings", d.meetings], ["Proposals", d.proposals], ["Won", d.won.length]] : [];
  return (
    <Modal wide title="Weekly sales report" icon="chart" onClose={onClose}
      sub={d ? `Emailed every Monday to: ${d.recipients.join(", ") || "nobody yet"}` : ""}
      footer={<><button className="btn" onClick={onClose}>Close</button><span className="grow" /><button className="btn" disabled={busy} onClick={() => run(() => api(`/companies/${cid}/prospects/report/send-me`, { method: "POST" }), "Sent to your email")}><Icon name="send" />Email last week's to me</button></>}>
      {!d ? <Loading /> : (
        <>
          <div className="row" style={{ gap: 8, marginBottom: 12 }}>
            <button className="icon-btn" aria-label="Previous week" onClick={() => shift(-1)}><Icon name="left" size={16} /></button>
            <b>{fmt(d.start)} to {fmt(d.end)}</b>
            <button className="icon-btn" aria-label="Next week" onClick={() => shift(1)} disabled={new Date(`${d.end}T12:00:00`) >= new Date()}><Icon name="right" size={16} /></button>
          </div>
          <div className="rp-tiles">{tiles.map(([l, v]) => <div key={l} className="rp-tile"><b>{v}</b><span>{l}</span></div>)}</div>
          {d.won.length > 0 && <p className="small" style={{ marginTop: 12 }}><b>New clients:</b> {d.won.map((w) => w.name + (w.value ? ` (${money(w.value)}/mo)` : "")).join(", ")}</p>}
          {d.team.length ? (
            <div className="table-wrap" style={{ marginTop: 12 }}><table className="data">
              <thead><tr><th>Person</th><th className="num">Contacts</th><th className="num">Emails</th><th className="num">Meetings</th><th className="num">Won</th></tr></thead>
              <tbody>{d.team.map((t) => <tr key={t.name}><td>{t.name}</td><td className="num">{t.contacts}</td><td className="num">{t.emails}</td><td className="num">{t.meetings}</td><td className="num">{t.won}</td></tr>)}</tbody>
            </table></div>
          ) : <p className="small muted">No calls, visits or emails logged this week.</p>}
        </>
      )}
    </Modal>
  );
}

export function ProjectLink({ p }) {
  const { cid } = useWorkspace();
  if (!p.project_id) return null;
  return <Link className="btn sm" to={`/c/${cid}/projects/${p.project_id}`}><Icon name="folder" size={14} />Open launch project</Link>;
}
