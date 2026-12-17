'use client';
// Checks every minute that this admin login is still valid. When the security console changes the
// password, every open admin is signed out at once and this notice is shown.
import { useEffect, useState } from 'react';

export default function VaultWatch() {
  const [out, setOut] = useState(false);
  useEffect(() => {
    let stop = false;
    const check = async () => {
      try {
        const r = await fetch('/api/vault-alive', { cache: 'no-store', credentials: 'same-origin' });
        const j = await r.json().catch(() => ({}));
        if (!stop && j && j.ok === false) setOut(true);
      } catch { /* offline: try again next minute */ }
    };
    const t = setInterval(check, 60_000);
    const f = () => document.visibilityState === 'visible' && check();
    document.addEventListener('visibilitychange', f);
    check();
    return () => { stop = true; clearInterval(t); document.removeEventListener('visibilitychange', f); };
  }, []);
  if (!out) return null;
  return (
    <div role="alertdialog" aria-modal="true" style={{ position: 'fixed', inset: 0, zIndex: 99999, background: 'rgba(15,23,42,.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ background: '#fff', borderRadius: 14, maxWidth: 420, width: '100%', padding: '28px 24px', textAlign: 'center', boxShadow: '0 20px 50px rgba(0,0,0,.25)', fontFamily: 'inherit' }}>
        <div style={{ fontSize: 40, lineHeight: 1 }}>🔒</div>
        <h2 style={{ margin: '12px 0 6px', fontSize: 20, color: '#0f172a' }}>You have been signed out</h2>
        <p style={{ margin: 0, color: '#475569', fontSize: 14, lineHeight: 1.6 }}>The admin password was changed for security, so this session has ended. Only the owner can open the admin again.</p>
        <button onClick={() => location.replace('/')} style={{ marginTop: 18, background: '#0f172a', color: '#fff', border: 0, borderRadius: 8, padding: '10px 22px', fontSize: 14, cursor: 'pointer' }}>OK</button>
      </div>
    </div>
  );
}
