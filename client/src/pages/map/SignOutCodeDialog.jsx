import { useCallback, useEffect, useState } from 'react';
import api, { apiError } from '../../lib/api';
import { useModal } from '../Orders';
import { codeStatusLabel, countdownText, formatCode } from './signOutCode';
import { agentName, fmtDay, fmtTime } from './util';

// A manager makes a one-time code that the agent types into the tablet app to sign out.
export default function SignOutCodeDialog({ agent, onClose }) {
  const ref = useModal(onClose);
  const [made, setMade] = useState(null); // { id, code, expiresAt } shown once
  const [recent, setRecent] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [now, setNow] = useState(Date.now());
  const name = agentName(agent);

  const loadRecent = useCallback(() => api.get('/tracking/sign-out-codes', { params: { agentId: agent.id, limit: 5 } })
    .then((r) => setRecent(Array.isArray(r.data) ? r.data : r.data?.codes || []))
    .catch(() => {}), [agent.id]);

  useEffect(() => {
    loadRecent();
    const t = setInterval(loadRecent, 5000);
    return () => clearInterval(t);
  }, [loadRecent]);

  useEffect(() => {
    if (!made) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [made]);

  async function make() {
    setBusy(true); setErr('');
    try {
      const { data } = await api.post(`/tracking/agents/${agent.id}/sign-out-code`);
      setMade({ id: data.id, code: data.code, expiresAt: data.expiresAt });
      setNow(Date.now());
      loadRecent();
    } catch (e) {
      setErr(apiError(e).message);
    }
    setBusy(false);
  }

  async function cancel() {
    setBusy(true); setErr('');
    try {
      await api.delete(`/tracking/sign-out-codes/${made.id}`);
      setMade(null);
      loadRecent();
    } catch (e) {
      setErr(apiError(e).message);
    }
    setBusy(false);
  }

  const current = made ? recent.find((c) => c.id === made.id) : null;
  const status = current?.status || (made ? 'active' : null);
  const expired = made && (status === 'expired' || new Date(made.expiresAt).getTime() <= now);
  const showCode = made && status === 'active' && !expired;

  let statusText = '';
  if (made && status === 'used') statusText = `Used at ${fmtTime(current.usedAt)}, ${agent.firstName} is signed out.`;
  else if (made && status === 'locked') statusText = 'Locked after 5 wrong tries. Make a new code.';
  else if (made && status === 'revoked') statusText = 'This code was cancelled.';
  else if (made && expired) statusText = 'This code has expired. Make a new one.';
  else if (made && current?.attempts > 0) statusText = `Waiting to be used. ${current.attempts} wrong ${current.attempts === 1 ? 'try' : 'tries'} so far.`;
  else if (made) statusText = 'Waiting to be used.';

  return (
    <div className="modal-back">
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="so-h">
        <h2 id="so-h">Sign-out code for {name}</h2>
        {!made && (
          <p>The agent can only sign out of the tablet app with a code from a manager. Make a code only when you are on the phone with the agent.</p>
        )}
        {showCode && (
          <>
            <div className="so-code" aria-label={`Code ${made.code.split('').join(' ')}`}>{formatCode(made.code)}</div>
            <div className="so-count" role="timer">Expires in {countdownText(made.expiresAt, now)}</div>
            <p>Read this code to {agent.firstName}. It works once, for 30 minutes, and the tablet needs a connection.</p>
          </>
        )}
        {made && <p role="status" style={{ fontWeight: 600 }}>{statusText}</p>}
        {err && <div role="alert" className="banner-err">{err}</div>}
        {recent.length > 0 && (
          <div>
            <h3 className="h2" style={{ fontSize: 14 }}>Recent codes</h3>
            <ul className="so-recent">
              {recent.map((c) => (
                <li key={c.id}>
                  <span>{fmtDay(c.createdAt)} {fmtTime(c.createdAt)}{c.issuedBy ? ` · ${agentName(c.issuedBy)}` : ''}</span>
                  <span className="hint">{codeStatusLabel(c.status)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
          {showCode && <button type="button" className="btn btn-secondary" onClick={cancel} disabled={busy}>Cancel code</button>}
          {made ? (
            <button type="button" className="btn btn-primary" onClick={make} disabled={busy}>New code</button>
          ) : (
            <button type="button" className="btn btn-primary" onClick={make} disabled={busy} data-autofocus>{busy ? 'Making…' : 'Make code'}</button>
          )}
        </div>
      </div>
    </div>
  );
}
