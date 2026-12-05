import { useEffect, useRef, useState } from "react";
import { api, tokenStore, upload } from "../api";
import { useSession, useWorkspace } from "../session";
import { Avatar, Card, Field, Icon, Loading, Modal, PageHead, PasswordInput, Tabs, useAction, useAsync } from "../ui";
import { WsMark } from "./Shell";
import { AgreementSettings } from "./Agreement";

export default function Settings() {
  const { can } = useWorkspace();
  const [tab, setTab] = useState("profile");
  const tabs = [{ value: "profile", label: "Profile" }, { value: "security", label: "Security" }, { value: "agreement", label: "Agreement" }];
  if (can("company.settings")) tabs.push({ value: "workspace", label: "Workspace & branding" }, { value: "emails", label: "Email templates" }, { value: "performance", label: "Performance metrics" });
  return (
    <>
      <PageHead title="Settings" />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "profile" && <Profile />}
      {tab === "security" && <Security />}
      {tab === "agreement" && <AgreementSettings />}
      {tab === "workspace" && <Workspace />}
      {tab === "emails" && <EmailTemplates />}
      {tab === "performance" && <Weights />}
    </>
  );
}

function Profile() {
  const { user, refresh } = useSession();
  const [f, setF] = useState({ full_name: user.full_name, job_title: user.job_title || "", phone: user.phone || "", bio: user.bio || "", timezone: user.timezone || "UTC" });
  const [run, busy] = useAction();
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <Card title="Your profile" style={{ maxWidth: 720 }}>
      <ProfilePhoto />
      <div className="form-grid">
        <Field label="Full name"><input className="input" value={f.full_name} onChange={set("full_name")} /></Field>
        <Field label="Email" help="Contact an administrator to change your email."><input className="input" value={user.email} disabled /></Field>
        <Field label="Job title"><input className="input" value={f.job_title} onChange={set("job_title")} /></Field>
        <Field label="Phone"><input className="input" value={f.phone} onChange={set("phone")} /></Field>
        <Field label="Time zone"><input className="input" value={f.timezone} onChange={set("timezone")} placeholder="e.g. Africa/Lagos" /></Field>
        <Field label="Bio" className="full"><textarea className="textarea" value={f.bio} onChange={set("bio")} /></Field>
      </div>
      <div className="row" style={{ marginTop: 16 }}><button className="btn primary" disabled={busy} onClick={async () => { await run(() => api("/auth/me", { method: "PATCH", body: f }), "Profile saved"); refresh(); }}>Save profile</button></div>
    </Card>
  );
}

const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic"];

