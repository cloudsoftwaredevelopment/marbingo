import { useRef, useState } from 'react';
import api, { apiError } from '../lib/api';
import { MIN_PASSWORD, makeTempPassword } from '../lib/tempPassword';
import { useModal } from '../pages/Orders';
import '../styles/forms.css';
import '../styles/orders.css';

// A manager sets a temporary password for someone who forgot theirs, then passes it on.
// The server signs that person out everywhere and lifts a "too many wrong passwords" block.
export default function ResetPasswordDialog({ user, onClose }) {
  const saving = useRef(false);
  // Not while saving: closing then could lose a password that was just set.
  const close = () => { if (!saving.current) onClose(); };
  const ref = useModal(close);
  const [pw, setPw] = useState(() => makeTempPassword());
  const [done, setDone] = useState('');
  const [copied, setCopied] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [fieldErr, setFieldErr] = useState('');
  const name = `${user.firstName} ${user.lastName}`;
  const isAgent = user.role === 'AGENT';

  async function submit(e) {
    e.preventDefault();
    const password = pw.trim(); // phone keyboards add a space after a word
    setErr(''); setFieldErr('');
    if (password.length < MIN_PASSWORD) { setFieldErr(`Use at least ${MIN_PASSWORD} characters.`); return; }
    saving.current = true; setBusy(true);
    try {
      await api.put('/users/' + user.id, { password });
      setDone(password);
    } catch (e2) {
      const a = apiError(e2);
      if (a.fields.password) setFieldErr(a.fields.password); else setErr(a.message);
    }
    saving.current = false; setBusy(false);
  }

  async function copy() {
    try { await navigator.clipboard.writeText(done); setCopied('Copied.'); } catch { setCopied('Couldn’t copy. Press and hold the password to select it.'); }
  }

  if (done) {
    return (
      <div className="modal-back">
        <div ref={ref} className="modal pw-modal" role="dialog" aria-modal="true" aria-labelledby="rp-h">
          <h2 id="rp-h">Password reset for {name}</h2>
          <div className="temp-pw">{done}</div>
          <p>
            Give this password to {user.firstName}. They sign in with it and their email, <strong className="wrap-any">{user.email}</strong>.{' '}
            {isAgent ? 'They need an internet connection to sign in on the tablet.' : 'Ask them to change it in My profile after signing in.'}
          </p>
          <p className="hint">You can’t see this password again after you close this. If it gets lost, reset it again.</p>
          <p role="status" className="hint">{copied}</p>
          <div className="actions">
            <button key="copy" type="button" className="btn btn-secondary" onClick={copy}>Copy password</button>
            <button key="done" type="button" className="btn btn-primary" onClick={close} autoFocus>Done</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-back">
      <form ref={ref} className="modal pw-modal" role="dialog" aria-modal="true" aria-labelledby="rp-h" onSubmit={submit} noValidate>
        <h2 id="rp-h">Reset password for {name}</h2>
        <p>This signs {user.firstName} out everywhere. The old password stops working straight away.</p>
        {isAgent && (
          <p>On the tablet, location stops until {user.firstName} signs in again. Saved orders are kept, but an order still being typed can be lost, so call them first.</p>
        )}
        {!user.active && <p>This account is inactive. {user.firstName} can’t sign in until you also set it to Active.</p>}
        <div className="field">
          <label htmlFor="rp-pw">Temporary password</label>
          <div className="sku-row">
            <input id="rp-pw" className={'input mono' + (fieldErr ? ' invalid' : '')} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-describedby="rp-hint" aria-invalid={!!fieldErr} />
            <button type="button" className="btn btn-secondary" onClick={() => { setPw(makeTempPassword()); setFieldErr(''); }}>Make another</button>
          </div>
          <span id="rp-hint" className="hint">Use this one or type your own, at least {MIN_PASSWORD} characters.</span>
          {fieldErr && <span role="alert" className="err">{fieldErr}</span>}
        </div>
        {err && <div role="alert" className="banner-err">{err}</div>}
        <div className="actions">
          <button key="cancel" type="button" className="btn btn-ghost" onClick={close} disabled={busy} data-autofocus>Cancel</button>
          <button key="save" type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Reset password'}</button>
        </div>
      </form>
    </div>
  );
}
