import { useState } from "react";
import { api } from "../api";
import { useSession, useWorkspace } from "../session";
import { Avatar, Card, Empty, Field, Icon, Loading, fmtDateTime, relTime, useAction, useAsync, celebrate } from "../ui";

/** Full-page step shown instead of the workspace until the member signs. */
export function AgreementGate({ company, agreement }) {
  const { user, refresh } = useSession();
  const [read, setRead] = useState(false);
  const [agree, setAgree] = useState(false);
  const [signature, setSignature] = useState("");
  const [err, setErr] = useState("");
  const [run, busy] = useAction();
  const matches = signature.trim().replace(/\s+/g, " ").toLowerCase() === user.full_name.trim().replace(/\s+/g, " ").toLowerCase();
  const sign = async (e) => {
    e.preventDefault();
    setErr("");
    try {
      await run(() => api(`/companies/${company.id}/agreement/accept`, { method: "POST", body: { signature } }));
      celebrate("Agreement signed", "Welcome aboard! You can start working now.");
      refresh();
    } catch (e2) { setErr(e2.message); }
  };
  const onScroll = (e) => { const el = e.currentTarget; if (el.scrollTop + el.clientHeight >= el.scrollHeight - 24) setRead(true); };
  return (
    <div className="agreement-gate enter">
      <div className="agreement-head">
        <span className="agreement-badge"><Icon name="file" size={20} /></span>
        <div>
          <div className="eyebrow">{company.name} · version {agreement.version}</div>
          <h1>{agreement.title}</h1>
          <p className="muted">Please read and sign before you start. You only need to do this once, unless the agreement changes.</p>
        </div>
      </div>
      <div className="agreement-text prewrap" tabIndex={0} onScroll={onScroll} ref={(el) => { if (el && el.scrollHeight <= el.clientHeight + 24) setRead(true); }}>
        {agreement.body}
      </div>
      {!read && <div className="small faint agreement-hint"><Icon name="chevron" size={14} />Scroll to the end to continue</div>}
      <form className="agreement-sign" onSubmit={sign}>
        {err && <div className="alert">{err}</div>}
        <label className="check"><input type="checkbox" checked={agree} disabled={!read} onChange={(e) => setAgree(e.target.checked)} />I have read and agree to this agreement</label>
        <Field label={`Type your full name to sign: ${user.full_name}`}>
          <input className={`input signature ${matches ? "ok" : ""}`} value={signature} onChange={(e) => setSignature(e.target.value)} disabled={!agree} placeholder={user.full_name} autoComplete="name" />
        </Field>
        <button className="btn primary lg" disabled={!agree || !matches || busy}><Icon name="check" />Sign and continue</button>
      </form>
    </div>
  );
}

/** Settings tab: everyone can re-read what they signed; admins edit and see who has signed. */
export function AgreementSettings() {
  const { cid, can } = useWorkspace();
  const editor = can("company.settings");
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/agreement`), [cid]);
  if (loading) return <Loading />;
  return editor ? <AgreementEditor initial={data} onSaved={reload} /> : <MyAgreement a={data} />;
}

function MyAgreement({ a }) {
  if (!a.enabled) return <Card><Empty title="No agreement">Your company hasn't set up a work agreement.</Empty></Card>;
  return (
    <Card title={a.title} sub={`Version ${a.version}`}>
      {a.my_acceptance && <div className="alert ok" style={{ marginBottom: 12 }}>Signed by <b>{a.my_acceptance.signature}</b> on {fmtDateTime(a.my_acceptance.accepted_at)}</div>}
      <div className="prewrap" style={{ lineHeight: 1.6 }}>{a.body}</div>
    </Card>
  );
}

function AgreementEditor({ initial, onSaved }) {
  const { cid, can } = useWorkspace();
  const [f, setF] = useState({ enabled: initial.enabled, title: initial.title, body: initial.body });
  const [run, busy] = useAction();
  const sigs = useAsync(() => (can("users.view") ? api(`/companies/${cid}/agreement/signatures`) : Promise.resolve(null)), [cid, initial.version, initial.enabled]);
  const textChanged = f.title.trim() !== initial.title || f.body.trim() !== initial.body;
  const save = async () => { await run(() => api(`/companies/${cid}/agreement`, { method: "PUT", body: f }), textChanged && initial.enabled ? "Saved as a new version. Everyone will be asked to sign again." : "Agreement saved"); onSaved(); };
  const rows = sigs.data?.rows || [];
  const signed = rows.filter((r) => r.signed).length;
  return (
    <div className="grid g-main">
      <Card title="Work agreement" sub={`Version ${initial.version}${initial.updated_at ? ` · updated ${relTime(initial.updated_at)}` : ""}`}
        actions={<label className="check"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />Require signature</label>}>
        <div className="stack">
          <p className="small muted" style={{ margin: 0 }}>When required, staff and managers must read and sign this before they can use the workspace. Company administrators are exempt. Changing the wording creates a new version that everyone signs again. This is a starting template, so have it checked for your situation.</p>
          <Field label="Title"><input className="input" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Agreement text"><textarea className="textarea" style={{ minHeight: 360, lineHeight: 1.55 }} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
          {textChanged && initial.enabled && <div className="alert warn">Saving will publish version {initial.version + 1}. Everyone who signed will be asked to sign again.</div>}
          <div className="row"><button className="btn primary" disabled={busy} onClick={save}><Icon name="check" />Save agreement</button></div>
        </div>
      </Card>
      <Card title="Signatures" sub={sigs.data?.enabled ? `${signed} of ${rows.length} signed version ${sigs.data.version}` : "Turn on “Require signature” to collect signatures"} flush>
        {sigs.loading ? <Loading /> : !rows.length ? <Empty title="Nobody needs to sign" /> : (
          <ul className="list">{rows.map((r) => (
            <li key={r.user.id} className="row">
              <Avatar user={r.user} />
              <div className="grow"><div style={{ fontWeight: 600 }}>{r.user.full_name}</div><div className="small faint">{r.signed ? `Signed ${relTime(r.accepted_at)}` : r.role.replace(/_/g, " ")}</div></div>
              {r.signed ? <span className="pill ok">Signed</span> : <span className="pill warn">Waiting</span>}
            </li>
          ))}</ul>
        )}
      </Card>
    </div>
  );
}
