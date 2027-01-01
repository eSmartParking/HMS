import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { requestStaffOtp, staffAuthConfig, supabaseConfig, verifyStaffOtp, type SupabaseConfig } from './staff-auth';
import './style.css';

// Public API address (not a secret). Production builds fall back to the Render service if VITE_API_URL is empty.
// A localhost address can never work on the deployed site, so production builds ignore it.
const CONFIGURED_API = (import.meta.env.VITE_API_URL || '').trim();
const USABLE_API = import.meta.env.PROD && /^https?:\/\/(127\.0\.0\.1|localhost)([:/]|$)/i.test(CONFIGURED_API) ? '' : CONFIGURED_API;
const API = (USABLE_API
  || (import.meta.env.PROD ? 'https://hms-1c4g.onrender.com/api/v1' : 'http://127.0.0.1:8000/api/v1')).replace(/\/+$/, '');
const AUTH = staffAuthConfig(import.meta.env);
const REGISTRATION = AUTH.mode === 'password' ? supabaseConfig(import.meta.env) : null;
type Dict = Record<string, any>;

// The clinic records age; the stored date of birth is worked out from it.
function dobFromAge(years: number, months: number) {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth() - (years * 12 + months), 1);
  const lastDay = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const day = Math.min(now.getDate(), lastDay);
  return `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}
function ageParts(dob?: string) {
  if (!dob) return null;
  const [y, m, d] = dob.split('-').map(Number);
  const now = new Date();
  const total = (now.getFullYear() - y) * 12 + (now.getMonth() + 1 - m) - (now.getDate() < d ? 1 : 0);
  return total >= 0 ? { years: Math.floor(total / 12), months: total % 12 } : null;
}
function ageText(dob?: string) {
  if (!dob) return '—';
  const [y, m, d] = dob.split('-').map(Number);
  const now = new Date();
  let months = (now.getFullYear() - y) * 12 + (now.getMonth() + 1 - m) - (now.getDate() < d ? 1 : 0);
  if (!(months >= 0)) return '—';
  const years = Math.floor(months / 12); months %= 12;
  return years ? (months ? `${years} y ${months} m` : `${years} y`) : `${months} m`;
}

function App() {
  const [token, setToken] = useState(localStorage.getItem('hms_token') || '');
  const [user, setUser] = useState<Dict | null>(JSON.parse(localStorage.getItem('hms_user') || 'null'));
  const [activePatient,setActivePatient]=useState<Dict | null>(JSON.parse(localStorage.getItem('hms_active_patient') || 'null'));
  const [tab, setTab] = useState('dashboard');
  const [registering, setRegistering] = useState(false);
  const [clinic, setClinic] = useState<Dict | null>(JSON.parse(localStorage.getItem('hms_clinic') || 'null'));
  const [resetting, setResetting] = useState(false);

  async function api(path: string, options: RequestInit = {}) {
    const res = await fetch(API + path, { ...options, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.detail || 'Request failed');
    return body;
  }

  function completeLogin(body: Dict) {
    localStorage.setItem('hms_token', body.access_token);
    localStorage.setItem('hms_user', JSON.stringify(body.user));
    localStorage.setItem('hms_clinic', JSON.stringify(body.clinic || null)); setClinic(body.clinic || null);
    setToken(body.access_token); setUser(body.user); setRegistering(false); setResetting(false);
  }

  async function login(username: string, password: string) {
    const body = await api('/auth/login', { method: 'POST', body: JSON.stringify({ username: username.trim().toLowerCase(), password }) });
    completeLogin(body);
  }

  function logout() {
    localStorage.removeItem('hms_token'); localStorage.removeItem('hms_user'); localStorage.removeItem('hms_active_patient');
    localStorage.removeItem('hms_clinic'); setClinic(null);
    setToken(''); setUser(null); setActivePatient(null); setTab('dashboard');
  }

  const allTabs = [
    ['workflow','Care workflow'], ['dashboard','Overview'], ['patients','Patients'], ['appointments','Appointments'], ['encounters','Consultation'],
    ['prescriptions','Prescriptions'], ['pharmacy','Pharmacy'], ['lab','Laboratory'], ['billing','Billing'], ['vaccinations','Vaccinations'], ['reports','Reports'], ['audit','Audit'], ['setup','Setup']
  ];
  const roleTabs: Record<string,string[]> = {
    doctor:['workflow','dashboard','patients','appointments','encounters','prescriptions','lab','billing','vaccinations','reports'],
    pharmacist:['workflow','dashboard','patients','pharmacy','billing','reports'],
    lab:['workflow','dashboard','patients','lab','reports'],
    admin:['workflow','dashboard','patients','appointments','encounters','prescriptions','pharmacy','lab','billing','vaccinations','reports','audit','setup']
  };
  const tabs=allTabs.filter(([id])=>{const role=user?.role;return role ? (roleTabs[role]?.includes(id) || role==='admin') : false;});

  if (AUTH.mode === 'invalid') return <AuthConfigurationError />;
  if (!token || !user) {
    if (AUTH.mode === 'supabase') return <StaffOtpLogin config={AUTH} completeLogin={completeLogin} />;
    if (registering && REGISTRATION) return <RegisterClinic config={REGISTRATION} completeLogin={completeLogin} back={() => setRegistering(false)} />;
    if (resetting && REGISTRATION) return <ResetPassword config={REGISTRATION} completeLogin={completeLogin} back={() => setResetting(false)} />;
    return <Login login={login} onRegister={REGISTRATION ? () => setRegistering(true) : undefined} onForgot={REGISTRATION ? () => setResetting(true) : undefined} />;
  }

  return <main className="app">
    <aside>
      <div className="brand"><div className="brand-mark">B</div><div><strong>BHARAT HMS</strong><span>{clinic?.name || user.display_name}</span></div></div>
      <nav>{tabs.map(([id,label]) => <button key={id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)}><span>{icon(id)}</span>{label}</button>)}</nav>
      <div className="user-card"><div className="avatar">{user.display_name?.[0] || 'U'}</div><div><strong>{user.display_name}</strong><span>{user.role}</span></div><button onClick={logout} title="Logout">↪</button></div>
    </aside>
    <section className="workspace">
      <header className="topbar"><div><span className="breadcrumb">HMS / {tabs.find(t => t[0] === tab)?.[1]}</span><h1>{tabs.find(t => t[0] === tab)?.[1]}</h1></div>{activePatient ? <div className="active-patient"><b>{activePatient.first_name} {activePatient.last_name}</b><span>{activePatient.patient_number} · Allergies: {activePatient.allergies || 'Not recorded'}</span></div> : null}<div className="secure"><b>●</b> System operational</div></header>
      <div className="content">
        {tab === 'dashboard' && <Dashboard api={api} setTab={setTab} role={user.role} />}
        {tab === 'patients' && <Patients api={api} setActivePatient={setActivePatient} setTab={setTab} />}
        {tab === 'appointments' && <Appointments api={api} />}
        {tab === 'encounters' && <Encounters api={api} />}
        {tab === 'prescriptions' && <Prescriptions api={api} />}
        {tab === 'pharmacy' && <Pharmacy api={api} />}
        {tab === 'lab' && <Lab api={api} />}
        {tab === 'billing' && <Billing api={api} />}
        {tab === 'reports' && <Reports api={api} />}
        {tab === 'audit' && <Audit api={api} />}
        {tab === 'setup' && <Setup api={api} />}
        {tab === 'vaccinations' && <Vaccinations api={api} />}
        {tab === 'workflow' && <CareWorkflow api={api} activePatient={activePatient} setActivePatient={setActivePatient} setTab={setTab} />}
      </div>
    </section>
  </main>;
}

function icon(id:string) { const map:Dict={workflow:'→',dashboard:'⌂',patients:'♙',appointments:'▦',encounters:'⌕',prescriptions:'Rx',pharmacy:'✚',lab:'⚗',billing:'₹',reports:'▥',audit:'✓',setup:'⚙',vaccinations:'✚'}; return map[id]; }

function AuthConfigurationError() {
  return <main className="login-page"><section className="login-box"><div className="login-box-inner">
    <div className="login-mark">CC</div><span className="eyebrow">STAFF PORTAL</span>
    <h2>Sign-in unavailable</h2><p>Authentication is not configured correctly. Contact your administrator.</p>
    <div className="error" role="alert">Check the frontend authentication settings.</div>
  </div></section></main>;
}

function StaffOtpLogin({ config, completeLogin }: { config: Extract<ReturnType<typeof staffAuthConfig>, { mode: 'supabase' }>; completeLogin: (body: Dict) => void }) {
  const [email, setEmail] = useState('');
  const [requestedEmail, setRequestedEmail] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function requestCode(e: React.FormEvent) {
    e.preventDefault();
    const address = email.trim();
    setBusy(true); setError('');
    try { await requestStaffOtp(config, address); setRequestedEmail(address); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to request a code. Please try again.'); }
    finally { setBusy(false); }
  }

  async function verifyCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try { const body = await verifyStaffOtp(config, API, requestedEmail, code.trim()); setCode(''); completeLogin(body); }
    catch (err) { setCode(''); setError(err instanceof Error ? err.message : 'Unable to sign in. Please try again.'); }
    finally { setBusy(false); }
  }

  return <main className="login-page"><section className="login-box"><div className="login-box-inner">
    <div className="login-mark">CC</div><span className="eyebrow">STAFF PORTAL</span>
    <h2>Staff sign in</h2>
    {!requestedEmail ? <><p>Use the email address associated with your authorized staff account.</p>
      <form onSubmit={requestCode}>
        <label>Email address<input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" disabled={busy} required /></label>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="primary login-submit" disabled={busy}>{busy ? 'Requesting…' : 'Request code'}</button>
      </form>
    </> : <><p>If an eligible account exists, check {requestedEmail} for a sign-in code.</p>
      <form onSubmit={verifyCode}>
        <label>Verification code<input type="text" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={e => setCode(e.target.value)} disabled={busy} required /></label>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="primary login-submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify and sign in'}</button>
        <button className="text-button" type="button" disabled={busy} onClick={() => { setRequestedEmail(''); setCode(''); setError(''); }}>Change email or request another code</button>
      </form>
    </>}
  </div></section></main>;
}

function RegisterClinic({ config, completeLogin, back }: { config: SupabaseConfig; completeLogin: (body: Dict) => void; back: () => void }) {
  const [form, setForm] = useState({ name: '', code: '', email: '', password: '', confirm: '' });
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const field = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value });
  const code = form.code.trim().toLowerCase();

  async function requestCode(e: React.FormEvent) {
    e.preventDefault(); setError('');
    if (code.length < 3 || code.length > 30 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(code)) { setError('Clinic code must be 3–30 characters: lowercase letters, numbers and hyphens.'); return; }
    if (form.password.length < 10) { setError('Password must be at least 10 characters.'); return; }
    if (form.password !== form.confirm) { setError('The two passwords do not match.'); return; }
    setBusy(true);
    try {
      await requestStaffOtp(config, form.email.trim(), true); setSent(true);
    } catch (err) { setError(err instanceof Error ? err.message : 'Unable to request a code. Please try again.'); }
    finally { setBusy(false); }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const body = await verifyStaffOtp(config, API, form.email.trim(), otp.trim(), '/auth/register-clinic',
        { clinic_name: form.name.trim(), clinic_code: code, password: form.password });
      if (body.status === 'pending_approval') { setPending(true); return; }
      completeLogin(body);
    } catch (err) { setOtp(''); setError(err instanceof Error ? err.message : 'Unable to register. Please try again.'); }
    finally { setBusy(false); }
  }

  if (pending) return <main className="login-page"><section className="login-box"><div className="login-box-inner">
    <h2>Bharat HMS</h2>
    <p>Registration received for {form.name.trim()}. Your email is confirmed. You can sign in with {form.email.trim()} and your password once the clinic is approved.</p>
    <button className="primary login-submit" type="button" onClick={back}>Back to sign in</button>
  </div></section></main>;

  return <main className="login-page"><section className="login-box"><div className="login-box-inner">
    <div className="login-mark">CC</div><span className="eyebrow">NEW CLINIC</span>
    <h2>Register clinic</h2>
    {!sent ? <><p>One email and password for the whole clinic. We email a code to confirm the address.</p>
      <form onSubmit={requestCode}>
        <label>Clinic name<input value={form.name} onChange={field('name')} minLength={2} maxLength={200} disabled={busy} required /></label>
        <label>Clinic code<input value={form.code} onChange={field('code')} placeholder="e.g. my-clinic-name" maxLength={30} disabled={busy} required /></label>
        <label>Email address (your sign-in username)<input type="email" value={form.email} onChange={field('email')} autoComplete="email" disabled={busy} required /></label>
        <label>New password<input type="password" value={form.password} onChange={field('password')} autoComplete="new-password" maxLength={128} disabled={busy} required /></label>
        <label>Confirm password<input type="password" value={form.confirm} onChange={field('confirm')} autoComplete="new-password" maxLength={128} disabled={busy} required /></label>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="primary login-submit" disabled={busy}>{busy ? 'Sending code…' : 'Send verification code'}</button>
        <button className="text-button" type="button" disabled={busy} onClick={back}>Back to sign in</button>
      </form>
    </> : <><p>Enter the code sent to {form.email.trim()}.</p>
      <form onSubmit={verify}>
        <label>Verification code<input type="text" inputMode="numeric" autoComplete="one-time-code" value={otp} onChange={e => setOtp(e.target.value)} disabled={busy} required /></label>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="primary login-submit" disabled={busy}>{busy ? 'Registering…' : 'Verify and create clinic'}</button>
        <button className="text-button" type="button" disabled={busy} onClick={() => { setSent(false); setOtp(''); setError(''); }}>Change details or request another code</button>
      </form>
    </>}
  </div></section></main>;
}

function ResetPassword({ config, completeLogin, back }: { config: SupabaseConfig; completeLogin: (body: Dict) => void; back: () => void }) {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function requestCode(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try { await requestStaffOtp(config, email.trim()); setSent(true); }
    catch (err) { setError(err instanceof Error ? err.message : 'Unable to request a code. Please try again.'); }
    finally { setBusy(false); }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault(); setError('');
    if (password.length < 10) { setError('Password must be at least 10 characters.'); return; }
    if (password !== confirm) { setError('The two passwords do not match.'); return; }
    setBusy(true);
    try { completeLogin(await verifyStaffOtp(config, API, email.trim(), otp.trim(), '/auth/reset-password', { password })); }
    catch (err) { setOtp(''); setError(err instanceof Error ? err.message : 'Unable to reset the password. Please try again.'); }
    finally { setBusy(false); }
  }

  return <main className="login-page"><section className="login-box"><div className="login-box-inner">
    <h2>Bharat HMS</h2>
    {!sent ? <><p>Enter your clinic's registered email. We will email a code to reset the password.</p>
      <form onSubmit={requestCode}>
        <label>Email address<input type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" disabled={busy} required /></label>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="primary login-submit" disabled={busy}>{busy ? 'Sending code…' : 'Send reset code'}</button>
        <button className="text-button" type="button" disabled={busy} onClick={back}>Back to sign in</button>
      </form>
    </> : <><p>Enter the code sent to {email.trim()} and choose a new password.</p>
      <form onSubmit={verify}>
        <label>Verification code<input type="text" inputMode="numeric" autoComplete="one-time-code" value={otp} onChange={e => setOtp(e.target.value)} disabled={busy} required /></label>
        <label>New password<input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="new-password" maxLength={128} disabled={busy} required /></label>
        <label>Confirm password<input type="password" value={confirm} onChange={e => setConfirm(e.target.value)} autoComplete="new-password" maxLength={128} disabled={busy} required /></label>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="primary login-submit" disabled={busy}>{busy ? 'Saving…' : 'Reset password and sign in'}</button>
        <button className="text-button" type="button" disabled={busy} onClick={() => { setSent(false); setOtp(''); setError(''); }}>Change email or request another code</button>
      </form>
    </>}
  </div></section></main>;
}

function Login({ login, onRegister, onForgot }: { login:(u:string,p:string)=>Promise<void>; onRegister?: () => void; onForgot?: () => void }) {
  const [username,setUsername]=useState(''); const [password,setPassword]=useState(''); const [error,setError]=useState(''); const [busy,setBusy]=useState(false);
  async function submit(e:React.FormEvent){ e.preventDefault(); setBusy(true); setError(''); try { await login(username,password); } catch(x:any) { setError(x.message); } setBusy(false); }
  return <main className="login-page">
    <section className="login-box">
      <div className="login-box-inner">
        <h2>Bharat HMS</h2>
        <p>Sign in to your clinic</p>
        <form onSubmit={submit}>
          <label>Username
            <input value={username} onChange={e=>setUsername(e.target.value)} placeholder="you@your-clinic" autoComplete="username" required />
          </label>
          <label>Password
            <input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete="current-password" required />
          </label>
          {error && <div className="error" role="alert">{error}</div>}
          <button className="primary login-submit" disabled={busy}>{busy?'Signing in…':'Sign in'}</button>
          {onForgot && <button className="text-button" type="button" disabled={busy} onClick={onForgot}>Forgot password?</button>}
          {onRegister && <p className="login-register">New clinic? <button className="text-button" type="button" disabled={busy} onClick={onRegister}>Request registration</button></p>}
        </form>
      </div>
    </section>
  </main>;
}

function Page({title,action,children}:{title:string;action?:React.ReactNode;children:React.ReactNode}) { return <><div className="page-head"><h2>{title}</h2>{action}</div>{children}</>; }

function Dashboard({api,setTab,role}:{api:(p:string,o?:RequestInit)=>Promise<any>;setTab:(t:string)=>void;role:string}) {
  const [summary,setSummary]=useState<Dict>({});
  const [medicines,setMedicines]=useState<Dict[]>([]);
  useEffect(()=>{
    api('/reports/summary').then(setSummary).catch(()=>{});
    api('/medicines').then(setMedicines).catch(()=>{});
  },[]);

  const roleTitle = role === 'doctor' ? 'Doctor patient overview' : role === 'pharmacist' ? 'Pharmacy operations overview' : role === 'lab' ? 'Laboratory overview' : 'Administration overview';
  const lowStock=medicines.filter(m=>m.stock_quantity<20).length;

  return <>
    <div className="welcome">
      <div><span>ROLE WORKSPACE</span><h2>{roleTitle}</h2><p>Clear operational status for your next task.</p></div>
      <button className="primary" onClick={()=>setTab(role==='pharmacist'?'pharmacy':'patients')}>{role==='pharmacist'?'Open inventory':'Open patients'} <span>→</span></button>
    </div>

    {(role==='doctor'||role==='admin')&&<div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><h3>Patient & appointment activity</h3></div>
        <BarChart title="Registered patients" value={summary.patients||0} max={Math.max(summary.patients||1,10)} color="#167f78" />
        <BarChart title="Consultation encounters" value={summary.encounters||0} max={Math.max(summary.encounters||1,10)} color="#5574b9" />
        <BarChart title="Appointments" value={summary.appointments||0} max={Math.max(summary.appointments||1,10)} color="#e6a23c" />
      </section>
      <section className="panel"><div className="panel-head"><h3>Appointment status</h3></div>
        <StatusChart data={summary.appointment_statuses||{}} />
      </section>
    </div>}

    {role==='pharmacist'&&<div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><h3>Medicine stock position</h3></div>
        <StockChart available={medicines.filter(m=>m.stock_quantity>=20).length} low={lowStock} expired={summary.expired_medicines||0} />
      </section>
      <section className="panel"><div className="panel-head"><h3>Sales status</h3></div>
        <StatusChart data={summary.sale_statuses||{}} />
        <div className="revenue"><span>Posted sales revenue</span><strong>₹ {Number(summary.sales||0).toLocaleString('en-IN')}</strong></div>
      </section>
    </div>}

    {role==='lab'&&<div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><h3>Laboratory workflow</h3></div><StatusChart data={summary.lab_statuses||{}} /></section>
      <section className="panel"><div className="panel-head"><h3>Today’s totals</h3></div><div className="revenue"><span>Active patients</span><strong>{summary.patients||0}</strong></div><div className="revenue"><span>Encounters</span><strong>{summary.encounters||0}</strong></div></section>
    </div>}

    {role==='admin'&&<div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><h3>Patient & appointment activity</h3></div>
        <BarChart title="Registered patients" value={summary.patients||0} max={Math.max(summary.patients||1,10)} color="#167f78" />
        <BarChart title="Consultation encounters" value={summary.encounters||0} max={Math.max(summary.encounters||1,10)} color="#5574b9" />
        <BarChart title="Appointments" value={summary.appointments||0} max={Math.max(summary.appointments||1,10)} color="#e6a23c" />
      </section>
      <section className="panel"><div className="panel-head"><h3>Appointment status</h3></div>
        <StatusChart data={summary.appointment_statuses||{}} />
      </section>
      <section className="panel"><div className="panel-head"><h3>Pharmacy stock</h3><button onClick={()=>setTab('pharmacy')}>Open pharmacy</button></div><StockChart available={medicines.filter(m=>m.stock_quantity>=20).length} low={lowStock} expired={summary.expired_medicines||0}/></section>
      <section className="panel"><div className="panel-head"><h3>Sales status</h3></div><StatusChart data={summary.sale_statuses||{}}/></section>
    </div>}

    <div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><h3>Operational priorities</h3><button onClick={()=>setTab(role==='pharmacist'?'pharmacy':'appointments')}>View</button></div><Priority api={api} /></section>
      <section className="panel"><div className="panel-head"><h3>Financial overview</h3></div><div className="revenue"><span>Sales revenue</span><strong>₹ {Number(summary.sales||0).toLocaleString('en-IN')}</strong></div><div className="revenue"><span>Invoice revenue</span><strong>₹ {Number(summary.invoice_revenue||0).toLocaleString('en-IN')}</strong></div></section>
    </div>
  </>;
}

function BarChart({title,value,max,color}:{title:string;value:number;max:number;color:string}) {
  const percent=Math.max(0,Math.min(100,(value/max)*100));
  return <div className="bar-chart"><div><span>{title}</span><strong>{value}</strong></div><div className="bar-track"><div style={{width:`${percent}%`,background:color}} /></div></div>;
}

function StatusChart({data}:{data:Record<string,number>}) {
  const entries=Object.entries(data).filter(([,value])=>value>0);
  const total=entries.reduce((sum,[,value])=>sum+value,0);
  const colors=['#168a86','#5574b9','#e6a23c','#df6c67','#8b6bb7','#7a8797'];

  if(!entries.length) {
    return <div className="status-chart empty-chart"><div className="donut-empty" /><div><b>No data</b><span>Nothing recorded yet</span></div></div>;
  }

  let cumulative=0;
  const radius=58;
  const circumference=2*Math.PI*radius;
  const segments=entries.map(([label,value],index)=>{
    const fraction=total?value/total:0;
    const dash=circumference*fraction;
    const offset=-circumference*cumulative/total;
    cumulative+=value;
    return {label,value,color:colors[index%colors.length],dash,offset};
  });

  return <div className="status-chart">
    <div className="donut-svg">
      <svg viewBox="0 0 140 140" role="img" aria-label="Status distribution">
        <circle cx="70" cy="70" r={radius} fill="none" stroke="#edf2f7" strokeWidth="18" />
        {segments.map(segment=><circle key={segment.label} cx="70" cy="70" r={radius} fill="none" stroke={segment.color} strokeWidth="18" strokeDasharray={`${segment.dash} ${circumference-segment.dash}`} strokeDashoffset={segment.offset} transform="rotate(-90 70 70)" />)}
      </svg>
      <div><b>{total}</b><span>Total</span></div>
    </div>
    <div className="chart-legend">{entries.map(([label,value],index)=><div key={label}><i style={{background:colors[index%colors.length]}} /><span>{label.replaceAll('_',' ')}</span><strong>{value}</strong></div>)}</div>
  </div>;
}

function StockChart({available,low,expired}:{available:number;low:number;expired:number}) {
  const data={'Available':available,'Low stock':low,'Expired':expired};
  return <StatusChart data={data}/>;
}
function Patients({api,setActivePatient,setTab}:{api:(p:string,o?:RequestInit)=>Promise<any>;setActivePatient:(p:Dict|null)=>void;setTab:(tab:string)=>void}) {
  const [rows,setRows]=useState<Dict[]>([]); const [show,setShow]=useState(false); const [q,setQ]=useState(''); const [error,setError]=useState(''); const [edit,setEdit]=useState<Dict|null>(null);
  async function load(){ setRows(await api('/patients'+(q?`?q=${encodeURIComponent(q)}`:''))); } useEffect(()=>{load()},[]);
  async function submit(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault();
    setError('');
    const d:Dict=Object.fromEntries(new FormData(e.currentTarget) as any);
    const years=Number(d.age_years), months=Number(d.age_months||0), fee=Number(d.fee||0);
    if(!Number.isInteger(years)||years<0||years>120||!Number.isInteger(months)||months<0||months>11){setError('Enter a valid age: 0–120 years and 0–11 months.');return;}
    if(!(fee>=0)){setError('Enter a valid consultation fee.');return;}
    d.date_of_birth=dobFromAge(years,months); delete d.age_years; delete d.age_months; delete d.fee;
    d.phone=String(d.phone||'').trim();
    if(!/^[0-9]{10}$/.test(d.phone)){setError('Enter a 10-digit mobile number.');return;}
    let patient:Dict;
    try{patient=await api('/patients',{method:'POST',body:JSON.stringify(d)});}catch(err:any){setError(err.message);return;}
    if(fee>0){try{await api('/invoices',{method:'POST',body:JSON.stringify({patient_id:patient.id,amount:fee,invoice_type:'consultation'})});}catch(err:any){window.alert(`Patient registered, but the invoice was not created: ${err.message}`);}}
    // Children get their remaining scheduled vaccines listed automatically.
    if(years<=16){try{await api(`/vaccinations/schedule/${patient.id}`,{method:'POST'});}catch(err:any){window.alert(`Patient registered, but the vaccination schedule was not created: ${err.message}`);}}
    setShow(false);
    localStorage.setItem('hms_active_patient',JSON.stringify(patient));
    setActivePatient(patient);
    setTab('workflow');
  }
  async function saveEdit(e:React.FormEvent<HTMLFormElement>){
    e.preventDefault(); if(!edit)return; setError('');
    const d:Dict=Object.fromEntries(new FormData(e.currentTarget) as any);
    const years=Number(d.age_years), months=Number(d.age_months||0);
    if(!Number.isInteger(years)||years<0||years>120||!Number.isInteger(months)||months<0||months>11){setError('Enter a valid age: 0–120 years and 0–11 months.');return;}
    d.phone=String(d.phone||'').trim();
    if(!/^[0-9]{10}$/.test(d.phone)){setError('Enter a 10-digit mobile number.');return;}
    // The stored date of birth is kept unless the age was actually changed.
    const was=ageParts(edit.date_of_birth);
    d.date_of_birth=was&&was.years===years&&was.months===months?edit.date_of_birth:dobFromAge(years,months);
    delete d.age_years; delete d.age_months;
    try{
      const saved=await api(`/patients/${edit.id}`,{method:'PUT',body:JSON.stringify(d)});
      if(JSON.parse(localStorage.getItem('hms_active_patient')||'null')?.id===saved.id){localStorage.setItem('hms_active_patient',JSON.stringify(saved));setActivePatient(saved);}
      setEdit(null); load();
    }catch(err:any){setError(err.message);}
  }
  function selectPatient(patient:Dict){
    localStorage.setItem('hms_active_patient',JSON.stringify(patient));
    setActivePatient(patient);
    setTab('workflow');
  }
  return <Page title="Patient registry" action={<button className="primary" onClick={()=>setShow(true)}>＋ Register patient</button>}><div className="toolbar"><input aria-label="Search patients" placeholder="Search name, patient number or mobile…" value={q} onChange={e=>setQ(e.target.value)} onKeyDown={e=>e.key==='Enter'&&load()} /><button onClick={load}>Search</button></div>{show&&<Modal title="Register patient" close={()=>setShow(false)}><form className="grid-form" onSubmit={submit}><Field label="First name" name="first_name" required/><Field label="Last name" name="last_name" required/><label>Age (years)<input name="age_years" type="number" min={0} max={120} step={1} required/></label><label>Age (months)<input name="age_months" type="number" min={0} max={11} step={1} defaultValue={0}/></label><Select label="Sex" name="sex" options={['male','female','intersex','unknown']} required/><label>Mobile number<input name="phone" type="tel" inputMode="numeric" maxLength={10} placeholder="10 digits" required/></label><Field label="Blood group" name="blood_group"/><div className="span"><label>Address<textarea name="address"/></label></div><div className="span"><label>Known allergies<input name="allergies" defaultValue="None"/></label></div><div className="span"><label>Consultation fee (₹) — an invoice is created automatically; enter 0 for none<input name="fee" type="number" min={0} step="0.01" required/></label></div>{error&&<div className="error span" role="alert">{error}</div>}<button className="primary span">Register patient</button></form></Modal>}<Table columns={[['Patient','patient_number'],['Name','name'],['Age','age'],['Sex','sex'],['Mobile','phone'],['Action','action']]} rows={rows.map(r=>({...r,name:`${r.first_name} ${r.last_name}`,age:ageText(r.date_of_birth),action:<div className="table-actions"><button onClick={()=>{setError('');setEdit(r)}}>Edit</button><button className="text-button" onClick={()=>selectPatient(r)}>Open workflow</button></div>}))}/>{edit&&<Modal title={`Edit patient ${edit.patient_number}`} close={()=>setEdit(null)}><form className="grid-form" onSubmit={saveEdit}><Field label="First name" name="first_name" value={edit.first_name} required/><Field label="Last name" name="last_name" value={edit.last_name} required/><label>Age (years)<input name="age_years" type="number" min={0} max={120} step={1} defaultValue={ageParts(edit.date_of_birth)?.years??''} required/></label><label>Age (months)<input name="age_months" type="number" min={0} max={11} step={1} defaultValue={ageParts(edit.date_of_birth)?.months??0}/></label><Select label="Sex" name="sex" options={['male','female','intersex','unknown']} value={edit.sex} required/><label>Mobile number<input name="phone" type="tel" inputMode="numeric" maxLength={10} placeholder="10 digits" defaultValue={edit.phone||''} required/></label><Field label="Blood group" name="blood_group" value={edit.blood_group}/><div className="span"><label>Address<textarea name="address" defaultValue={edit.address||''}/></label></div><div className="span"><label>Known allergies<input name="allergies" defaultValue={edit.allergies||''}/></label></div>{error&&<div className="error span" role="alert">{error}</div>}<button className="primary span">Save changes</button></form></Modal>}</Page>;
}

function Appointments({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
  const [rows,setRows]=useState<Dict[]>([]); const [patients,setPatients]=useState<Dict[]>([]); const [depts,setDepts]=useState<Dict[]>([]); const [pracs,setPracs]=useState<Dict[]>([]); const [show,setShow]=useState(false);
  async function load(){setRows(await api('/appointments'));setPatients(await api('/patients'));setDepts(await api('/departments'));setPracs(await api('/practitioners'));} useEffect(()=>{load()},[]);
  async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget) as any);d.scheduled_start=new Date(d.scheduled_start).toISOString();await api('/appointments',{method:'POST',body:JSON.stringify(d)});setShow(false);load();}
  async function status(id:string,value:string){await api(`/appointments/${id}/status?status=${value}`,{method:'PATCH'});load();}
  return <Page title="Appointments" action={<button className="primary" onClick={()=>setShow(true)}>＋ New consultation</button>}><Table columns={[['Patient','patient'],['Visit','visit'],['Date & time','time'],['Reason','reason'],['Status','status'],['Action','action']]} rows={rows.map(r=>({id:r.id,patient:patients.find(p=>p.id===r.patient_id)?.first_name+' '+(patients.find(p=>p.id===r.patient_id)?.last_name||''),visit:<Status value={r.visit_mode||'offline'}/>,time:new Date(r.scheduled_start).toLocaleString(),reason:r.reason||'Consultation',status:<Status value={r.status}/>,action:<select defaultValue={r.status} onChange={e=>status(r.id,e.target.value)}><option>booked</option><option>arrived</option><option>in_progress</option><option>completed</option><option>cancelled</option><option>no_show</option></select>}))}/>{show&&<Modal title="New consultation" close={()=>setShow(false)}><form className="grid-form" onSubmit={submit}><Select label="Patient" name="patient_id" options={patients.map(p=>[p.id,`${p.patient_number} · ${p.first_name} ${p.last_name}`])} required/><Select label="Department" name="department_id" options={depts.map(d=>[d.id,d.name])} required/><Select label="Practitioner" name="practitioner_id" options={pracs.map(p=>[p.id,p.full_name])} required/><Select label="Visit mode" name="visit_mode" options={['offline','online']} required/><Field label="Date & time" name="scheduled_start" type="datetime-local" required/><div className="span"><label>Reason<textarea name="reason"/></label></div><div className="span safety-note">Patient registration and billing are separate steps. Payment is not required to create this consultation.</div><button className="primary span">Book consultation</button></form></Modal>}</Page>;
}

function Encounters({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
  const [rows,setRows]=useState<Dict[]>([]);const [patients,setPatients]=useState<Dict[]>([]);const [pracs,setPracs]=useState<Dict[]>([]);const [show,setShow]=useState(false);
  async function load(){setRows(await api('/encounters'));setPatients(await api('/patients'));setPracs(await api('/practitioners'));}useEffect(()=>{load()},[]);
  async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget) as any);await api('/encounters',{method:'POST',body:JSON.stringify(d)});setShow(false);load();}
  return <Page title="Consultation encounters" action={<button className="primary" onClick={()=>setShow(true)}>＋ Open encounter</button>}><Table columns={[['Encounter','encounter_number'],['Patient','patient'],['Complaint','chief_complaint'],['Vitals','vitals'],['Status','status'],['Started','started']]} rows={rows.map(r=>({...r,patient:patients.find(p=>p.id===r.patient_id)?.first_name+' '+(patients.find(p=>p.id===r.patient_id)?.last_name||''),chief_complaint:r.chief_complaint||'—',vitals:r.vitals||'—',status:<Status value={r.status}/>,started:new Date(r.created_at).toLocaleString()}))}/>{show&&<Modal title="Open encounter" close={()=>setShow(false)}><form className="grid-form" onSubmit={submit}><Select label="Patient" name="patient_id" options={patients.map(p=>[p.id,`${p.patient_number} · ${p.first_name} ${p.last_name}`])} required/><Select label="Practitioner" name="practitioner_id" options={pracs.map(p=>[p.id,p.full_name])} required/><div className="span"><label>Chief complaint<textarea name="chief_complaint" required/></label></div><div className="span"><label>Vitals (BP, pulse, temperature, weight)<textarea name="vitals"/></label></div><div className="span"><label>Clinical notes<textarea name="clinical_notes"/></label></div><div className="span"><label>Diagnoses<textarea name="diagnoses"/></label></div><button className="primary span">Open encounter</button></form></Modal>}</Page>;
}

function Prescriptions({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
  const [rows,setRows]=useState<Dict[]>([]);const [encounters,setEncounters]=useState<Dict[]>([]);const [patients,setPatients]=useState<Dict[]>([]);const [pracs,setPracs]=useState<Dict[]>([]);const [error,setError]=useState('');const [show,setShow]=useState(false);async function load(){setRows(await api('/prescriptions'));setEncounters(await api('/encounters'));setPatients(await api('/patients'));setPracs(await api('/practitioners'));}useEffect(()=>{load()},[]);
  async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget) as any);setError('');if(!d.encounter_id&&(!d.patient_id||!d.practitioner_id)){setError('Choose an encounter, or a patient and a doctor.');return;}try{await api('/prescriptions',{method:'POST',body:JSON.stringify({encounter_id:d.encounter_id||null,patient_id:d.patient_id||null,practitioner_id:d.practitioner_id||null,instructions:d.instructions,items:[{medicine_text:d.medicine_text,dose:d.dose,frequency:d.frequency,duration:d.duration}]})});}catch(err:any){setError(err.message);return;}setShow(false);load();}
  return <Page title="Prescriptions" action={<button className="primary" onClick={()=>setShow(true)}>＋ New prescription</button>}><Table columns={[['Prescription','prescription_number'],['Patient','patient'],['Instructions','instructions'],['Created','created']]} rows={rows.map(r=>({...r,instructions:r.instructions||'—',created:new Date(r.created_at).toLocaleString(),patient:(()=>{const p=patients.find(x=>x.id===encounters.find(e=>e.id===r.encounter_id)?.patient_id);return p?`${p.patient_number} · ${p.first_name} ${p.last_name}`:'—';})()}))}/>{show&&<Modal title="Create prescription" close={()=>setShow(false)}><form className="grid-form" onSubmit={submit}><div className="span safety-note">A consultation is optional. Pick an encounter if there is one; otherwise pick the patient and doctor.</div><div className="span"><Select label="Encounter (optional)" name="encounter_id" options={encounters.map(e=>[e.id,`${e.encounter_number} · ${patients.find(p=>p.id===e.patient_id)?.first_name||''} ${patients.find(p=>p.id===e.patient_id)?.last_name||''}`])}/></div><Select label="Patient (if no encounter)" name="patient_id" options={patients.map(p=>[p.id,`${p.patient_number} · ${p.first_name} ${p.last_name}`])}/><Select label="Doctor (if no encounter)" name="practitioner_id" options={pracs.map(p=>[p.id,p.full_name])}/><Field label="Medicine" name="medicine_text" required/><Field label="Dose" name="dose"/><Field label="Frequency" name="frequency"/><Field label="Duration" name="duration"/><div className="span"><label>Instructions<textarea name="instructions"/></label></div>{error&&<div className="error span" role="alert">{error}</div>}<button className="primary span">Create prescription</button></form></Modal>}</Page>;
}

function Pharmacy({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
 const [meds,setMeds]=useState<Dict[]>([]);const [patients,setPatients]=useState<Dict[]>([]);const [prescriptions,setPrescriptions]=useState<Dict[]>([]);const [show,setShow]=useState(false);const [showMedicine,setShowMedicine]=useState(false);const [showStock,setShowStock]=useState(false);const [editMed,setEditMed]=useState<Dict|null>(null);const [error,setError]=useState('');const [notifications,setNotifications]=useState<Dict>({expired:[],expiring_30_days:[],expiring_90_days:[],low_stock:[]});
 async function load(){setMeds(await api('/medicines'));setPatients(await api('/patients'));setPrescriptions(await api('/prescriptions'));setNotifications(await api('/medicines/notifications/expiry'));}
 useEffect(()=>{load()},[]);
 async function sale(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget) as any);await api('/sales',{method:'POST',body:JSON.stringify({patient_id:d.patient_id||null,prescription_id:d.prescription_id||null,discount:Number(d.discount||0),items:[{medicine_id:d.medicine_id,quantity:Number(d.quantity),unit_price:Number(d.unit_price)}]})});setShow(false);load();}
 async function addMedicine(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget) as any);for(const k of ['mrp','selling_rate','stock_quantity'])d[k]=Number(d[k]||0);await api('/medicines',{method:'POST',body:JSON.stringify(d)});setShowMedicine(false);load();}
 async function adjustStock(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget) as any);await api(`/medicines/${d.medicine_id}/stock`,{method:'PATCH',body:JSON.stringify({quantity_delta:Number(d.quantity_delta),reason:d.reason})});setShowStock(false);load();}
 async function saveMedicine(e:React.FormEvent<HTMLFormElement>){e.preventDefault();if(!editMed)return;setError('');const d:Dict=Object.fromEntries(new FormData(e.currentTarget) as any);d.mrp=Number(d.mrp||0);d.selling_rate=Number(d.selling_rate||0);d.expiry_date=d.expiry_date||null;try{await api(`/medicines/${editMed.id}`,{method:'PUT',body:JSON.stringify(d)});setEditMed(null);load();}catch(err:any){setError(err.message);}}
 const alertCount=(notifications.expired?.length||0)+(notifications.expiring_30_days?.length||0)+(notifications.low_stock?.length||0);
 return <Page title="Pharmacy & inventory" action={<div className="actions"><button onClick={()=>setShowMedicine(true)}>＋ Add medicine</button><button onClick={()=>setShowStock(true)}>＋ Inventory adjustment</button><button className="primary" onClick={()=>setShow(true)}>＋ Dispense medicine</button></div>}>
 <div className="alert-banner"><b>Inventory alerts: {alertCount}</b><span>{notifications.expired?.length||0} expired · {notifications.expiring_30_days?.length||0} expire within 30 days · {notifications.expiring_90_days?.length||0} expire within 90 days · {notifications.low_stock?.length||0} low stock</span></div>
 <div className="metric-grid mini"><article><div className="metric-icon">✚</div><div><span>Medicines</span><strong>{meds.length}</strong></div></article><article><div className="metric-icon">!</div><div><span>Low stock</span><strong>{notifications.low_stock?.length||0}</strong></div></article><article><div className="metric-icon">₹</div><div><span>Inventory value</span><strong>₹{Math.round(meds.reduce((n,m)=>n+m.stock_quantity*m.selling_rate,0))}</strong></div></article></div>
 <Table columns={[['SKU','sku'],['Medicine','brand_name'],['Generic','generic_name'],['Strength','strength'],['Stock','stock_quantity'],['Expiry','expiry_date'],['Selling price','selling_rate'],['Alert','alert'],['Action','action']]} rows={meds.map(m=>({...m,generic_name:m.generic_name||'—',strength:m.strength||'—',expiry_date:m.expiry_date||'—',selling_rate:`₹ ${m.selling_rate}`,alert:<InventoryAlert medicine={m} notifications={notifications}/>,action:<button onClick={()=>{setError('');setEditMed(m)}}>Edit</button>}))}/>
 {show&&<SaleModal meds={meds} patients={patients} prescriptions={prescriptions} close={()=>setShow(false)} sale={sale}/>} 
 {showMedicine&&<Modal title="Add medicine" close={()=>setShowMedicine(false)}><form className="grid-form" onSubmit={addMedicine}><Field label="SKU" name="sku" required/><Field label="Brand name" name="brand_name" required/><Field label="Generic name" name="generic_name"/><Field label="Strength" name="strength"/><Field label="Dosage form" name="dosage_form"/><Field label="MRP" name="mrp" type="number"/><Field label="Selling rate" name="selling_rate" type="number"/><Field label="Opening stock" name="stock_quantity" type="number"/><Field label="Expiry date" name="expiry_date" type="date"/><button className="primary span">Add medicine</button></form></Modal>}
 {showStock&&<Modal title="Inventory adjustment" close={()=>setShowStock(false)}><form className="grid-form" onSubmit={adjustStock}><Select label="Medicine" name="medicine_id" options={meds.map(m=>[m.id,`${m.brand_name} · Stock ${m.stock_quantity}`])} required/><Field label="Quantity change (+in / -out)" name="quantity_delta" type="number" required/><div className="span"><label>Reason<textarea name="reason" required minLength={3}/></label></div><button className="primary span">Apply adjustment</button></form></Modal>}
 {editMed&&<Modal title="Edit medicine" close={()=>setEditMed(null)}><form className="grid-form" onSubmit={saveMedicine}><Field label="SKU" name="sku" value={editMed.sku} required/><Field label="Brand name" name="brand_name" value={editMed.brand_name} required/><Field label="Generic name" name="generic_name" value={editMed.generic_name}/><Field label="Strength" name="strength" value={editMed.strength}/><Field label="Dosage form" name="dosage_form" value={editMed.dosage_form}/><Field label="MRP" name="mrp" type="number" value={editMed.mrp}/><Field label="Selling rate" name="selling_rate" type="number" value={editMed.selling_rate}/><Field label="Expiry date" name="expiry_date" type="date" value={editMed.expiry_date}/><div className="span safety-note">Stock is changed with Inventory adjustment, not here.</div>{error&&<div className="error span" role="alert">{error}</div>}<button className="primary span">Save changes</button></form></Modal>}
 </Page>;
}

function InventoryAlert({medicine,notifications}:{medicine:Dict;notifications:Dict}){const expired=notifications.expired?.some((m:Dict)=>m.id===medicine.id);const soon30=notifications.expiring_30_days?.some((m:Dict)=>m.id===medicine.id);const soon90=notifications.expiring_90_days?.some((m:Dict)=>m.id===medicine.id);if(expired)return <span className="inventory-alert danger">Expired</span>;if(soon30)return <span className="inventory-alert warning">≤30 days</span>;if(soon90)return <span className="inventory-alert caution">≤90 days</span>;return <span className="inventory-alert">Normal</span>;}

function Lab({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
 const [orders,setOrders]=useState<Dict[]>([]);const [tests,setTests]=useState<Dict[]>([]);const [patients,setPatients]=useState<Dict[]>([]);const [show,setShow]=useState(false);async function load(){setOrders(await api('/lab/orders'));setTests(await api('/lab/tests'));setPatients(await api('/patients'));}useEffect(()=>{load()},[]);
 async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget) as any);await api('/lab/orders',{method:'POST',body:JSON.stringify(d)});setShow(false);load();}
 async function complete(id:string){await api(`/lab/orders/${id}/result`,{method:'PATCH',body:JSON.stringify({status:'completed',result_text:'Result recorded',result_value:'Normal',reference_range:'Within normal range'})});load();}
 return <Page title="Laboratory" action={<button className="primary" onClick={()=>setShow(true)}>＋ New lab order</button>}><Table columns={[['Order','id'],['Patient','patient'],['Test','test'],['Status','status'],['Result','result'],['Ordered','ordered']]} rows={orders.map(r=>({...r,patient:patients.find(p=>p.id===r.patient_id)?.patient_number||r.patient_id,test:tests.find(t=>t.id===r.test_id)?.test_name||r.test_id,result:r.result_text||r.result_value||'—',ordered:new Date(r.ordered_at).toLocaleString(),status:<><Status value={r.status}/> {r.status!=='completed'&&r.status!=='cancelled'?<button onClick={()=>complete(r.id)}>Complete</button>:null}</>}))}/>{show&&<Modal title="Create lab order" close={()=>setShow(false)}><form className="grid-form" onSubmit={submit}><Select label="Patient" name="patient_id" options={patients.map(p=>[p.id,`${p.patient_number} · ${p.first_name} ${p.last_name}`])} required/><Select label="Test" name="test_id" options={tests.map(t=>[t.id,`${t.test_code} · ${t.test_name}`])} required/><button className="primary span">Create lab order</button></form></Modal>}</Page>;
}

function Billing({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
 const [invoices,setInvoices]=useState<Dict[]>([]);const [sales,setSales]=useState<Dict[]>([]);const [patients,setPatients]=useState<Dict[]>([]);const [show,setShow]=useState(false);const [receipt,setReceipt]=useState<Dict|null>(null); const [paymentSale,setPaymentSale]=useState<Dict|null>(null); const [printInvoice,setPrintInvoice]=useState<Dict|null>(null);
 // Posting a pharmacy sale also creates a 'pharmacy' invoice; it is shown under pharmacy bills, not here.
 const clinicInvoices=invoices.filter(i=>i.invoice_type!=='pharmacy');
 async function load(){setInvoices(await api('/invoices'));setSales(await api('/sales'));setPatients(await api('/patients'));}useEffect(()=>{load()},[]);
 async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const d=Object.fromEntries(new FormData(e.currentTarget) as any);await api('/invoices',{method:'POST',body:JSON.stringify({patient_id:d.patient_id,amount:Number(d.amount),invoice_type:d.invoice_type})});setShow(false);load();}
 async function postSale(id:string){await api(`/sales/${id}/post`,{method:'PATCH'});load();}
 async function openReceipt(id:string){setReceipt(await api(`/sales/${id}/receipt`));}
 async function paySale(e:React.FormEvent<HTMLFormElement>){e.preventDefault();const sale=paymentSale;if(!sale)return;const d=Object.fromEntries(new FormData(e.currentTarget) as any);await api('/payments',{method:'POST',body:JSON.stringify({...(sale.kind==='invoice'?{invoice_id:sale.id}:{sale_id:sale.id}),amount:Number(d.amount),method:d.method,reference_number:d.reference_number})});setPaymentSale(null);load();}
 return <Page title="Billing & payments" action={<button className="primary" onClick={()=>setShow(true)}>＋ Create invoice</button>}><div className="metric-grid mini"><article><div className="metric-icon">₹</div><div><span>Consultation & lab</span><strong>₹{clinicInvoices.reduce((n,i)=>n+i.grand_total,0).toLocaleString()}</strong></div></article><article><div className="metric-icon">₹</div><div><span>Pharmacy</span><strong>₹{sales.reduce((n,i)=>n+i.grand_total,0).toLocaleString()}</strong></div></article></div><h3>Consultation & lab invoices</h3><Table columns={[['Invoice','number'],['Patient','patient'],['Type','invoice_type'],['Amount','amount'],['Status','status'],['Created','created'],['Action','action']]} rows={clinicInvoices.map(i=>({id:i.id,number:<button className="text-button" title="Print invoice" onClick={()=>setPrintInvoice(i)}>{i.invoice_number}</button>,patient:patients.find(p=>p.id===i.patient_id)?.patient_number||'—',invoice_type:i.invoice_type,amount:`₹ ${i.grand_total}`,created:new Date(i.created_at).toLocaleString(),status:<Status value={i.status}/>,action:<div className="table-actions"><button onClick={()=>setPrintInvoice(i)}>Print</button>{i.status!=='posted'&&<button onClick={()=>setPaymentSale({...i,kind:'invoice'})}>Pay</button>}</div>}))}/><h3>Pharmacy bills</h3><Table columns={[['Receipt','invoice_number'],['Patient','patient'],['Amount','grand_total'],['Status','status'],['Action','action']]} rows={sales.map(s=>({id:s.id,invoice_number:<button className="text-button" title="Print receipt" onClick={()=>openReceipt(s.id)}>{s.invoice_number}</button>,patient:patients.find(p=>p.id===s.patient_id)?.patient_number||'Walk-in',grand_total:`₹ ${s.grand_total}`,status:<Status value={s.status}/>,action:<div className="table-actions"><button onClick={()=>openReceipt(s.id)}>Print</button>{s.status==='draft'&&<button onClick={()=>postSale(s.id)}>Post</button>}<button onClick={()=>setPaymentSale(s)}>Pay</button></div>}))}/>{show&&<Modal title="Create invoice" close={()=>setShow(false)}><form className="grid-form" onSubmit={submit}><Select label="Patient" name="patient_id" options={patients.map(p=>[p.id,`${p.patient_number} · ${p.first_name} ${p.last_name}`])} required/><Select label="Invoice type" name="invoice_type" options={['consultation','lab','other']} required/><Field label="Amount" name="amount" type="number" required/><button className="primary span">Create invoice</button></form></Modal>}{paymentSale&&<Modal title="Record payment" close={()=>setPaymentSale(null)}><form className="grid-form" onSubmit={paySale}><Field label="Amount" name="amount" type="number" required/><Select label="Method" name="method" options={['cash','upi','card','bank_transfer','other']} required/><Field label="Reference number" name="reference_number"/><button className="primary span">Record payment</button></form></Modal>}{receipt&&<ReceiptModal receipt={receipt} close={()=>setReceipt(null)}/>}{printInvoice&&<InvoiceModal invoice={printInvoice} patient={patients.find(p=>p.id===printInvoice.patient_id)} close={()=>setPrintInvoice(null)}/>}</Page>;
}

function Reports({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
  const [summary,setSummary]=useState<Dict>({});
  const [error,setError]=useState('');
  useEffect(()=>{api('/reports/summary').then(setSummary).catch(e=>setError(e.message))},[]);
  if(error)return <Page title="Reports & analytics"><div className="error" role="alert">{error}</div></Page>;
  const metrics=[
    ['Registered patients',summary.patients||0,'♙'],['Appointments',summary.appointments||0,'▦'],
    ['Encounters',summary.encounters||0,'⌕'],['Low stock',summary.low_stock||0,'!'],
    ['Expired medicines',summary.expired_medicines||0,'×'],['Expiring soon',summary.expiring_soon||0,'◷']
  ];
  return <Page title="Reports & analytics"><div className="metric-grid">{metrics.map(([label,value,icon])=><article key={label as string}><div className="metric-icon">{icon}</div><div><span>{label}</span><strong>{value}</strong></div></article>)}</div><div className="dashboard-grid"><section className="panel"><div className="panel-head"><h3>Appointment status</h3></div><StatusChart data={summary.appointment_statuses||{}}/></section><section className="panel"><div className="panel-head"><h3>Sales status</h3></div><StatusChart data={summary.sale_statuses||{}}/></section></div><div className="dashboard-grid"><section className="panel"><div className="panel-head"><h3>Revenue</h3></div><div className="revenue"><span>Sales</span><strong>₹ {Number(summary.sales||0).toLocaleString('en-IN')}</strong></div><div className="revenue"><span>Invoices</span><strong>₹ {Number(summary.invoice_revenue||0).toLocaleString('en-IN')}</strong></div></section><section className="panel"><div className="panel-head"><h3>Laboratory status</h3></div><StatusChart data={summary.lab_statuses||{}}/></section></div></Page>;
}
function Audit({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
  const [rows,setRows]=useState<Dict[]>([]);
  const [error,setError]=useState('');
  const [query,setQuery]=useState('');
  const [entityFilter,setEntityFilter]=useState('all');

  useEffect(()=>{api('/audit').then(setRows).catch(e=>setError(e.message))},[]);

  if(error)return <Page title="Audit trail"><div className="error" role="alert">{error}</div></Page>;

  const eventCounts:Record<string,number>={};
  const entityCounts:Record<string,number>={};
  const actorCounts:Record<string,number>={};
  rows.forEach(row=>{
    eventCounts[row.event_type]=(eventCounts[row.event_type]||0)+1;
    entityCounts[row.entity_type]=(entityCounts[row.entity_type]||0)+1;
    const actor=row.actor||'system';
    actorCounts[actor]=(actorCounts[actor]||0)+1;
  });

  const entities=['all',...Object.keys(entityCounts).sort()];
  const filtered=rows.filter(row=>{
    const matchesEntity=entityFilter==='all'||row.entity_type===entityFilter;
    const haystack=`${row.actor||''} ${row.event_type||''} ${row.entity_type||''} ${row.details||''}`.toLowerCase();
    return matchesEntity&&(!query||haystack.includes(query.toLowerCase()));
  });

  return <Page title="Audit trail">
    <div className="metric-grid">
      <article><div className="metric-icon">✓</div><div><span>Total events</span><strong>{rows.length}</strong></div></article>
      <article><div className="metric-icon">♙</div><div><span>Active actors</span><strong>{Object.keys(actorCounts).length}</strong></div></article>
      <article><div className="metric-icon">▦</div><div><span>Entity types</span><strong>{Object.keys(entityCounts).length}</strong></div></article>
      <article><div className="metric-icon">◷</div><div><span>Visible events</span><strong>{filtered.length}</strong></div></article>
    </div>
    <div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><h3>Events by type</h3></div><StatusChart data={eventCounts}/></section>
      <section className="panel"><div className="panel-head"><h3>Activity by entity</h3></div><StatusChart data={entityCounts}/></section>
    </div>
    <div className="dashboard-grid">
      <section className="panel"><div className="panel-head"><h3>Activity by user</h3></div>{Object.entries(actorCounts).sort((a,b)=>b[1]-a[1]).map(([actor,count])=><BarChart key={actor} title={actor} value={count} max={Math.max(...Object.values(actorCounts),1)} color="#168a86"/>)}</section>
      <section className="panel"><div className="panel-head"><h3>Audit filters</h3></div><div className="audit-filter-grid"><label>Search audit<input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Actor, event or details" /></label><label>Entity<select value={entityFilter} onChange={e=>setEntityFilter(e.target.value)}>{entities.map(entity=><option key={entity} value={entity}>{entity==='all'?'All entities':entity.replaceAll('_',' ')}</option>)}</select></label></div></section>
    </div>
    <div className="audit-table-title"><h3>Event details</h3><span>{filtered.length} result(s)</span></div>
    <Table columns={[['Time','occurred_at'],['Actor','actor'],['Event','event_type'],['Entity','entity_type'],['Details','details']]} rows={filtered}/>
  </Page>;
}

function CareWorkflow({api,activePatient,setActivePatient,setTab}:{api:(p:string,o?:RequestInit)=>Promise<any>;activePatient:Dict|null;setActivePatient:(p:Dict|null)=>void;setTab:(tab:string)=>void}) {
 const [patients,setPatients]=useState<Dict[]>([]);
 const [query,setQuery]=useState('');
 async function load(){setPatients(await api('/patients'));}
 useEffect(()=>{load()},[]);
 async function search(value:string){setQuery(value);setPatients(await api('/patients'+(value.trim()?`?q=${encodeURIComponent(value.trim())}`:'')));}
 function choose(p:Dict){localStorage.setItem('hms_active_patient',JSON.stringify(p));setActivePatient(p);setTab('patients');}

 return <Page title="Clinic entry">
   <div className="entry-actions">
     <button onClick={()=>setTab('patients')}><span>Patient</span><strong>{activePatient?`${activePatient.first_name} ${activePatient.last_name}`:'Search or register'}</strong><small>Register only when a patient record is needed</small></button>
     <button onClick={()=>setTab('appointments')}><span>Consultation</span><strong>Offline or online</strong><small>Book, confirm or start a visit</small></button>
     <button onClick={()=>setTab('pharmacy')}><span>Pharmacy</span><strong>Walk-in or prescription</strong><small>Patient record is optional</small></button>
     <button onClick={()=>setTab('billing')}><span>Billing</span><strong>Separate or combined</strong><small>Consultation, laboratory or pharmacy</small></button>
   </div>
   <div className="workflow-grid">
     <section className="panel"><div className="panel-head"><h3>Find existing patient</h3></div><div className="workflow-search"><input aria-label="Search patient" value={query} onChange={e=>search(e.target.value)} placeholder="Search by name, patient number or mobile" /></div><div className="patient-options">{patients.slice(0,8).map(p=><button key={p.id} className={activePatient?.id===p.id?'selected':''} onClick={()=>choose(p)}><strong>{p.first_name} {p.last_name}</strong><span>{p.patient_number}</span><small>{p.phone||'Mobile not recorded'}</small></button>)}</div></section>
     <section className="panel"><div className="panel-head"><h3>Entry guidance</h3></div><div className="entry-guidance"><p><strong>Offline consultation:</strong> register or select a patient, book appointment, open encounter, then collect payment as configured.</p><p><strong>Online consultation:</strong> use the same consultation record with an online visit mode; billing remains independent.</p><p><strong>Direct pharmacy:</strong> no patient registration is required unless a prescription or patient-linked record is needed.</p><p><strong>Walk-in billing:</strong> create and pay a consultation, laboratory or pharmacy invoice separately.</p></div></section>
   </div>
 </Page>;
}
const VACCINES=['BCG','Hepatitis B','OPV','IPV','Pentavalent','Rotavirus','PCV','Measles-Rubella','MMR','Typhoid','Hepatitis A','Varicella','DPT booster','Td','Influenza','HPV'];
function Vaccinations({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
  const [rows,setRows]=useState<Dict[]>([]); const [patients,setPatients]=useState<Dict[]>([]);
  const [show,setShow]=useState(false); const [edit,setEdit]=useState<Dict|null>(null); const [error,setError]=useState(''); const [filter,setFilter]=useState('pending'); const [gen,setGen]=useState(false); const [note,setNote]=useState(''); const [timeline,setTimeline]=useState<Dict[]>([]);
  async function load(){setRows(await api('/vaccinations'));setPatients(await api('/patients'));} useEffect(()=>{load();api('/vaccinations/schedule').then(setTimeline).catch(()=>{});},[]);
  async function generate(e:React.FormEvent<HTMLFormElement>){e.preventDefault();setError('');setNote('');const d:Dict=Object.fromEntries(new FormData(e.currentTarget) as any);try{const r=await api(`/vaccinations/schedule/${d.patient_id}`,{method:'POST'});setNote(`${r.created} added. ${r.skipped} left out (already listed, or the due date has passed).`);load();}catch(err:any){setError(err.message);}}
  const now=new Date(); const today=`${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')}`;
  const clinicName=JSON.parse(localStorage.getItem('hms_clinic')||'null')?.name||'the clinic';
  const niceDate=(d:string)=>{const [y,m,day]=d.split('-').map(Number);return new Date(y,m-1,day).toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'});};
  const state=(r:Dict)=>r.status==='given'?'given':r.due_date<today?'overdue':r.due_date===today?'due_today':'upcoming';
  async function submit(e:React.FormEvent<HTMLFormElement>){e.preventDefault();setError('');const d:Dict=Object.fromEntries(new FormData(e.currentTarget) as any);try{await api(edit?`/vaccinations/${edit.id}`:'/vaccinations',{method:edit?'PUT':'POST',body:JSON.stringify(d)});setShow(false);setEdit(null);load();}catch(err:any){setError(err.message);}}
  async function setStatus(id:string,value:string){await api(`/vaccinations/${id}/status?status=${value}`,{method:'PATCH'});load();}
  // Opens the clinic's own WhatsApp with the message typed; staff press Send there.
  function remind(r:Dict,p:Dict){
    const text=`Reminder from ${clinicName}: ${p.first_name} ${p.last_name}'s ${r.vaccine_name} vaccination is due on ${niceDate(r.due_date)}. Please visit the clinic.`;
    window.open(`https://wa.me/91${p.phone}?text=${encodeURIComponent(text)}`,'_blank','noopener');
    api(`/vaccinations/${r.id}/reminded`,{method:'PATCH'}).then(load).catch(()=>{});
  }
  const shown=rows.filter(r=>filter==='all'||(filter==='given'?r.status==='given':r.status!=='given'));
  const pending=rows.filter(r=>r.status!=='given');
  return <Page title="Vaccinations" action={<div className="actions"><button onClick={()=>{setError('');setNote('');setGen(true)}}>Generate schedule</button><button className="primary" onClick={()=>{setError('');setEdit(null);setShow(true)}}>＋ Add vaccination due</button></div>}>
    <div className="metric-grid mini"><article><div className="metric-icon">!</div><div><span>Overdue</span><strong>{pending.filter(r=>r.due_date<today).length}</strong></div></article><article><div className="metric-icon">◷</div><div><span>Due today</span><strong>{pending.filter(r=>r.due_date===today).length}</strong></div></article><article><div className="metric-icon">▦</div><div><span>Upcoming</span><strong>{pending.filter(r=>r.due_date>today).length}</strong></div></article></div>
    <div className="toolbar"><select aria-label="Show" value={filter} onChange={e=>setFilter(e.target.value)}><option value="pending">Pending</option><option value="given">Given</option><option value="all">All</option></select></div>
    <Table columns={[['Patient','patient'],['Mobile','mobile'],['Vaccine','vaccine_name'],['Due date','due'],['Status','state'],['Reminder','reminded'],['Action','action']]} rows={shown.map(r=>{const p=patients.find(x=>x.id===r.patient_id);const phoneOk=/^[0-9]{10}$/.test(p?.phone||'');return {id:r.id,patient:p?`${p.patient_number} · ${p.first_name} ${p.last_name}`:'—',mobile:p?.phone||'—',vaccine_name:r.vaccine_name,due:niceDate(r.due_date),state:<Status value={state(r)}/>,reminded:r.reminded_at?`Opened ${new Date(r.reminded_at+'Z').toLocaleDateString('en-IN')}`:'—',action:<div className="table-actions">{r.status!=='given'&&<button disabled={!p||!phoneOk} title={phoneOk?'Open WhatsApp with the reminder':'No valid mobile number'} onClick={()=>p&&remind(r,p)}>WhatsApp</button>}{r.status!=='given'?<button onClick={()=>setStatus(r.id,'given')}>Mark given</button>:<button onClick={()=>setStatus(r.id,'due')}>Undo</button>}<button onClick={()=>{setError('');setEdit(r);setShow(true)}}>Edit</button></div>};})}/>
    {show&&<Modal title={edit?'Edit vaccination':'Add vaccination due'} close={()=>setShow(false)}><form className="grid-form" onSubmit={submit}>{!edit&&<div className="span"><Select label="Patient" name="patient_id" options={patients.map(p=>[p.id,`${p.patient_number} · ${p.first_name} ${p.last_name}`])} required/></div>}<label>Vaccine<input name="vaccine_name" list="vaccine-names" defaultValue={edit?.vaccine_name||''} maxLength={120} required/><datalist id="vaccine-names">{VACCINES.map(v=><option key={v} value={v}/>)}</datalist></label><Field label="Due date" name="due_date" type="date" value={edit?.due_date} required/><div className="span"><label>Notes<textarea name="notes" defaultValue={edit?.notes||''}/></label></div>{error&&<div className="error span" role="alert">{error}</div>}<button className="primary span">Save</button></form></Modal>}
    {gen&&<Modal title="Generate vaccination schedule" close={()=>setGen(false)}><form className="grid-form" onSubmit={generate}><div className="span safety-note">Adds the patient's remaining doses from India's national schedule. Due dates are worked out from the recorded age, so they are approximate; correct any date with Edit.</div><div className="span"><Select label="Patient" name="patient_id" options={patients.map(p=>[p.id,`${p.patient_number} · ${p.first_name} ${p.last_name} · ${ageText(p.date_of_birth)}`])} required/></div>{note&&<div className="span safety-note" role="status">{note}</div>}{error&&<div className="error span" role="alert">{error}</div>}<button className="primary span">Generate</button></form></Modal>}
    <h3>India immunization schedule</h3>
    <Table columns={[['Age','age'],['Vaccines','vaccines']]} rows={timeline.map(t=>({id:t.age,age:t.age,vaccines:t.vaccines.join(', ')}))}/>
  </Page>;
}

function Setup({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
  const [depts,setDepts]=useState<Dict[]>([]); const [pracs,setPracs]=useState<Dict[]>([]); const [tests,setTests]=useState<Dict[]>([]);
  const [show,setShow]=useState(''); const [error,setError]=useState(''); const [editing,setEditing]=useState<Dict|null>(null);
  async function load(){setDepts(await api('/departments'));setPracs(await api('/practitioners'));setTests(await api('/lab/tests'));} useEffect(()=>{load()},[]);
  async function submit(path:string,e:React.FormEvent<HTMLFormElement>){e.preventDefault();setError('');const d:Dict=Object.fromEntries(new FormData(e.currentTarget) as any);if(d.price!==undefined)d.price=Number(d.price||0);try{await api(editing?`${path}/${editing.id}`:path,{method:editing?'PUT':'POST',body:JSON.stringify(d)});setShow('');setEditing(null);load();}catch(err:any){setError(err.message);}}
  const bar=(label:string,key:string)=><div className="page-head"><h3>{label}</h3><button className="primary" onClick={()=>{setError('');setEditing(null);setShow(key)}}>＋ Add</button></div>;
  const editBtn=(key:string,row:Dict)=><button onClick={()=>{setError('');setEditing(row);setShow(key)}}>Edit</button>;
  return <Page title="Clinic setup">
    <div className="safety-note">Add departments first, then doctors, then lab tests. These are needed before booking appointments or lab orders.</div>
    {bar('Departments','dept')}<Table columns={[['Code','code'],['Name','name'],['Action','action']]} rows={depts.map(d=>({...d,action:editBtn('dept',d)}))}/>
    {bar('Doctors','prac')}<Table columns={[['Name','full_name'],['Qualification','qualification'],['Department','department'],['Action','action']]} rows={pracs.map(p=>({...p,action:editBtn('prac',p),qualification:p.qualification||'—',department:depts.find(d=>d.id===p.department_id)?.name||'—'}))}/>
    {bar('Lab tests','test')}<Table columns={[['Code','test_code'],['Test','test_name'],['Specimen','specimen_type'],['Price','price'],['Action','action']]} rows={tests.map(t=>({...t,action:editBtn('test',t),specimen_type:t.specimen_type||'—'}))}/>
    {show==='dept'&&<Modal title={editing?'Edit department':'Add department'} close={()=>setShow('')}><form className="grid-form" onSubmit={e=>submit('/departments',e)}><Field label="Code" name="code" value={editing?.code} required/><Field label="Name" name="name" value={editing?.name} required/>{error&&<div className="error span">{error}</div>}<button className="primary span">Save</button></form></Modal>}
    {show==='prac'&&<Modal title={editing?'Edit doctor':'Add doctor'} close={()=>setShow('')}><form className="grid-form" onSubmit={e=>submit('/practitioners',e)}><Field label="Full name" name="full_name" value={editing?.full_name} required/><Field label="Qualification" name="qualification" value={editing?.qualification}/><Select label="Department" name="department_id" options={depts.map(d=>[d.id,d.name])} value={editing?.department_id} required/>{error&&<div className="error span">{error}</div>}<button className="primary span">Save</button></form></Modal>}
    {show==='test'&&<Modal title={editing?'Edit lab test':'Add lab test'} close={()=>setShow('')}><form className="grid-form" onSubmit={e=>submit('/lab/tests',e)}><Field label="Code" name="test_code" value={editing?.test_code} required/><Field label="Test name" name="test_name" value={editing?.test_name} required/><Field label="Specimen" name="specimen_type" value={editing?.specimen_type}/><Field label="Price" name="price" type="number" value={editing?.price}/>{error&&<div className="error span">{error}</div>}<button className="primary span">Save</button></form></Modal>}
  </Page>;
}

function Modal({title,close,children}:{title:string;close:()=>void;children:React.ReactNode}){return <div className="modal-backdrop"><section className="modal"><div className="modal-head"><h3>{title}</h3><button onClick={close}>×</button></div>{children}</section></div>}
function Field({label,name,type='text',required=false,value}:{label:string;name:string;type?:string;required?:boolean;value?:any}){return <label>{label}<input name={name} type={type} required={required} defaultValue={value??undefined} step={type==='number'?'any':undefined}/></label>}
function Select({label,name,options,required=false,value}:{label:string;name:string;options:any[];required?:boolean;value?:any}){return <label>{label}<select name={name} required={required} defaultValue={value??''}><option value="">Select…</option>{options.map(o=>{const value=Array.isArray(o)?o[0]:o;const text=Array.isArray(o)?o[1]:o;return <option key={value} value={value}>{text}</option>})}</select></label>}
function Status({value}:{value:string}){return <span className={`status ${value}`}>{value.replace('_',' ')}</span>}
function Empty({text}:{text:string}){return <div className="empty">{text}</div>}
function Table({columns,rows}:{columns:string[][];rows:Dict[]}){return rows.length?<div className="table-wrap"><table><thead><tr>{columns.map(c=>c[0]) .map((x,i)=><th key={i}>{x}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={r.id||i}>{columns.map(c=><td key={c[1]}>{r[c[1]]}</td>)}</tr>)}</tbody></table></div>:<Empty text="No records found"/>}

// Opening a bill starts printing straight away; the preview stays open behind the print dialog.
function useAutoPrint(){useEffect(()=>{const t=setTimeout(()=>window.print(),300);return ()=>clearTimeout(t);},[]);}

function InvoiceModal({invoice,patient,close}:{invoice:Dict;patient?:Dict;close:()=>void}){
 useAutoPrint();
 const clinicName=JSON.parse(localStorage.getItem('hms_clinic')||'null')?.name||'Bharat HMS';
 const label=String(invoice.invoice_type||'').replace(/^./,(c:string)=>c.toUpperCase());
 return <Modal title="Invoice" close={close}><div className="receipt" id="print-receipt"><header><div><strong>{clinicName}</strong><span>{label} invoice</span></div><b>INVOICE</b></header><div className="receipt-meta"><span><b>Invoice:</b> {invoice.invoice_number}</span><span><b>Date:</b> {invoice.created_at?new Date(invoice.created_at).toLocaleString():''}</span></div><div className="receipt-patient"><b>{patient?`${patient.first_name} ${patient.last_name}`:'Patient'}</b><span>{patient?`${patient.patient_number} · Age ${ageText(patient.date_of_birth)}`:''}</span></div><table><thead><tr><th>Description</th><th>Amount</th></tr></thead><tbody><tr><td>{label} charges</td><td>₹ {invoice.subtotal}</td></tr></tbody></table><div className="receipt-total"><span>Subtotal</span><b>₹ {invoice.subtotal}</b><span>Tax</span><b>₹ {invoice.tax}</b><span>Discount</span><b>₹ {invoice.discount}</b><span>Grand total</span><b>₹ {invoice.grand_total}</b><span>Status</span><b>{invoice.status==='posted'?'Paid':'Unpaid'}</b></div></div><div className="modal-actions"><button onClick={close}>Close</button><button className="primary" onClick={()=>window.print()}>Print invoice</button></div></Modal>;
}

function ReceiptModal({receipt,close}:{receipt:Dict;close:()=>void}){
 useAutoPrint();
 const sale=receipt.sale||{}; const patient=receipt.patient;
 return <Modal title="Pharmacy receipt" close={close}><div className="receipt" id="print-receipt"><header><div><strong>{receipt.clinic?.name || 'Bharat HMS'}</strong><span>Pharmacy</span></div><b>RECEIPT</b></header><div className="receipt-meta"><span><b>Receipt:</b> {sale.invoice_number}</span><span><b>Date:</b> {sale.created_at?new Date(sale.created_at).toLocaleString():''}</span></div><div className="receipt-patient"><b>{patient?`${patient.first_name} ${patient.last_name}`:'Walk-in patient'}</b><span>{patient?.patient_number||''}</span></div><table><thead><tr><th>Medicine</th><th>Qty</th><th>Amount</th></tr></thead><tbody>{(receipt.items||[]).map((item:any)=><tr key={item.id}><td>{item.medicine?.brand_name||'Medicine'}</td><td>{item.quantity}</td><td>₹ {item.unit_price*item.quantity}</td></tr>)}</tbody></table><div className="receipt-total"><span>Subtotal</span><b>₹ {sale.subtotal}</b><span>Tax</span><b>₹ {sale.tax}</b><span>Discount</span><b>₹ {sale.discount}</b><span>Grand total</span><b>₹ {sale.grand_total}</b><span>Paid</span><b>₹ {receipt.paid}</b><span>Balance</span><b>₹ {receipt.balance}</b></div></div><div className="modal-actions"><button onClick={close}>Close</button><button className="primary" onClick={()=>window.print()}>Print receipt</button></div></Modal>;
}

function SaleModal({meds,patients,prescriptions,close,sale}:{meds:Dict[];patients:Dict[];prescriptions:Dict[];close:()=>void;sale:(e:React.FormEvent<HTMLFormElement>)=>Promise<void>}){return <Modal title="Dispense medicine" close={close}><form className="grid-form" onSubmit={sale}><Select label="Prescription (optional)" name="prescription_id" options={prescriptions.map(p=>[p.id,p.prescription_number])}/><Select label="Patient (leave blank for walk-in)" name="patient_id" options={patients.map(p=>[p.id,`${p.patient_number} · ${p.first_name} ${p.last_name}`])}/><Select label="Medicine" name="medicine_id" options={meds.map(m=>[m.id,`${m.brand_name} · Stock ${m.stock_quantity}`])} required/><Field label="Quantity" name="quantity" type="number" required/><Field label="Unit price" name="unit_price" type="number" required/><Field label="Discount" name="discount" type="number"/><div className="span safety-note">Check patient allergies and medicine expiry before confirming. Walk-in dispensing does not require patient registration.</div><button className="primary span">Review & complete sale</button></form></Modal>}

function Priority({api}:{api:(p:string,o?:RequestInit)=>Promise<any>}) {
  const [rows,setRows]=useState<Dict[]>([]);
  useEffect(()=>{api('/appointments').then(setRows).catch(()=>{})},[]);
  return rows.length?<table><tbody>{rows.slice(0,5).map(r=><tr key={r.id}><td><b>{r.reason||'Consultation'}</b><small>{new Date(r.scheduled_start).toLocaleString()}</small></td><td><Status value={r.status}/></td></tr>)}</tbody></table>:<Empty text="No appointments scheduled yet"/>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
