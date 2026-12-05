import { useEffect, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { takeSignOutReason, useSession } from "../session";
import { Field, Icon, PasswordInput } from "../ui";
import { FestiveBadge } from "../season";

function Layout({ children }) {
  return (
    <div className="auth">
      <aside className="auth-art">
        <div className="auth-brands">
          <div className="auth-logo"><img src="/logos/zirka-logo.png" alt="ZIRKA Digital Solutions" /></div>
          <div className="auth-logo light"><img src="/logos/bovic-logo.png" alt="Bovic Premier Cleaning & Painting" /></div>
        </div>
        <div>
          <FestiveBadge Icon={Icon} text="Season's greetings from ZIRKA & BOVIC" />
          <h2>Every assignment, review and approval — in one place.</h2>
          <p style={{ opacity: .65, maxWidth: 460, marginTop: 14 }}>The workforce portal for staff, freelancers and project teams across both companies.</p>
        </div>
        <div className="small" style={{ opacity: .45 }}>Secure access · Two-factor authentication · Audit-logged</div>
      </aside>
      <main className="auth-form">
        <div className="auth-mobile-brands" aria-hidden="true">
          <span className="dark"><img src="/logos/zirka-logo.png" alt="" /></span><span><img src="/logos/bovic-logo.png" alt="" /></span>
        </div>
        {children}
      </main>
    </div>
  );
}

export function Login() {
  const { user, signIn } = useSession();
  const nav = useNavigate();
  const loc = useLocation();
  const [form, setForm] = useState({ email: "", password: "", remember: false });
  const [challenge, setChallenge] = useState(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState(takeSignOutReason);
  const [busy, setBusy] = useState(false);
  if (user) return <Navigate to={loc.state?.from || "/"} replace />;

  const submit = async (e) => {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      if (challenge) {
        const r = await api("/auth/login/2fa", { method: "POST", body: { challenge_token: challenge, code } });
        signIn(r, form.remember);
      } else {
        const r = await api("/auth/login", { method: "POST", body: { email: form.email, password: form.password } });
        if (r.two_factor_required) { setChallenge(r.challenge_token); setBusy(false); return; }
        signIn(r, form.remember);
      }
      nav(loc.state?.from || "/", { replace: true });
    } catch (e2) {
      setErr(e2.message);
      if (e2.status === 401 && challenge && /expired/i.test(e2.message)) setChallenge(null);
    } finally { setBusy(false); }
  };

  return (
    <Layout>
      <form onSubmit={submit} noValidate>
        <div>
          <h1>{challenge ? "Two-step verification" : "Sign in"}</h1>
          <p className="muted" style={{ margin: "6px 0 0" }}>{challenge ? "Enter the 6-digit code from your authenticator app." : "Use the email address your administrator invited."}</p>
        </div>
        {err && <div className="alert" role="alert">{err}</div>}
        {challenge ? (
          <Field label="Authentication code">
            <input className="input" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} maxLength={10} style={{ letterSpacing: ".3em", fontSize: 18, height: 44 }} />
          </Field>
        ) : (
          <>
            <Field label="Email"><input className="input" type="email" autoComplete="email" autoFocus required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Password"><PasswordInput autoComplete="current-password" required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            <div className="spread">
              <label className="check"><input type="checkbox" checked={form.remember} onChange={(e) => setForm({ ...form, remember: e.target.checked })} />Keep me signed in</label>
              <Link to="/forgot-password" className="small" style={{ color: "var(--info)" }}>Forgot password?</Link>
            </div>
          </>
        )}
        <button className="btn primary block" style={{ height: 40 }} disabled={busy}>{busy ? "Signing in…" : challenge ? "Verify" : "Sign in"}</button>
        {challenge && <button type="button" className="btn ghost" onClick={() => { setChallenge(null); setCode(""); }}>Back</button>}
      </form>
    </Layout>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setBusy(true);
    try { await api("/auth/forgot-password", { method: "POST", body: { email } }); setDone(true); } finally { setBusy(false); }
  };
  return (
    <Layout>
      <form onSubmit={submit}>
        <div><h1>Reset password</h1><p className="muted" style={{ margin: "6px 0 0" }}>We'll email you a link to choose a new password.</p></div>
        {done ? <div className="alert ok">If that email is registered, a reset link is on its way. It expires in one hour.</div> : (
          <>
            <Field label="Email"><input className="input" type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <button className="btn primary block" disabled={busy}>Send reset link</button>
          </>
        )}
        <Link to="/login" className="small muted">← Back to sign in</Link>
      </form>
    </Layout>
  );
}

