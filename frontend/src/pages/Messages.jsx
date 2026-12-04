import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useLiveEvents, useSession, useWorkspace } from "../session";
import { Avatar, Card, Empty, Field, Icon, Loading, Modal, PageHead, Tabs, fmtDate, fmtDateTime, relTime, useAction, useAsync } from "../ui";

export default function Messages() {
  const [sp, setSp] = useSearchParams();
  const tab = sp.get("tab") || "direct";
  return (
    <>
      <PageHead title="Communication" sub="Direct messages, announcements and work reports." />
      <Tabs value={tab} onChange={(t) => setSp({ tab: t })} tabs={[{ value: "direct", label: "Messages" }, { value: "announcements", label: "Announcements" }, { value: "reports", label: "Work reports" }]} />
      {tab === "direct" && <Direct initialWith={sp.get("with")} />}
      {tab === "announcements" && <Announcements />}
      {tab === "reports" && <WorkReports />}
    </>
  );
}

function Direct({ initialWith }) {
  const { cid } = useWorkspace();
  const { user } = useSession();
  const threads = useAsync(() => api(`/companies/${cid}/messages/threads`), [cid]);
  const members = useAsync(() => api(`/companies/${cid}/members`), [cid]);
  const [other, setOther] = useState(initialWith ? +initialWith : null);
  const convo = useAsync(() => (other ? api(`/companies/${cid}/messages/${other}`) : Promise.resolve([])), [cid, other]);
  const [text, setText] = useState("");
  const [run, busy] = useAction();
  const end = useRef();
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [convo.data]);
  useLiveEvents((m) => { if (m.type === "message" && m.company_id === cid) { threads.reload(); if (m.from?.id === other) convo.reload(); } });
  const people = (members.data || []).map((m) => m.user).filter((u) => u.id !== user.id);
  const otherUser = people.find((u) => u.id === other) || threads.data?.find((t) => t.user.id === other)?.user;
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    await run(() => api(`/companies/${cid}/messages`, { method: "POST", body: { recipient_id: other, body: text } }));
    setText(""); convo.reload(); threads.reload();
  };
  return (
    <div className="grid" style={{ gridTemplateColumns: "minmax(240px, 320px) minmax(0, 1fr)" }}>
      <Card flush title="Conversations" actions={
        <select className="select" style={{ height: 30, width: 150 }} value="" onChange={(e) => e.target.value && setOther(+e.target.value)} aria-label="New message"><option value="">New message…</option>{people.map((u) => <option key={u.id} value={u.id}>{u.full_name}</option>)}</select>
      }>
        {threads.loading ? <Loading /> : !threads.data.length ? <Empty title="No conversations yet" /> : (
          <ul className="list">{threads.data.map((t) => (
            <li key={t.user.id} className="click row" style={{ background: t.user.id === other ? "var(--surface-sunken)" : undefined }} onClick={() => setOther(t.user.id)}>
              <Avatar user={t.user} />
              <div className="grow"><div className="spread"><b className="small">{t.user.full_name}</b><span className="small faint">{relTime(t.last_at)}</span></div><div className="small muted" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.last}</div></div>
              {t.unread > 0 && <span className="pill bad nodot">{t.unread}</span>}
            </li>
          ))}</ul>
        )}
      </Card>
      <Card flush title={otherUser ? otherUser.full_name : "Select a conversation"}>
        {!other ? <Empty title="Pick someone to message" /> : (
          <div style={{ display: "flex", flexDirection: "column", height: "60vh" }}>
            <div style={{ flex: 1, overflowY: "auto", padding: 18, display: "flex", flexDirection: "column", gap: 8 }}>
              {(convo.data || []).map((m) => {
                const mine = m.sender_id === user.id;
                return (
                  <div key={m.id} style={{ alignSelf: mine ? "flex-end" : "flex-start", maxWidth: "72%" }}>
                    <div className="prewrap" style={{ background: mine ? "var(--brand)" : "var(--surface-sunken)", color: mine ? "var(--brand-ink)" : undefined, padding: "8px 12px", borderRadius: 10 }}>{m.body}</div>
                    <div className="small faint" style={{ textAlign: mine ? "right" : "left" }}>{fmtDateTime(m.created_at)}</div>
                  </div>
                );
              })}
              <div ref={end} />
            </div>
            <form className="row" style={{ padding: 12, borderTop: "1px solid var(--line)" }} onSubmit={send}>
              <input className="input grow" placeholder="Write a message…" value={text} onChange={(e) => setText(e.target.value)} autoFocus />
              <button className="btn primary" disabled={busy}><Icon name="send" />Send</button>
            </form>
          </div>
        )}
      </Card>
    </div>
  );
}

