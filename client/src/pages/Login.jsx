import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { apiError } from '../lib/api';
import { homePath } from '../lib/roles';
import BrandMark from '../components/BrandMark';
import PasswordInput from '../components/PasswordInput';
import '../styles/shell.css';

export default function Login() {
  const { user, login } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={homePath(user)} replace />;

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const u = await login(email.trim(), password);
      nav(loc.state?.from || homePath(u), { replace: true });
    } catch (err) {
      setError(apiError(err).message);
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <main className="card login-card">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <BrandMark size={40} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 18, lineHeight: 1.1 }}>Mamarbz</span>
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>Back office</span>
          </div>
        </div>
        <h1 className="page-title" style={{ fontSize: 32 }}>Sign in</h1>
        <form onSubmit={submit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {error && <div className="banner-err" role="alert">{error}</div>}
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="password">Password</label>
            <PasswordInput id="password" className="input" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-primary" style={{ width: '100%' }} disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </main>
      <p style={{ margin: 0, fontSize: 14, color: 'var(--muted)' }}><a href="/privacy">Privacy policy</a> · <a href="/delete-account">Delete your account</a></p>
    </div>
  );
}