function ProfilePhoto() {
  const { user, refresh } = useSession();
  const [run, busy] = useAction();
  const [preview, setPreview] = useState(null);
  const [progress, setProgress] = useState(null);
  const [drag, setDrag] = useState(false);
  const input = useRef();
  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);

  const pick = async (file) => {
    if (!file) return;
    if (file.type && !PHOTO_TYPES.includes(file.type)) return run(() => Promise.reject(new Error("Please choose a JPG, PNG or WebP photo")));
    if (file.size > 8 * 1024 * 1024) return run(() => Promise.reject(new Error("Photo is too large (max 8 MB)")));
    setPreview(URL.createObjectURL(file));
    setProgress(0);
    const form = new FormData();
    form.append("file", file);
    try {
      await run(() => upload("/auth/me/avatar", form, setProgress), "Profile photo updated");
      await refresh();
    } catch { /* toast already shown */ } finally {
      setPreview(null);
      setProgress(null);
      if (input.current) input.current.value = "";
    }
  };
  const remove = async () => {
    await run(() => api("/auth/me/avatar", { method: "DELETE" }), "Profile photo removed").catch(() => {});
    refresh();
  };
  const uploading = progress != null;
  return (
    <div className={`photo-picker ${drag ? "drag" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]); }}>
      <button type="button" className="photo-circle" onClick={() => input.current?.click()} disabled={uploading} aria-label="Change profile photo">
        <Avatar user={user} size="xl" src={preview || undefined} />
        <span className="photo-overlay"><Icon name="camera" size={22} /></span>
        {uploading && (
          <svg className="photo-progress" viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="47" style={{ strokeDashoffset: 295 - (295 * progress) / 100 }} />
          </svg>
        )}
      </button>
      <div className="grow">
        <div style={{ fontWeight: 650 }}>Profile photo</div>
        <div className="small muted" style={{ marginBottom: 10 }}>
          {uploading ? `Uploading… ${progress}%` : "Shown to your team on jobs, messages and reviews. JPG, PNG or WebP, up to 8 MB. Drag a photo here or choose one."}
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn sm primary" disabled={uploading || busy} onClick={() => input.current?.click()}><Icon name="camera" />{user.avatar_url ? "Change photo" : "Upload photo"}</button>
          {user.avatar_url && !uploading && <button type="button" className="btn sm ghost danger" disabled={busy} onClick={remove}><Icon name="trash" />Remove</button>}
        </div>
      </div>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic" hidden onChange={(e) => pick(e.target.files?.[0])} />
    </div>
  );
}

function Security() {
  const { user, refresh, signOut } = useSession();
  const [pw, setPw] = useState({ current_password: "", new_password: "", confirm: "" });
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState("");
  const [disable, setDisable] = useState(false);
  const [run, busy] = useAction();
  const changePw = async (e) => {
    e.preventDefault();
    if (pw.new_password !== pw.confirm) return run(() => Promise.reject(new Error("Passwords don't match")));
    const r = await run(() => api("/auth/change-password", { method: "POST", body: { current_password: pw.current_password, new_password: pw.new_password } }), "Password changed. Other sessions have been signed out.");
    tokenStore.replace(r.access_token);
    setPw({ current_password: "", new_password: "", confirm: "" });
  };
  return (
    <div className="grid g-2" style={{ alignItems: "start" }}>
      <Card title="Change password">
        <form className="stack" onSubmit={changePw}>
          <Field label="Current password"><PasswordInput autoComplete="current-password" value={pw.current_password} onChange={(e) => setPw({ ...pw, current_password: e.target.value })} /></Field>
          <Field label="New password" help="At least 10 characters with upper and lower case letters and a number."><PasswordInput autoComplete="new-password" value={pw.new_password} onChange={(e) => setPw({ ...pw, new_password: e.target.value })} /></Field>
          <Field label="Confirm new password"><PasswordInput autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
          <div><button className="btn primary" disabled={busy}>Update password</button></div>
        </form>
      </Card>
      <div className="stack" style={{ gap: 16 }}>
        <Card title="Two-factor authentication" sub="Protect your account with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password…)">
          {user.totp_enabled ? (
            <div className="stack">
              <div className="alert ok"><b>Enabled.</b> A code is required each time you sign in.</div>
              {disable ? (
                <div className="row"><input className="input" placeholder="Current 6-digit code" value={code} onChange={(e) => setCode(e.target.value)} /><button className="btn danger" disabled={busy} onClick={async () => { await run(() => api("/auth/2fa/disable", { method: "POST", body: { code } }), "Two-factor disabled"); setCode(""); setDisable(false); refresh(); }}>Disable</button></div>
              ) : <div><button className="btn danger" onClick={() => setDisable(true)}>Disable two-factor</button></div>}
            </div>
          ) : setup ? (
            <div className="stack">
              <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
                <li>In your authenticator app choose <b>Add account → Enter a setup key</b>.</li>
                <li>Enter this key (time-based):</li>
              </ol>
              <div className="code-block" style={{ fontSize: 15, letterSpacing: ".08em" }}>{setup.secret.match(/.{1,4}/g).join(" ")}</div>
              <details className="small"><summary className="muted">Setup URI (for password managers)</summary><div className="code-block" style={{ marginTop: 6 }}>{setup.otpauth_uri}</div></details>
              <Field label="Enter the 6-digit code shown in the app"><input className="input" inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} maxLength={8} /></Field>
              <div className="row"><button className="btn primary" disabled={busy} onClick={async () => { await run(() => api("/auth/2fa/enable", { method: "POST", body: { code } }), "Two-factor enabled"); setSetup(null); setCode(""); refresh(); }}>Verify & enable</button><button className="btn ghost" onClick={() => setSetup(null)}>Cancel</button></div>
            </div>
          ) : <button className="btn primary" disabled={busy} onClick={async () => setSetup(await run(() => api("/auth/2fa/setup", { method: "POST" })))}><Icon name="shield" />Set up two-factor</button>}
        </Card>
        <Card title="Sessions">
          <p className="muted" style={{ marginTop: 0 }}>Sign out of the portal on every device, including this one.</p>
          <button className="btn" onClick={async () => { await run(() => api("/auth/logout-all", { method: "POST" })); signOut(); }}>Sign out everywhere</button>
        </Card>
      </div>
    </div>
  );
}

function Workspace() {
  const { cid } = useWorkspace();
  const { refresh } = useSession();
  const { data, loading } = useAsync(() => api(`/companies/${cid}`), [cid]);
  const [f, setF] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => { if (data) setF({ name: data.name, tagline: data.tagline || "", logo_url: data.logo_url || "", primary_color: data.primary_color, accent_color: data.accent_color, email_from_name: data.email_from_name || "" }); }, [data]);
  if (loading || !f) return <Loading />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  return (
    <div className="grid g-main" style={{ alignItems: "start" }}>
      <Card title="Brand identity" sub="Used across the workspace, email notifications and exported reports">
        <div className="form-grid">
          <Field label="Company name"><input className="input" value={f.name} onChange={set("name")} /></Field>
          <Field label="Tagline"><input className="input" value={f.tagline} onChange={set("tagline")} /></Field>
          <Field label="Logo URL" className="full" help="HTTPS link to a square or wide logo (PNG/SVG). Shown in the sidebar and email header."><input className="input" value={f.logo_url} onChange={set("logo_url")} placeholder="https://" /></Field>
          <Field label="Primary colour"><div className="row"><input type="color" value={f.primary_color} onChange={set("primary_color")} style={{ width: 44, height: 36, border: 0, background: "none" }} /><input className="input mono" value={f.primary_color} onChange={set("primary_color")} /></div></Field>
          <Field label="Accent colour"><div className="row"><input type="color" value={f.accent_color} onChange={set("accent_color")} style={{ width: 44, height: 36, border: 0, background: "none" }} /><input className="input mono" value={f.accent_color} onChange={set("accent_color")} /></div></Field>
          <Field label="Email sender name" className="full"><input className="input" value={f.email_from_name} onChange={set("email_from_name")} placeholder={f.name} /></Field>
        </div>
        <div className="row" style={{ marginTop: 16 }}><button className="btn primary" disabled={busy} onClick={async () => { await run(() => api(`/companies/${cid}`, { method: "PATCH", body: { ...f, logo_url: f.logo_url || null } }), "Branding saved"); refresh(); }}>Save branding</button></div>
      </Card>
      <Card title="Preview">
        <div style={{ borderRadius: 10, overflow: "hidden", border: "1px solid var(--line)" }}>
          <div style={{ background: f.primary_color, color: "#fff", padding: 14, display: "flex", alignItems: "center", gap: 10 }}>
            <WsMark company={{ ...f, name: f.name || "?" }} />
            <div><b>{f.name}</b><div className="small" style={{ opacity: .7 }}>{f.tagline}</div></div>
          </div>
          <div style={{ padding: 14 }} className="stack">
            <button className="btn" style={{ background: f.primary_color, color: "#fff", borderColor: "transparent", alignSelf: "flex-start" }}>Primary action</button>
            <div className="progress"><i style={{ width: "62%", background: f.accent_color }} /></div>
          </div>
        </div>
      </Card>
    </div>
  );
}

function EmailTemplates() {
  const { cid } = useWorkspace();
  const { data, loading, reload } = useAsync(() => api(`/companies/${cid}/email-templates`), [cid]);
  const [edit, setEdit] = useState(null);
  const [preview, setPreview] = useState(null);
  const [run, busy] = useAction();
  if (loading) return <Loading />;
  return (
    <>
      <Card flush title="Notification emails" sub={`Variables: ${data.variables.map((v) => `{{ ${v} }}`).join("  ")}`}>
        <table className="data"><thead><tr><th>Event</th><th>Subject</th><th>Status</th><th /></tr></thead>
          <tbody>{data.templates.map((t) => (
            <tr key={t.event}><td className="cell-title">{t.label}</td><td className="mono small">{t.subject}</td><td>{t.enabled ? <span className="pill ok">Enabled</span> : <span className="pill">Off</span>}</td>
              <td style={{ textAlign: "right" }}><button className="btn sm" onClick={() => setEdit({ ...t })}>Edit</button></td></tr>
          ))}</tbody></table>
      </Card>
      {edit && (
        <Modal wide title={`Email: ${edit.label}`} onClose={() => setEdit(null)} footer={<>
          <button className="btn ghost" onClick={async () => { await run(() => api(`/companies/${cid}/email-templates/${edit.event}/reset`, { method: "POST" }), "Reset to default"); setEdit(null); reload(); }}>Reset to default</button>
          <div className="grow" />
          <button className="btn" disabled={busy} onClick={async () => setPreview(await run(() => api(`/companies/${cid}/email-templates/${edit.event}/preview`, { method: "POST", body: edit })))}>Preview</button>
          <button className="btn primary" disabled={busy} onClick={async () => { await run(() => api(`/companies/${cid}/email-templates/${edit.event}`, { method: "PUT", body: { subject: edit.subject, body_html: edit.body_html, enabled: edit.enabled } }), "Template saved"); setEdit(null); reload(); }}>Save</button>
        </>}>
          <div className="stack">
            <label className="check"><input type="checkbox" checked={edit.enabled} onChange={(e) => setEdit({ ...edit, enabled: e.target.checked })} />Send this email</label>
            <Field label="Subject"><input className="input mono" value={edit.subject} onChange={(e) => setEdit({ ...edit, subject: e.target.value })} /></Field>
            <Field label="Body (HTML)" help="Wrapped automatically in the branded layout with your logo and colours."><textarea className="textarea mono" style={{ minHeight: 220 }} value={edit.body_html} onChange={(e) => setEdit({ ...edit, body_html: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {preview && (
        <Modal wide title={preview.subject} onClose={() => setPreview(null)}>
          <iframe title="Email preview" sandbox="" srcDoc={preview.html} style={{ width: "100%", height: "60vh", border: "1px solid var(--line)", borderRadius: 8, background: "#fff" }} />
        </Modal>
      )}
    </>
  );
}

const METRIC_HELP = {
  on_time_delivery: "Share of approved work delivered on or before the deadline",
  first_pass_approval: "Share of final submissions approved without revisions",
  quality_rating: "Average manager rating (reviews and per-submission ratings)",
  completion_rate: "Completed ÷ (completed + overdue) jobs",
};

function Weights() {
  const { cid } = useWorkspace();
  const { data, loading } = useAsync(() => api(`/companies/${cid}`), [cid]);
  const [w, setW] = useState(null);
  const [run, busy] = useAction();
  useEffect(() => { if (data) setW(data.performance_weights); }, [data]);
  if (loading || !w) return <Loading />;
  const total = Object.values(w).reduce((a, b) => a + (+b || 0), 0);
  return (
    <Card title="Performance score weights" sub="Scores are a weighted average of these outcome metrics. Login time is never used." style={{ maxWidth: 720 }}>
      <div className="stack">
        {Object.entries(w).map(([k, v]) => (
          <div key={k} className="row" style={{ gap: 16 }}>
            <div className="grow"><b>{k.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase())}</b><div className="small muted">{METRIC_HELP[k]}</div></div>
            <input type="range" min="0" max="100" value={v} onChange={(e) => setW({ ...w, [k]: +e.target.value })} style={{ width: 180, accentColor: "var(--brand)" }} aria-label={k} />
            <span className="mono" style={{ width: 70, textAlign: "right" }}>{v} · {total ? Math.round((v / total) * 100) : 0}%</span>
          </div>
        ))}
        <div className="row"><button className="btn primary" disabled={busy || total <= 0} onClick={() => run(() => api(`/companies/${cid}`, { method: "PATCH", body: { performance_weights: w } }), "Weights saved")}>Save weights</button><button className="btn ghost" onClick={() => setW(data.default_performance_weights)}>Restore defaults</button></div>
      </div>
    </Card>
  );
}