function Announcements() {
  const { cid, can } = useWorkspace();
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/announcements`), [cid]);
  const depts = useAsync(() => api(`/companies/${cid}/departments`), [cid]);
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ title: "", body: "", department_id: "", pinned: false });
  const [run, busy] = useAction();
  return (
    <>
      {can("announcements.create") && <div className="filters"><div className="grow" /><button className="btn primary" onClick={() => setOpen(true)}><Icon name="megaphone" />New announcement</button></div>}
      {loading ? <Loading /> : !data.length ? <Card><Empty title="No announcements" /></Card> : (
        <div className="stack">{data.map((a) => (
          <Card key={a.id}>
            <div className="spread"><h3 style={{ fontSize: 16 }}>{a.pinned && <span className="pill info nodot" style={{ marginRight: 8 }}>Pinned</span>}{a.title}</h3>
              {can("announcements.create") && <button className="btn sm ghost danger" onClick={async () => { await run(() => api(`/companies/${cid}/announcements/${a.id}`, { method: "DELETE" })); reload(); }}>Delete</button>}</div>
            <div className="prewrap" style={{ margin: "8px 0" }}>{a.body}</div>
            <div className="small faint">{a.author?.full_name} · {fmtDate(a.created_at)}{a.department_id ? ` · ${depts.data?.find((d) => d.id === a.department_id)?.name || "Department"}` : " · Everyone"}</div>
          </Card>
        ))}</div>
      )}
      {open && (
        <Modal title="New announcement" onClose={() => setOpen(false)} footer={<><button className="btn" onClick={() => setOpen(false)}>Cancel</button><button className="btn primary" disabled={busy || !f.title || !f.body} onClick={async () => { await run(() => api(`/companies/${cid}/announcements`, { method: "POST", body: { ...f, department_id: f.department_id ? +f.department_id : null } }), "Announcement published"); setOpen(false); setF({ title: "", body: "", department_id: "", pinned: false }); reload(); }}>Publish</button></>}>
          <div className="stack">
            <Field label="Title"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
            <Field label="Message"><textarea className="textarea" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
            <Field label="Audience"><select className="select" value={f.department_id} onChange={(e) => setF({ ...f, department_id: e.target.value })}><option value="">Everyone in the workspace</option>{(depts.data || []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
            <label className="check"><input type="checkbox" checked={f.pinned} onChange={(e) => setF({ ...f, pinned: e.target.checked })} />Pin to top</label>
          </div>
        </Modal>
      )}
    </>
  );
}

function WorkReports() {
  const { cid, can } = useWorkspace();
  const today = new Date().toISOString().slice(0, 10);
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/work-reports`), [cid]);
  const [f, setF] = useState({ period: "daily", report_date: today, summary: "", blockers: "", next_steps: "", hours_worked: "" });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="grid g-main">
      <Card title={can("performance.view_all") ? "Team work reports" : "My reports"} flush>
        {loading ? <Loading /> : !data.length ? <Empty title="No reports yet" /> : (
          <ul className="list">{data.map((r) => (
            <li key={r.id}>
              <div className="spread"><div className="row"><Avatar user={r.user} /><b>{r.user.full_name}</b><span className="tag">{r.period}</span></div><span className="small faint">{fmtDate(r.report_date)}{r.hours_worked ? ` · ${r.hours_worked} h` : ""}</span></div>
              <div className="prewrap" style={{ marginTop: 6 }}>{r.summary}</div>
              {r.blockers && <div className="small" style={{ marginTop: 4 }}><span className="muted">Blockers:</span> {r.blockers}</div>}
              {r.next_steps && <div className="small"><span className="muted">Next:</span> {r.next_steps}</div>}
            </li>
          ))}</ul>
        )}
      </Card>
      <Card title="Submit a report">
        <form className="stack" onSubmit={async (e) => { e.preventDefault(); await run(() => api(`/companies/${cid}/work-reports`, { method: "POST", body: { ...f, hours_worked: f.hours_worked === "" ? null : +f.hours_worked } }), "Report submitted"); setF({ ...f, summary: "", blockers: "", next_steps: "", hours_worked: "" }); reload(); }}>
          <div className="row"><div className="seg"><button type="button" className={f.period === "daily" ? "on" : ""} onClick={() => setF({ ...f, period: "daily" })}>Daily</button><button type="button" className={f.period === "weekly" ? "on" : ""} onClick={() => setF({ ...f, period: "weekly" })}>Weekly</button></div><input type="date" className="input" max={today} value={f.report_date} onChange={set("report_date")} /></div>
          <Field label="What did you complete?"><textarea className="textarea" value={f.summary} onChange={set("summary")} required minLength={3} /></Field>
          <Field label="Blockers"><textarea className="textarea" style={{ minHeight: 56 }} value={f.blockers} onChange={set("blockers")} /></Field>
          <Field label="Next steps"><textarea className="textarea" style={{ minHeight: 56 }} value={f.next_steps} onChange={set("next_steps")} /></Field>
          <Field label="Hours (optional)"><input type="number" min="0" step="0.5" className="input" value={f.hours_worked} onChange={set("hours_worked")} /></Field>
          <button className="btn primary" disabled={busy}>Submit report</button>
        </form>
      </Card>
    </div>
  );
}
