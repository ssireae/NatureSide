import { useState, useEffect, useCallback } from 'react';
import {
  X,
  ShieldCheck,
  ExternalLink,
  Copy,
  Check,
  RefreshCw,
  LogIn,
  LogOut,
  FolderOpen,
  Upload,
  AlertCircle,
  CheckCircle,
  Loader2,
  Puzzle,
  Terminal,
  Globe,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { isElectron } from '../utils/platform';

function formatCountdown(msRemaining) {
  const totalSec = Math.max(0, Math.floor(msRemaining / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${String(sec).padStart(2, '0')}`;
}

export default function ConnectYTMModal({
  open,
  hasAuth = false,
  onClose,
  onConnected,
  onLoggedOut,
  onStartSync,
}) {
  const [browserInfo, setBrowserInfo] = useState({ available: true, name: 'Chrome / Edge' });
  const [browserBusy, setBrowserBusy] = useState(false);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [advMethod, setAdvMethod] = useState('import'); // 'import' | 'firefox' | 'extension'

  const [pairing, setPairing] = useState({ code: '', port: 3000, expiresAt: 0 });
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [copiedCode, setCopiedCode] = useState(false);

  const [rawInput, setRawInput] = useState('');
  const [authUser, setAuthUser] = useState('0');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState(null); // { kind: 'ok' | 'err', text }

  const refreshPairingCode = useCallback(async () => {
    if (!isElectron || !window.api?.ytm?.createPairingSession) return;
    try {
      const ses = await window.api.ytm.createPairingSession();
      if (ses?.code) {
        setPairing({
          code: ses.code,
          port: ses.port || 3000,
          expiresAt: ses.expiresAt || Date.now() + 300000,
        });
        setNowMs(Date.now());
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!open || !isElectron) return undefined;

    window.api?.ytm?.getExternalBrowserInfo?.().then((info) => {
      if (info && typeof info.available === 'boolean') {
        setBrowserInfo({
          available: info.available,
          name: info.name || 'Chrome / Edge',
        });
      }
    }).catch(() => {});

    const offAuth = window.api?.ytm?.onAuthChanged?.((info) => {
      if (info?.hasAuth) {
        const label = info.accountName
          ? `Signed in as ${info.accountName}${info.channelHandle ? ` (${info.channelHandle})` : ''}!`
          : 'YouTube Music session verified and connected!';
        setStatus({ kind: 'ok', text: label });
        onConnected?.(info);
      }
    });

    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      offAuth?.();
      window.removeEventListener('keydown', onKeyDown);
      window.api?.ytm?.cancelExternalBrowserLogin?.().catch(() => {});
      window.api?.ytm?.clearPairingSession?.().catch(() => {});
    };
  }, [open, onClose, onConnected]);

  useEffect(() => {
    if (!open || !showAdvanced || advMethod !== 'extension') return undefined;
    const initTimer = setTimeout(() => { refreshPairingCode(); }, 0);
    const tick = setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearTimeout(initTimer);
      clearInterval(tick);
    };
  }, [open, showAdvanced, advMethod, refreshPairingCode]);

  if (!open) return null;

  const remainingMs = Math.max(0, pairing.expiresAt - nowMs);
  const codeExpired = pairing.code && remainingMs === 0;

  const handleBrowserLogin = async () => {
    if (browserBusy || busy) return;
    setBrowserBusy(true);
    setStatus(null);
    try {
      const res = await window.api?.ytm?.loginWithExternalBrowser?.();
      if (res?.success) {
        const who = res.accountName
          ? `Signed in via ${res.browserName || 'browser'} as ${res.accountName}!`
          : 'Signed in via external browser and captured cookies cleanly!';
        setStatus({ kind: 'ok', text: who });
      } else if (res?.canceled) {
        setStatus({ kind: 'err', text: res.error || 'Browser sign-in was canceled before completion.' });
      } else {
        setStatus({ kind: 'err', text: res?.error || 'Could not complete external browser sign-in.' });
      }
    } catch (err) {
      setStatus({ kind: 'err', text: err?.message || 'External browser login failed.' });
    } finally {
      setBrowserBusy(false);
    }
  };

  const handleCancelBrowserLogin = async () => {
    await window.api?.ytm?.cancelExternalBrowserLogin?.().catch(() => {});
    setBrowserBusy(false);
  };

  const handleLogout = async () => {
    if (busy || browserBusy) return;
    setBusy(true);
    setStatus(null);
    try {
      await window.api?.ytm?.logout?.();
      setRawInput('');
      onLoggedOut?.();
      setStatus({
        kind: 'ok',
        text: 'Logged out of YouTube Music cleanly. Local session cookies were deleted.',
      });
    } catch (err) {
      setStatus({ kind: 'err', text: err?.message || 'Failed to log out.' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportSubmit = async () => {
    if (busy || browserBusy) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await window.api?.ytm?.importSession?.({
        rawInput,
        authUser: authUser.trim() || null,
      });
      if (res?.success) {
        setRawInput('');
        const label = res.accountName
          ? `Verified and connected as ${res.accountName}${res.channelHandle ? ` (${res.channelHandle})` : ''}!`
          : 'Session verified and saved cleanly.';
        setStatus({ kind: 'ok', text: label });
      } else {
        setStatus({ kind: 'err', text: res?.error || 'Could not validate those cookies.' });
      }
    } catch (err) {
      setStatus({ kind: 'err', text: err?.message || 'Import failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePickFile = async () => {
    if (busy || browserBusy) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await window.api?.ytm?.pickAndImportCookiesFile?.();
      if (res?.canceled) return;
      if (res?.success) {
        const label = res.accountName
          ? `Imported file cleanly — signed in as ${res.accountName}!`
          : 'Imported cookies.txt and verified YouTube Music session!';
        setStatus({ kind: 'ok', text: label });
      } else {
        setStatus({ kind: 'err', text: res?.error || 'Could not validate selected file.' });
      }
    } catch (err) {
      setStatus({ kind: 'err', text: err?.message || 'Failed to read selected file.' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportFirefox = async () => {
    if (busy || browserBusy) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await window.api?.ytm?.importFromFirefox?.();
      if (res?.success) {
        const label = res.accountName
          ? `Imported Firefox session — signed in as ${res.accountName}!`
          : 'Imported logged-in Firefox session cleanly!';
        setStatus({ kind: 'ok', text: label });
      } else {
        setStatus({ kind: 'err', text: res?.error || 'No active Firefox YouTube Music session found.' });
      }
    } catch (err) {
      setStatus({ kind: 'err', text: err?.message || 'Firefox import failed.' });
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCode = () => {
    if (!pairing.code) return;
    window.api?.copyText?.(pairing.code);
    setCopiedCode(true);
    setTimeout(() => setCopiedCode(false), 1800);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="YouTube Music Account"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      style={{ background: 'var(--md-scrim)', backdropFilter: 'blur(8px)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="w-full max-w-xl max-h-[88vh] rounded-3xl border shadow-2xl flex flex-col overflow-hidden"
        style={{
          background: 'var(--md-surface-container-low)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
      >
        {/* Header */}
        <header
          className="px-6 py-4 border-b flex items-center justify-between gap-4 shrink-0"
          style={{ borderColor: 'var(--md-outline-variant)' }}
        >
          <div className="flex items-center gap-3">
            <div
              className="w-9 h-9 rounded-2xl flex items-center justify-center shrink-0"
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              <ShieldCheck size={18} />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight">YouTube Music Account</h2>
              <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                Signs in via your real browser — NatureSide never sees your Google password
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account modal"
            className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer"
            style={{ color: 'var(--md-on-surface-variant)' }}
          >
            <X size={16} />
          </button>
        </header>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-4">
          {/* Status Card */}
          <div
            className="p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            style={{
              background: 'var(--md-surface-container)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2">
                <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${hasAuth ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                <span className="text-xs font-bold uppercase tracking-wider">
                  {hasAuth ? 'Logged In to YouTube Music' : 'Guest Mode (No Login Required)'}
                </span>
              </div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                Search, streaming, downloads, lyrics, and Listen Together work logged out. Log in only if you want to sync personal Liked Songs &amp; History.
              </p>
            </div>

            {hasAuth && (
              <div className="flex items-center gap-2 shrink-0">
                {onStartSync && (
                  <button
                    type="button"
                    onClick={() => {
                      onStartSync();
                      onClose?.();
                    }}
                    className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    style={{
                      background: 'var(--md-primary)',
                      color: 'var(--md-on-primary)',
                    }}
                  >
                    <RefreshCw size={12} /> Sync Liked
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || browserBusy}
                  onClick={handleLogout}
                  className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 hover:brightness-110"
                  style={{
                    background: 'rgba(239, 68, 68, 0.16)',
                    color: '#fca5a5',
                  }}
                >
                  <LogOut size={12} /> Log Out
                </button>
              </div>
            )}
          </div>

          {/* Primary 1-Click External Browser Login */}
          <div
            className="p-5 rounded-2xl border space-y-3"
            style={{
              background: 'var(--md-surface-container)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <div>
              <h3 className="text-sm font-bold">1-Click Browser Login (Recommended)</h3>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                Opens your real <strong>{browserInfo.name}</strong> browser to Google&apos;s official login page (no white screen, no extension setup, and Passkeys / 2FA work normally). Once{' '}
                <code className="font-mono">music.youtube.com</code> loads, NatureSide automatically grabs the YouTube session cookies and closes the helper window.
              </p>
            </div>

            {!browserBusy ? (
              <button
                type="button"
                disabled={busy || !browserInfo.available}
                onClick={handleBrowserLogin}
                className="w-full py-3 px-4 rounded-full text-xs font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 hover:brightness-110 m3-transition"
                style={{
                  background: 'var(--md-primary)',
                  color: 'var(--md-on-primary)',
                }}
              >
                <LogIn size={15} />
                {hasAuth
                  ? `Switch / Refresh Account via ${browserInfo.name}`
                  : `Login with ${browserInfo.name}`}
              </button>
            ) : (
              <div
                className="p-3.5 rounded-2xl border flex items-center justify-between gap-3"
                style={{
                  background: 'var(--md-surface-container-high)',
                  borderColor: 'var(--md-outline-variant)',
                }}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <Loader2 size={16} className="animate-spin shrink-0" style={{ color: 'var(--md-primary)' }} />
                  <p className="text-xs leading-snug">
                    Sign in inside the <strong>{browserInfo.name}</strong> window that just opened — waiting for <code className="font-mono">music.youtube.com</code>...
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleCancelBrowserLogin}
                  className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer shrink-0"
                  style={{ background: 'var(--md-surface-container-highest)' }}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>

          {/* Subtle Collapsible Backup Options */}
          <div
            className="rounded-2xl border overflow-hidden"
            style={{
              background: 'var(--md-surface-container)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className="w-full px-4 py-3 flex items-center justify-between text-xs font-semibold cursor-pointer hover:bg-white/[0.03]"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              <span>Other ways to connect (cookies.txt, Copy as cURL, Firefox, or Extension)</span>
              {showAdvanced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>

            {showAdvanced && (
              <div className="px-4 pb-4 pt-1 space-y-3 border-t" style={{ borderColor: 'var(--md-outline-variant)' }}>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl" style={{ background: 'var(--md-surface-container-high)' }}>
                  {[
                    { id: 'import', label: 'cookies.txt / cURL', icon: Terminal },
                    { id: 'firefox', label: 'Firefox Profile', icon: Globe },
                    { id: 'extension', label: 'Extension Code', icon: Puzzle },
                  ].map(({ id, label, icon: Icon }) => {
                    const active = advMethod === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setAdvMethod(id)}
                        className="flex items-center justify-center gap-1.5 px-2 py-2 rounded-lg text-[11px] font-semibold cursor-pointer"
                        style={{
                          background: active ? 'var(--md-secondary-container)' : 'transparent',
                          color: active ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface-variant)',
                        }}
                      >
                        <Icon size={12} /> {label}
                      </button>
                    );
                  })}
                </div>

                {advMethod === 'import' && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={busy || browserBusy}
                        onClick={handlePickFile}
                        className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        style={{ background: 'var(--md-surface-container-highest)' }}
                      >
                        <Upload size={12} /> Choose cookies.txt File
                      </button>
                      <button
                        type="button"
                        onClick={() => window.api?.ytm?.openExternalLogin?.()}
                        className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        style={{ background: 'var(--md-surface-container-highest)' }}
                      >
                        <ExternalLink size={12} /> Open music.youtube.com
                      </button>
                    </div>
                    <textarea
                      rows={4}
                      value={rawInput}
                      onChange={(e) => setRawInput(e.target.value)}
                      placeholder="Paste Copy as cURL (bash/cmd), Netscape cookies.txt text, JSON cookies, or Cookie: header..."
                      className="w-full rounded-xl p-3 text-xs font-mono border outline-none resize-y"
                      style={{
                        background: 'var(--md-surface-container-lowest, rgba(0,0,0,0.28))',
                        borderColor: 'var(--md-outline-variant)',
                        color: 'var(--md-on-surface)',
                      }}
                    />
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                        <span>Account Index:</span>
                        <input
                          type="text"
                          value={authUser}
                          onChange={(e) => setAuthUser(e.target.value.replace(/[^0-9]/g, ''))}
                          className="w-12 px-2 py-1 rounded-lg border text-xs font-mono text-center outline-none"
                          style={{
                            background: 'var(--md-surface-container-high)',
                            borderColor: 'var(--md-outline-variant)',
                            color: 'var(--md-on-surface)',
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        disabled={busy || browserBusy || !rawInput.trim()}
                        onClick={handleImportSubmit}
                        className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                        style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                      >
                        {busy ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle size={12} />}
                        Verify &amp; Save
                      </button>
                    </div>
                  </div>
                )}

                {advMethod === 'firefox' && (
                  <div className="space-y-2.5">
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                      If you already signed in to <code className="font-mono">music.youtube.com</code> inside Firefox, click below to import directly from your Firefox profile.
                    </p>
                    <button
                      type="button"
                      disabled={busy || browserBusy}
                      onClick={handleImportFirefox}
                      className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                    >
                      <Globe size={13} /> Import Session from Firefox
                    </button>
                  </div>
                )}

                {advMethod === 'extension' && (
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span style={{ color: 'var(--md-on-surface-variant)' }}>
                        Port <code className="font-mono">{pairing.port}</code> · {codeExpired ? 'Expired' : `Expires in ${formatCountdown(remainingMs)}`}
                      </span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={refreshPairingCode}
                          className="px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer"
                          style={{ background: 'var(--md-surface-container-highest)' }}
                        >
                          New Code
                        </button>
                        <button
                          type="button"
                          onClick={() => window.api?.ytm?.openExtensionFolder?.()}
                          className="px-2.5 py-1 rounded-full text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                          style={{ background: 'var(--md-surface-container-highest)' }}
                        >
                          <FolderOpen size={11} /> Extension Folder
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <div
                        className="flex-1 py-2 px-3 rounded-xl border text-center font-mono text-lg font-extrabold tracking-[0.2em]"
                        style={{
                          background: 'var(--md-surface-container-lowest, rgba(0,0,0,0.28))',
                          borderColor: 'var(--md-outline-variant)',
                          color: 'var(--md-primary)',
                        }}
                      >
                        {pairing.code || '--------'}
                      </div>
                      <button
                        type="button"
                        onClick={handleCopyCode}
                        className="px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        style={{ background: 'var(--md-surface-container-highest)' }}
                      >
                        {copiedCode ? <Check size={13} /> : <Copy size={13} />} {copiedCode ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Live Status Feedback */}
          {status && (
            <div
              className="p-3.5 rounded-2xl border flex items-start gap-2.5 text-xs"
              style={
                status.kind === 'ok'
                  ? {
                      background: 'rgba(16, 185, 129, 0.12)',
                      borderColor: 'rgba(52, 211, 153, 0.35)',
                      color: '#6ee7b7',
                    }
                  : {
                      background: 'rgba(239, 68, 68, 0.12)',
                      borderColor: 'rgba(248, 113, 113, 0.35)',
                      color: '#fca5a5',
                    }
              }
            >
              {status.kind === 'ok' ? (
                <CheckCircle size={15} className="shrink-0 mt-0.5" />
              ) : (
                <AlertCircle size={15} className="shrink-0 mt-0.5" />
              )}
              <span className="leading-relaxed">{status.text}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
