import { useState } from 'react';
import { Download, CheckCircle, AlertCircle, Pause, ArrowUpRight, X } from 'lucide-react';

export default function DownloadProgress({
  syncState,
  activeCount = 0,
  onRetrySync,
  onOpenConnect,
  onPauseAll,
  onOpenDownloads,
  onDismiss,
}) {
  const { isRunning, currentSong, percent, speed, eta, statusMessage } = syncState;
  const [isRefreshingAuth, setIsRefreshingAuth] = useState(false);

  const isError = statusMessage?.startsWith('Error');
  const isDone = statusMessage === 'Sync complete!' || statusMessage?.startsWith('Queued ');
  const isAuthError = statusMessage?.toLowerCase().includes('authentication') || statusMessage?.toLowerCase().includes('login session');
  const showProgress = isRunning || activeCount > 0 || (Boolean(statusMessage) && !isDone);

  if (!showProgress && !isDone) return null;

  const handleRefreshLogin = async () => {
    if (onOpenConnect) {
      onOpenConnect();
      return;
    }
    if (isRefreshingAuth) return;
    setIsRefreshingAuth(true);
    try {
      const res = await window.api.refreshLogin();
      if (res?.success && onRetrySync) onRetrySync();
    } finally {
      setIsRefreshingAuth(false);
    }
  };

  return (
    <div className="mx-6 mt-4 mb-1 shrink-0">
      <div
        className="rounded-2xl px-4 py-3 border flex items-center gap-3"
        style={
          isError
            ? { background: 'rgba(127, 29, 29, 0.35)', borderColor: 'rgba(239, 68, 68, 0.45)' }
            : { background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }
        }
      >
        {isError ? (
          <AlertCircle size={18} className="text-red-400 shrink-0" />
        ) : isDone && activeCount === 0 ? (
          <CheckCircle size={18} className="shrink-0" style={{ color: 'var(--md-primary)' }} />
        ) : (
          <Download size={18} className="shrink-0 animate-bounce" style={{ color: 'var(--md-primary)' }} />
        )}

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-semibold truncate" style={{ color: isError ? '#fecaca' : 'var(--md-on-surface)' }}>
              {currentSong
                ? `Downloading: ${currentSong}`
                : isAuthError
                  ? 'YouTube Music login needed to sync your liked songs.'
                  : statusMessage || `${activeCount} download(s) active`}
            </p>
            {(isRunning || activeCount > 0) && (
              <span className="text-xs font-mono font-bold shrink-0 tabular-nums" style={{ color: 'var(--md-primary)' }}>
                {Math.round(percent)}%
              </span>
            )}
          </div>

          {(isRunning || activeCount > 0) && (
            <>
              <div className="w-full h-1.5 rounded-full overflow-hidden mt-2" style={{ background: 'var(--md-surface-container-highest)' }}>
                <div
                  className="h-full rounded-full transition-all duration-200"
                  style={{ width: `${percent}%`, background: 'var(--md-primary)' }}
                />
              </div>
              {(speed || activeCount > 0) && (
                <p className="text-[11px] mt-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {speed ? `${speed}${eta ? ` · ETA ${eta}` : ''}` : `${activeCount} track(s) in queue`}
                </p>
              )}
            </>
          )}

          {isAuthError && !isRunning && (
            <button
              type="button"
              onClick={handleRefreshLogin}
              disabled={isRefreshingAuth}
              className="mt-2 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-60"
              style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              {isRefreshingAuth ? 'Waiting for Login...' : 'Refresh Login Session'}
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {activeCount > 0 && onOpenDownloads && (
            <button
              type="button"
              onClick={onOpenDownloads}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer"
              style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
            >
              Queue ({activeCount}) <ArrowUpRight size={12} />
            </button>
          )}
          {activeCount > 0 && onPauseAll && (
            <button
              type="button"
              onClick={onPauseAll}
              title="Pause all"
              className="p-1.5 rounded-full cursor-pointer"
              style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
            >
              <Pause size={13} />
            </button>
          )}
          {!isRunning && activeCount === 0 && onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              aria-label="Dismiss status"
              className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