const PW_HELP = "At least 10 characters, with upper and lower case letters and a number.";

export function ResetPassword() {
  const [sp] = useSearchParams();
  const nav = useNavigate();
  const [pw, setPw] = useState(""); const [pw2, setPw2] = useState("");
  const [err, setErr] = useState(""); const [ok, setOk] = useState(false);
  const submit = async (e) => {
    e.preventDefault(); setErr("");
    if (pw !== pw2) return setErr("Passwords don't match");
    try { await api("/auth/reset-password", { method: "POST", body: { token: sp.get("token"), new_password: pw } }); setOk(true); setTimeout(() => nav("/login"), 1500); }
    catch (e2) { setErr(e2.message); }
  };
  return (
    <Layout>
      <form onSubmit={submit}>
        <h1>Choose a new password</h1>
        {err && <div className="alert">{err}</div>}
        {ok ? <div className="alert ok">Password updated. Redirecting to sign in…</div> : (
          <>
            <Field label="New password" help={PW_HELP}><PasswordInput autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
            <Field label="Confirm password"><PasswordInput autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
            <button className="btn primary block">Update password</button>
          </>
        )}
      </form>
    </Layout>
  );
}

export function AcceptInvite() {
  const [sp] = useSearchParams();
  const token = sp.get("token");
  const { signIn } = useSession();
  const nav = useNavigate();
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState("");
  const [form, setForm] = useState({ full_name: "", password: "", password2: "" });
  useEffect(() => {
    api(`/auth/invitations/${encodeURIComponent(token || "")}`).then((i) => { setInfo(i); setForm((f) => ({ ...f, full_name: i.full_name || "" })); }).catch((e) => setErr(e.message));
  }, [token]);
  const submit = async (e) => {
    e.preventDefault(); setErr("");
    if (!info.existing_account && form.password !== form.password2) return setErr("Passwords don't match");
    try {
      const r = await api("/auth/invitations/accept", { method: "POST", body: { token, full_name: form.full_name || "Member", password: form.password } });
      signIn(r, false);
      nav(`/c/${info.company.id}`, { replace: true });
    } catch (e2) { setErr(e2.message); }
  };
  return (
    <Layout>
      <form onSubmit={submit}>
        {info ? (
          <div>
            <div className="row" style={{ marginBottom: 14 }}><span className="ws-mark" style={{ background: info.company.accent_color, color: info.company.primary_color }}>{info.company.name[0]}</span><b>{info.company.name}</b></div>
            <h1>Join {info.company.name}</h1>
            <p className="muted" style={{ margin: "6px 0 0" }}>You've been invited as <b>{info.role_label}</b> ({info.email}).</p>
          </div>
        ) : <h1>Invitation</h1>}
        {err && <div className="alert">{err}</div>}
        {info && (info.existing_account ? (
          <>
            <div className="alert info">You already have an account. Enter your password to add this workspace.</div>
            <Field label="Password"><PasswordInput value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          </>
        ) : (
          <>
            <Field label="Full name"><input className="input" required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} /></Field>
            <Field label="Create password" help={PW_HELP}><PasswordInput autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            <Field label="Confirm password"><PasswordInput autoComplete="new-password" value={form.password2} onChange={(e) => setForm({ ...form, password2: e.target.value })} /></Field>
          </>
        ))}
        {info && <button className="btn primary block">Accept invitation</button>}
      </form>
    </Layout>
  );
}
