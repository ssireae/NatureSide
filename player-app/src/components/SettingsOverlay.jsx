import { useState, useEffect, useCallback } from 'react';
import {
  X, Palette, SlidersHorizontal, Languages, Share2, HardDrive, Keyboard,
  Sun, Moon, Check, Volume2, RotateCcw, Trash2, Download, Upload,
  ExternalLink, RefreshCw, Eye, EyeOff, Cpu, MonitorDown, Loader2, Radio, ChevronDown, ChevronUp, LogIn, LogOut,
  FolderOpen, Folder, AlertTriangle,
} from 'lucide-react';
import { isElectron } from '../utils/platform';
import { COMMUNITY_CONFIG } from '../config/community';
import {
  EQ_FREQUENCIES,
  EQ_PRESETS,
  LOUDNESS_LEVELS,
  DEFAULT_PREFS,
} from '../utils/colorTheme';

const TABS = [
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'audio', label: 'Audio & EQ', icon: SlidersHorizontal },
  { id: 'lyrics', label: 'Lyrics', icon: Languages },
  { id: 'integrations', label: 'Integrations', icon: Share2 },
  { id: 'storage', label: 'Storage & Data', icon: HardDrive },
  { id: 'desktop', label: 'Desktop & Keys', icon: Keyboard },
  { id: 'legal', label: 'Terms & Legal', icon: AlertTriangle },
];

const TRANSLATE_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'hi', label: 'Hindi' },
  { code: 'es', label: 'Spanish' },
  { code: 'ja', label: 'Japanese' },
  { code: 'ko', label: 'Korean' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ar', label: 'Arabic' },
  { code: 'id', label: 'Indonesian' },
];

function formatBytes(bytes = 0) {
  const b = Number(bytes) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 * 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatFreq(hz) {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz % 1000 === 0 ? 0 : 1)}kHz` : `${hz}Hz`;
}

function ToggleRow({ title, description, checked, onChange, disabled = false }) {
  return (
    <div
      className="flex items-center justify-between gap-4 px-4 py-3 rounded-2xl"
      style={{ background: 'var(--md-surface-container)' }}
    >
      <div className="min-w-0">
        <p className="text-sm font-medium leading-snug" style={{ color: 'var(--md-on-surface)' }}>
          {title}
        </p>
        {description && (
          <p className="text-xs mt-0.5 leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
            {description}
          </p>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        aria-label={title}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="w-11 h-6 rounded-full p-0.5 transition-colors shrink-0 cursor-pointer disabled:opacity-50 relative"
        style={{
          background: checked ? 'var(--md-primary)' : 'var(--md-surface-container-highest)',
          border: checked ? 'none' : '1px solid var(--md-outline-variant)',
        }}
      >
        <span
          className="block w-5 h-5 rounded-full shadow transition-transform duration-200"
          style={{
            background: checked ? 'var(--md-on-primary)' : 'var(--md-on-surface-variant)',
            transform: checked ? 'translateX(20px)' : 'translateX(0px)',
          }}
        />
      </button>
    </div>
  );
}

function SectionHeading({ children }) {
  return (
    <h3
      className="text-[11px] font-bold uppercase tracking-[0.12em] px-1 pt-2 pb-1"
      style={{ color: 'var(--md-on-surface-variant)' }}
    >
      {children}
    </h3>
  );
}

export default function SettingsOverlay({
  open,
  onClose,
  initialTab = 'appearance',
  prefs,
  onUpdatePrefs,
  onResetPrefs,
  runtimeConfig,
  onSetGraphicsMode,
  hasAuth,
  onRefreshLogin,
  onLogoutYtm,
  onStartSync,
  isSyncing,
}) {
  const [activeTab, setActiveTab] = useState(() => initialTab || 'appearance');
  const [audioOutputs, setAudioOutputs] = useState([]);
  const [cacheStats, setCacheStats] = useState({ fileCount: 0, totalBytes: 0, loading: false });
  const [clearingCache, setClearingCache] = useState(false);
  const [downloadFolder, setDownloadFolder] = useState({
    currentDir: '',
    defaultDir: '',
    isCustom: false,
    busy: false,
    message: '',
  });

  // Integrations backend state
  const [integConfig, setIntegConfig] = useState({
    discordEnabled: true,
    discordClientId: '',
    discordToken: '',
    discordMode: 'auto',
    discordShowButtons: true,
    listenBrainzEnabled: false,
    listenBrainzToken: '',
  });
  const [defaultClientId, setDefaultClientId] = useState('1587869353624338566');
  const [redirectUri, setRedirectUri] = useState('http://127.0.0.1:42919/discord/callback');
  const [integStatus, setIntegStatus] = useState({ connected: false, transport: 'none', user: null, error: null });
  const [savingInteg, setSavingInteg] = useState(false);
  const [testingDiscord, setTestingDiscord] = useState(false);
  const [loggingInDiscord, setLoggingInDiscord] = useState(false);
  const [showAdvancedDiscord, setShowAdvancedDiscord] = useState(false);
  const [integMessage, setIntegMessage] = useState('');
  const [showDiscordToken, setShowDiscordToken] = useState(false);
  const [showLbToken, setShowLbToken] = useState(false);
  const [backupMessage, setBackupMessage] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);

  const refreshAudioOutputs = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setAudioOutputs(list.filter((d) => d.kind === 'audiooutput'));
    } catch {
      setAudioOutputs([]);
    }
  }, []);

  const refreshCacheStats = useCallback(async () => {
    if (!isElectron || !window.api?.cache?.getStats) return;
    setCacheStats((s) => ({ ...s, loading: true }));
    try {
      const res = await window.api.cache.getStats();
      setCacheStats({
        fileCount: Number(res?.fileCount) || 0,
        totalBytes: Number(res?.totalBytes) || 0,
        loading: false,
      });
    } catch {
      setCacheStats((s) => ({ ...s, loading: false }));
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    navigator.mediaDevices?.enumerateDevices?.()
      .then((list) => {
        if (!cancelled) setAudioOutputs(list.filter((d) => d.kind === 'audiooutput'));
      })
      .catch(() => {});

    if (isElectron) {
      window.api?.cache?.getStats?.()
        .then((res) => {
          if (!cancelled) {
            setCacheStats({
              fileCount: Number(res?.fileCount) || 0,
              totalBytes: Number(res?.totalBytes) || 0,
              loading: false,
            });
          }
        })
        .catch(() => {});
      window.api?.storage?.getDownloadFolder?.()
        .then((res) => {
          if (!cancelled && res?.currentDir) {
            setDownloadFolder((prev) => ({
              ...prev,
              currentDir: res.currentDir,
              defaultDir: res.defaultDir || '',
              isCustom: Boolean(res.isCustom),
              message: '',
            }));
          }
        })
        .catch(() => {});
      window.api?.integrations?.getState?.()
        .then((res) => {
          if (!cancelled && res) {
            if (res.config) setIntegConfig((prev) => ({ ...prev, ...res.config }));
            if (res.defaultClientId) setDefaultClientId(res.defaultClientId);
            if (res.redirectUri) setRedirectUri(res.redirectUri);
            if (res.status) setIntegStatus(res.status);
          }
        })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const isLight = prefs.themeMode === 'light';
  const eqBands = Array.isArray(prefs.eqBands) && prefs.eqBands.length === 5
    ? prefs.eqBands
    : (EQ_PRESETS[prefs.eqPreset]?.bands || [0, 0, 0, 0, 0]);
  const displayedBands = prefs.eqPreset === 'off'
    ? [0, 0, 0, 0, 0]
    : (prefs.eqPreset === 'custom' ? eqBands : (EQ_PRESETS[prefs.eqPreset]?.bands || eqBands));

  const handleSaveIntegrations = async () => {
    if (!isElectron || !window.api?.integrations?.saveConfig) return;
    setSavingInteg(true);
    setIntegMessage('');
    try {
      const res = await window.api.integrations.saveConfig(integConfig);
      if (res?.config) setIntegConfig((prev) => ({ ...prev, ...res.config }));
      if (res?.status) setIntegStatus(res.status);
      setIntegMessage(
        res?.config?.discordEnabled
          ? (res?.status?.connected
            ? `Saved & connected via ${res.status.transport.toUpperCase()}`
            : (res?.status?.error || 'Saved. Connect when Discord is ready.'))
          : 'Integration settings saved.'
      );
    } catch (err) {
      setIntegMessage(err?.message || 'Failed to save integration settings.');
    } finally {
      setSavingInteg(false);
    }
  };

  const handleTestDiscord = async () => {
    if (!isElectron || !window.api?.integrations?.testDiscord) return;
    setTestingDiscord(true);
    setIntegMessage('');
    try {
      await window.api.integrations.saveConfig(integConfig);
      const res = await window.api.integrations.testDiscord();
      if (res?.status) setIntegStatus(res.status);
      setIntegMessage(
        res?.status?.connected
          ? `Connected via ${res.status.transport.toUpperCase()}${res.status.user ? ` (${res.status.user})` : ''}`
          : (res?.status?.error || 'Could not reach Discord IPC or Gateway.')
      );
    } catch (err) {
      setIntegMessage(err?.message || 'Discord connection test failed.');
    } finally {
      setTestingDiscord(false);
    }
  };

  const handleLoginDiscord = async () => {
    if (!isElectron || !window.api?.integrations?.loginDiscord) return;
    setLoggingInDiscord(true);
    setIntegMessage('Opened Discord authorization in Chrome — click Authorize to connect...');
    try {
      const res = await window.api.integrations.loginDiscord();
      if (res?.state?.config) setIntegConfig((prev) => ({ ...prev, ...res.state.config }));
      if (res?.state?.status) setIntegStatus(res.state.status);
      if (res?.success) {
        setIntegMessage(`Connected in Chrome${res.user ? ` as @${res.user}` : ''}!`);
      } else if (res?.error) {
        setIntegMessage(res.error);
      } else if (!res?.canceled) {
        setIntegMessage('Discord sign-in did not complete.');
      } else {
        setIntegMessage('Discord sign-in canceled.');
      }
    } catch (err) {
      setIntegMessage(err?.message || 'Discord sign-in failed.');
    } finally {
      setLoggingInDiscord(false);
    }
  };

  const handleCancelLoginDiscord = async () => {
    if (isElectron) await window.api?.integrations?.cancelLoginDiscord?.().catch(() => {});
    setLoggingInDiscord(false);
    setIntegMessage('Discord sign-in canceled.');
  };

  const handleLogoutDiscord = async () => {
    if (!isElectron || !window.api?.integrations?.logoutDiscord) return;
    setLoggingInDiscord(true);
    setIntegMessage('');
    try {
      const res = await window.api.integrations.logoutDiscord();
      if (res?.state?.config) setIntegConfig((prev) => ({ ...prev, ...res.state.config }));
      if (res?.state?.status) setIntegStatus(res.state.status);
      setIntegMessage('Signed out of Discord Web session.');
    } catch {
      setIntegMessage('Could not clear Discord session.');
    } finally {
      setLoggingInDiscord(false);
    }
  };

  const handleClearCache = async () => {
    if (!isElectron || !window.api?.cache?.clear) return;
    setClearingCache(true);
    try {
      await window.api.cache.clear();
      await refreshCacheStats();
      setBackupMessage('Audio stream cache cleared.');
    } catch {
      setBackupMessage('Failed to clear cache.');
    } finally {
      setClearingCache(false);
    }
  };

  const handleExportBackup = () => {
    try {
      const payload = {
        app: 'NatureSide',
        version: 1,
        exportedAt: new Date().toISOString(),
        prefs,
        searchHistory: JSON.parse(localStorage.getItem('metrolist.search.history.v1') || '[]'),
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `natureside-settings-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setBackupMessage('Exported settings JSON backup.');
    } catch {
      setBackupMessage('Could not export settings.');
    }
  };

  const handleImportBackup = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const incoming = parsed?.prefs && typeof parsed.prefs === 'object' ? parsed.prefs : parsed;
      if (!incoming || typeof incoming !== 'object') {
        setBackupMessage('Invalid backup file.');
        return;
      }
      const allowedPatch = {};
      for (const k of Object.keys(DEFAULT_PREFS)) {
        if (k in incoming) allowedPatch[k] = incoming[k];
      }
      onUpdatePrefs?.(allowedPatch);
      if (isElectron && typeof allowedPatch.minimizeToTray === 'boolean') {
        window.api?.integrations?.setMinimizeToTray?.(allowedPatch.minimizeToTray).catch(() => {});
      }
      if (Array.isArray(parsed?.searchHistory)) {
        localStorage.setItem('metrolist.search.history.v1', JSON.stringify(parsed.searchHistory.slice(0, 40)));
      }
      setBackupMessage(`Imported ${Object.keys(allowedPatch).length} preferences cleanly.`);
    } catch {
      setBackupMessage('Could not parse JSON backup file.');
    }
  };

  const openExternal = (url) => {
    if (isElectron && window.api?.openExternalUrl) {
      window.api.openExternalUrl(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="NatureSide Settings"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
      style={{ background: 'var(--md-scrim)', backdropFilter: 'blur(8px)' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div
        className="w-full max-w-4xl h-[min(680px,88vh)] rounded-3xl border shadow-2xl flex flex-col sm:flex-row overflow-hidden"
        style={{
          background: 'var(--md-surface-container-low)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
      >
        {/* Left Navigation Rail */}
        <aside
          className="w-full sm:w-56 shrink-0 border-b sm:border-b-0 sm:border-r p-3 sm:p-4 flex flex-col justify-between gap-3"
          style={{
            background: 'var(--md-surface-container)',
            borderColor: 'var(--md-outline-variant)',
          }}
        >
          <div className="space-y-3">
            <div className="flex items-center justify-between px-2 pt-1">
              <div>
                <h2 className="text-base font-bold tracking-tight">Settings</h2>
                <p className="text-[11px]" style={{ color: 'var(--md-on-surface-variant)' }}>
                  NatureSide Desktop
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close settings"
                className="sm:hidden p-1.5 rounded-full hover:bg-white/10 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <nav aria-label="Settings sections" className="flex sm:flex-col gap-1 overflow-x-auto pb-1 sm:pb-0">
              {TABS.map(({ id, label, icon: Icon }) => {
                const active = activeTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    className="flex items-center gap-2.5 px-3 py-2.5 rounded-2xl text-xs font-semibold whitespace-nowrap cursor-pointer m3-transition text-left"
                    style={{
                      background: active ? 'var(--md-secondary-container)' : 'transparent',
                      color: active ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface-variant)',
                    }}
                  >
                    <Icon size={15} className="shrink-0" />
                    <span>{label}</span>
                    {id === 'integrations' && integStatus.connected && (
                      <span className="ml-auto w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
                    )}
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Account Summary Card */}
          <div
            className="hidden sm:flex flex-col gap-2 p-3 rounded-2xl border"
            style={{
              background: 'var(--md-surface-container-high)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold">YouTube Music</span>
              <span className={`w-2 h-2 rounded-full ${hasAuth ? 'bg-emerald-400' : 'bg-amber-400'}`} />
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={onRefreshLogin}
                className="flex-1 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer hover:brightness-110"
                style={{ background: 'var(--md-surface-container)' }}
              >
                {hasAuth ? 'Account' : 'Login'}
              </button>
              {hasAuth && onLogoutYtm && (
                <button
                  type="button"
                  title="Log out of YouTube Music"
                  aria-label="Log out YouTube Music"
                  onClick={onLogoutYtm}
                  className="px-2.5 py-1.5 rounded-xl text-[11px] font-semibold flex items-center gap-1 cursor-pointer hover:brightness-110"
                  style={{ background: 'rgba(239, 68, 68, 0.14)', color: '#fca5a5' }}
                >
                  <LogOut size={12} /> Log Out
                </button>
              )}
              <button
                type="button"
                onClick={onStartSync}
                disabled={isSyncing}
                className="flex-1 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                style={{
                  background: 'var(--md-primary)',
                  color: 'var(--md-on-primary)',
                }}
              >
                {isSyncing ? 'Syncing…' : 'Sync'}
              </button>
            </div>
          </div>
        </aside>

        {/* Right Detail Pane */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          <header
            className="h-14 px-6 border-b flex items-center justify-between shrink-0"
            style={{ borderColor: 'var(--md-outline-variant)' }}
          >
            <h3 className="text-sm font-bold tracking-tight">
              {TABS.find((t) => t.id === activeTab)?.label}
            </h3>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close settings"
              className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              <X size={16} />
            </button>
          </header>

          <div className="flex-1 overflow-y-auto px-6 py-5 space-y-3">
            {/* 1. APPEARANCE */}
            {activeTab === 'appearance' && (
              <>
                <SectionHeading>Theme & Palette</SectionHeading>
                <div
                  className="p-3.5 rounded-2xl grid grid-cols-2 gap-2"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  {[
                    { id: 'dark', label: 'Dark Mode', icon: Moon },
                    { id: 'light', label: 'Light Mode', icon: Sun },
                  ].map(({ id, label, icon: Icon }) => {
                    const active = (prefs.themeMode || 'dark') === id;
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onUpdatePrefs({ themeMode: id })}
                        className="flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-xs font-semibold cursor-pointer m3-transition"
                        style={{
                          background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                          color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                        }}
                      >
                        <Icon size={14} /> {label}
                      </button>
                    );
                  })}
                </div>

                {prefs.themeMode !== 'light' && (
                  <ToggleRow
                    title="Pure Black AMOLED"
                    description="Use true #000000 surfaces in dark mode"
                    checked={prefs.pureBlack}
                    onChange={(v) => onUpdatePrefs({ pureBlack: v })}
                  />
                )}

                <ToggleRow
                  title="Dynamic Artwork Colors"
                  description="Adapt Material 3 accents from the current track's album cover"
                  checked={prefs.dynamicColors}
                  onChange={(v) => onUpdatePrefs({ dynamicColors: v })}
                />

                <SectionHeading>Player & Home</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-2.5"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <p className="text-sm font-medium">Now Playing Background</p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      { id: 'gradient', label: 'Gradient' },
                      { id: 'animated_gradient', label: 'Motion' },
                      { id: 'blurred_artwork', label: 'Blur Art' },
                      { id: 'solid', label: 'Solid' },
                    ].map((st) => {
                      const active = prefs.playerBackgroundStyle === st.id;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => onUpdatePrefs({ playerBackgroundStyle: st.id })}
                          className="py-2 px-3 rounded-xl text-xs font-semibold cursor-pointer m3-transition"
                          style={{
                            background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                            color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                          }}
                        >
                          {st.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <ToggleRow
                  title="Rounded Play Button"
                  description="Use a rounded squircle play/pause button instead of a circle"
                  checked={prefs.roundedPlayButton}
                  onChange={(v) => onUpdatePrefs({ roundedPlayButton: v })}
                />
                <ToggleRow
                  title="Expanded Navigation Sidebar"
                  description="Show full text labels next to sidebar navigation icons"
                  checked={prefs.railExpanded}
                  onChange={(v) => onUpdatePrefs({ railExpanded: v })}
                />
                <ToggleRow
                  title="Surprise Me Card on Speed Dial"
                  description="Show a randomized shuffle tile at the start of Home Speed Dial"
                  checked={prefs.showSpeedDialSurprise}
                  onChange={(v) => onUpdatePrefs({ showSpeedDialSurprise: v })}
                />
              </>
            )}

            {/* 2. AUDIO & EQUALIZER */}
            {activeTab === 'audio' && (
              <>
                <SectionHeading>Output Device</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-2.5"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium flex items-center gap-2">
                      <Volume2 size={15} style={{ color: 'var(--md-primary)' }} />
                      Audio Output Device
                    </span>
                    <button
                      type="button"
                      onClick={refreshAudioOutputs}
                      className="text-[11px] font-semibold flex items-center gap-1 px-2.5 py-1 rounded-lg hover:bg-white/10 cursor-pointer"
                      style={{ color: 'var(--md-primary)' }}
                    >
                      <RefreshCw size={12} /> Refresh
                    </button>
                  </div>
                  <select
                    aria-label="Audio output device"
                    value={prefs.audioOutputDeviceId || ''}
                    onChange={(e) => onUpdatePrefs({ audioOutputDeviceId: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl text-xs border outline-none cursor-pointer"
                    style={{
                      background: 'var(--md-surface-container-high)',
                      borderColor: 'var(--md-outline-variant)',
                      color: 'var(--md-on-surface)',
                    }}
                  >
                    <option value="">System Default Output</option>
                    {audioOutputs
                      .filter((d) => d.deviceId && d.deviceId !== 'default')
                      .map((d, idx) => (
                        <option key={d.deviceId} value={d.deviceId}>
                          {d.label || `Audio Output ${idx + 1}`}
                        </option>
                      ))}
                  </select>
                </div>

                <SectionHeading>Loudness Normalization</SectionHeading>
                <ToggleRow
                  title="Normalize Volume Across Tracks"
                  description="Applies YouTube track loudnessDb metadata so quiet and loud songs match"
                  checked={prefs.audioNormalization !== false}
                  onChange={(v) => onUpdatePrefs({ audioNormalization: v })}
                />
                {prefs.audioNormalization !== false && (
                  <div
                    className="p-4 rounded-2xl space-y-2"
                    style={{ background: 'var(--md-surface-container)' }}
                  >
                    <p className="text-xs font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>
                      Target Loudness Level
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {Object.entries(LOUDNESS_LEVELS).map(([key, item]) => {
                        const active = (prefs.loudnessLevel || 'balanced') === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => onUpdatePrefs({ loudnessLevel: key })}
                            className="py-2 px-3 rounded-xl text-xs font-semibold text-left cursor-pointer m3-transition tabular-nums"
                            style={{
                              background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                              color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                            }}
                          >
                            {item.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <SectionHeading>5-Band Equalizer</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-4"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <div className="flex flex-wrap gap-1.5">
                    {Object.entries(EQ_PRESETS).map(([key, item]) => {
                      const active = (prefs.eqPreset || 'off') === key;
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => {
                            if (key === 'custom') {
                              onUpdatePrefs({ eqPreset: 'custom', eqBands: displayedBands });
                            } else {
                              onUpdatePrefs({ eqPreset: key, eqBands: item.bands });
                            }
                          }}
                          className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition"
                          style={{
                            background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                            color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                          }}
                        >
                          {item.label}
                        </button>
                      );
                    })}
                  </div>

                  <div className="grid grid-cols-5 gap-3 pt-1">
                    {EQ_FREQUENCIES.map((freq, idx) => {
                      const val = Number(displayedBands[idx]) || 0;
                      return (
                        <div key={freq} className="flex flex-col items-center gap-2">
                          <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--md-primary)' }}>
                            {val > 0 ? `+${val}` : val} dB
                          </span>
                          <input
                            type="range"
                            aria-label={`EQ band ${formatFreq(freq)}`}
                            min={-12}
                            max={12}
                            step={0.5}
                            value={val}
                            onChange={(e) => {
                              const nextBands = [...displayedBands];
                              nextBands[idx] = Number(e.target.value);
                              onUpdatePrefs({ eqPreset: 'custom', eqBands: nextBands });
                            }}
                            className="w-full accent-[var(--md-primary)] cursor-pointer"
                          />
                          <span className="text-[11px] font-medium tabular-nums" style={{ color: 'var(--md-on-surface-variant)' }}>
                            {formatFreq(freq)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <SectionHeading>Transitions & Seeking</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-4"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="font-medium">Track Fade-In Duration</span>
                      <span className="font-mono tabular-nums" style={{ color: 'var(--md-primary)' }}>
                        {Number(prefs.crossfadeSec) > 0 ? `${prefs.crossfadeSec}s` : 'Off'}
                      </span>
                    </div>
                    <input
                      type="range"
                      aria-label="Track fade-in duration"
                      min={0}
                      max={8}
                      step={0.5}
                      value={Number(prefs.crossfadeSec) || 0}
                      onChange={(e) => onUpdatePrefs({ crossfadeSec: Number(e.target.value) })}
                      className="w-full accent-[var(--md-primary)] cursor-pointer"
                    />
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
                    <span className="text-xs font-medium">Skip Forward / Backward Step</span>
                    <div className="flex gap-1.5">
                      {[5, 10, 15, 30].map((sec) => {
                        const active = (prefs.seekStepSec || 10) === sec;
                        return (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => onUpdatePrefs({ seekStepSec: sec })}
                            className="px-2.5 py-1 rounded-lg text-xs font-semibold tabular-nums cursor-pointer"
                            style={{
                              background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                              color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                            }}
                          >
                            {sec}s
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* 3. LYRICS */}
            {activeTab === 'lyrics' && (
              <>
                <SectionHeading>Display & Sync Style</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-3"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <div>
                    <p className="text-xs font-semibold mb-2" style={{ color: 'var(--md-on-surface-variant)' }}>
                      Word-Sync Animation
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      {['apple', 'glow', 'simple'].map((st) => {
                        const active = (prefs.lyricsAnimationStyle || 'apple') === st;
                        return (
                          <button
                            key={st}
                            type="button"
                            onClick={() => onUpdatePrefs({ lyricsAnimationStyle: st })}
                            className="py-2 rounded-xl text-xs font-semibold capitalize cursor-pointer"
                            style={{
                              background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                              color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                            }}
                          >
                            {st}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                    <span className="text-xs font-medium">Text Size</span>
                    <div className="flex gap-1.5">
                      {[
                        { id: 'sm', label: 'S' },
                        { id: 'md', label: 'M' },
                        { id: 'lg', label: 'L' },
                        { id: 'xl', label: 'XL' },
                      ].map((sz) => {
                        const active = (prefs.lyricsTextSize || 'md') === sz.id;
                        return (
                          <button
                            key={sz.id}
                            type="button"
                            onClick={() => onUpdatePrefs({ lyricsTextSize: sz.id })}
                            className="w-8 h-8 rounded-lg text-xs font-bold cursor-pointer"
                            style={{
                              background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                              color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                            }}
                          >
                            {sz.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-white/[0.06]">
                    <span className="text-xs font-medium">Text Alignment</span>
                    <div className="flex gap-1.5">
                      {['left', 'center'].map((al) => {
                        const active = (prefs.lyricsTextAlign || 'center') === al;
                        return (
                          <button
                            key={al}
                            type="button"
                            onClick={() => onUpdatePrefs({ lyricsTextAlign: al })}
                            className="px-3 py-1 rounded-lg text-xs font-semibold capitalize cursor-pointer"
                            style={{
                              background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                              color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                            }}
                          >
                            {al}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <ToggleRow
                  title="Duet Vocalist Alignment"
                  description="Align multi-singer verses left and right automatically"
                  checked={prefs.lyricsDuetAlign !== false}
                  onChange={(v) => onUpdatePrefs({ lyricsDuetAlign: v })}
                />
                <ToggleRow
                  title="Instrumental Gap Dots"
                  description="Show pulsing countdown dots during long instrumental breaks"
                  checked={prefs.lyricsShowGapDots !== false}
                  onChange={(v) => onUpdatePrefs({ lyricsShowGapDots: v })}
                />
                <ToggleRow
                  title="Depth Focus Blur"
                  description="Subtly blur distant inactive lyric lines"
                  checked={Boolean(prefs.lyricsBlurInactive)}
                  onChange={(v) => onUpdatePrefs({ lyricsBlurInactive: v })}
                />
                <ToggleRow
                  title="Floating Mini-Lyrics Caption"
                  description="Display a compact translucent pill above the player bar"
                  checked={prefs.lyricsShowMiniCaption !== false}
                  onChange={(v) => onUpdatePrefs({ lyricsShowMiniCaption: v })}
                />

                <SectionHeading>Translation</SectionHeading>
                <ToggleRow
                  title="Auto-Translate Lyrics"
                  description="Show translated subtitles below non-native lyrics lines"
                  checked={Boolean(prefs.lyricsAutoTranslate)}
                  onChange={(v) => onUpdatePrefs({ lyricsAutoTranslate: v })}
                />
                <div
                  className="p-4 rounded-2xl flex items-center justify-between gap-3"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <span className="text-xs font-medium">Target Translation Language</span>
                  <select
                    aria-label="Target translation language"
                    value={prefs.lyricsTranslateLang || 'en'}
                    onChange={(e) => onUpdatePrefs({ lyricsTranslateLang: e.target.value })}
                    className="px-3 py-1.5 rounded-xl text-xs border outline-none cursor-pointer"
                    style={{
                      background: 'var(--md-surface-container-high)',
                      borderColor: 'var(--md-outline-variant)',
                      color: 'var(--md-on-surface)',
                    }}
                  >
                    {TRANSLATE_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>{l.label}</option>
                    ))}
                  </select>
                </div>
              </>
            )}

            {/* 4. INTEGRATIONS (DISCORD & LISTENBRAINZ) */}
            {activeTab === 'integrations' && (
              <>
                <SectionHeading>Discord Rich Presence</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-3 border"
                  style={{
                    background: 'var(--md-surface-container)',
                    borderColor: integStatus.connected ? 'rgba(52,211,153,0.4)' : 'var(--md-outline-variant)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`w-2.5 h-2.5 rounded-full ${integStatus.connected ? 'bg-emerald-400' : 'bg-zinc-500'}`} />
                      <span className="text-xs font-bold">
                        {integStatus.connected
                          ? `Connected via ${integStatus.transport === 'ipc' ? 'Local Discord IPC' : 'Discord Gateway'}`
                          : (integConfig.discordEnabled ? 'Ready to Connect' : 'Disabled')}
                      </span>
                      {integStatus.user && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: 'var(--md-surface-container-high)' }}>
                          @{integStatus.user}
                        </span>
                      )}
                    </div>
                  </div>

                  {integStatus.error && integConfig.discordEnabled && !integStatus.connected && (
                    <p className="text-[11px] text-amber-300 leading-snug">
                      {integStatus.error}
                    </p>
                  )}

                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                    Connects automatically with zero setup whenever Discord Desktop is open on your PC. Or click <strong>Sign in with Discord (Browser)</strong> to authorize safely in Chrome without typing any password inside the app.
                  </p>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {!integConfig.discordToken ? (
                      <>
                        <button
                          type="button"
                          disabled={loggingInDiscord}
                          onClick={handleLoginDiscord}
                          className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          style={{ background: '#5865F2', color: '#ffffff' }}
                        >
                          {loggingInDiscord ? <Loader2 size={13} className="animate-spin" /> : <LogIn size={13} />}
                          {loggingInDiscord ? 'Waiting for Chrome...' : 'Sign in with Discord (Browser)'}
                        </button>
                        {loggingInDiscord && (
                          <button
                            type="button"
                            onClick={handleCancelLoginDiscord}
                            className="px-3 py-2 rounded-full text-xs font-semibold cursor-pointer"
                            style={{ background: 'var(--md-surface-container-highest)' }}
                          >
                            Cancel
                          </button>
                        )}
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={loggingInDiscord}
                        onClick={handleLogoutDiscord}
                        className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                        style={{ background: 'var(--md-surface-container-highest)' }}
                      >
                        {loggingInDiscord ? <Loader2 size={13} className="animate-spin" /> : <LogOut size={13} />}
                        Sign Out Discord
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={testingDiscord}
                      onClick={handleTestDiscord}
                      className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      style={{ background: 'var(--md-surface-container-highest)' }}
                    >
                      {testingDiscord ? <Loader2 size={13} className="animate-spin" /> : <Radio size={13} />}
                      Reconnect
                    </button>
                  </div>
                </div>

                <ToggleRow
                  title="Enable Discord Rich Presence"
                  description="Broadcast the active track, artist, album cover, and live progress bar"
                  checked={integConfig.discordEnabled}
                  onChange={(v) => setIntegConfig((prev) => ({ ...prev, discordEnabled: v }))}
                />

                <div
                  className="p-4 rounded-2xl space-y-2.5"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <label className="flex items-center justify-between cursor-pointer text-xs">
                    <span>Show &ldquo;Listen on YouTube Music&rdquo; button</span>
                    <input
                      type="checkbox"
                      checked={integConfig.discordShowButtons !== false}
                      onChange={(e) => setIntegConfig((prev) => ({ ...prev, discordShowButtons: e.target.checked }))}
                      className="accent-[var(--md-primary)]"
                    />
                  </label>

                  <div className="pt-2 border-t border-white/[0.06]">
                    <button
                      type="button"
                      onClick={() => setShowAdvancedDiscord((v) => !v)}
                      className="w-full flex items-center justify-between text-xs font-semibold cursor-pointer py-1"
                      style={{ color: 'var(--md-on-surface-variant)' }}
                    >
                      <span>Advanced Developer Override (Optional)</span>
                      {showAdvancedDiscord ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                    </button>

                    {showAdvancedDiscord && (
                      <div className="pt-3 space-y-3">
                        <div className="text-[11px] leading-relaxed px-2.5 py-2 rounded-xl" style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}>
                          External browser OAuth redirect URI: <code className="select-all font-mono" style={{ color: 'var(--md-primary)' }}>{redirectUri}</code>
                        </div>
                        <div>
                          <div className="flex items-center justify-between mb-1.5">
                            <label htmlFor="ns-discord-client-id" className="text-xs font-semibold">
                              Custom Application Client ID
                            </label>
                            <button
                              type="button"
                              onClick={() => openExternal('https://discord.com/developers/applications')}
                              className="text-[11px] font-semibold flex items-center gap-1 cursor-pointer hover:underline"
                              style={{ color: 'var(--md-primary)' }}
                            >
                              Developer Portal <ExternalLink size={11} />
                            </button>
                          </div>
                          <input
                            id="ns-discord-client-id"
                            type="text"
                            placeholder={`Leave blank to use NatureSide ID (${defaultClientId})`}
                            value={integConfig.discordClientId || ''}
                            onChange={(e) => setIntegConfig((prev) => ({ ...prev, discordClientId: e.target.value.trim() }))}
                            className="w-full px-3 py-2 rounded-xl text-xs font-mono border outline-none"
                            style={{
                              background: 'var(--md-surface-container-high)',
                              borderColor: 'var(--md-outline-variant)',
                              color: 'var(--md-on-surface)',
                            }}
                          />
                        </div>

                        <div>
                          <p className="text-xs font-semibold mb-1.5">Connection Transport</p>
                          <div className="grid grid-cols-3 gap-1.5">
                            {[
                              { id: 'auto', label: 'Auto (IPC -> GW)' },
                              { id: 'ipc', label: 'Local Discord IPC' },
                              { id: 'gateway', label: 'Gateway WS' },
                            ].map((m) => {
                              const active = (integConfig.discordMode || 'auto') === m.id;
                              return (
                                <button
                                  key={m.id}
                                  type="button"
                                  onClick={() => setIntegConfig((prev) => ({ ...prev, discordMode: m.id }))}
                                  className="py-1.5 px-2 rounded-xl text-[11px] font-semibold cursor-pointer"
                                  style={{
                                    background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                                    color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                                  }}
                                >
                                  {m.label}
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {integConfig.discordMode !== 'ipc' && (
                          <div>
                            <div className="flex items-center justify-between mb-1.5">
                              <label htmlFor="ns-discord-token" className="text-xs font-semibold">
                                Manual Gateway Token
                              </label>
                              <button
                                type="button"
                                onClick={() => setShowDiscordToken((v) => !v)}
                                className="text-[11px] opacity-75 hover:opacity-100 flex items-center gap-1 cursor-pointer"
                              >
                                {showDiscordToken ? <EyeOff size={12} /> : <Eye size={12} />}
                                {showDiscordToken ? 'Hide' : 'Show'}
                              </button>
                            </div>
                            <input
                              id="ns-discord-token"
                              type={showDiscordToken ? 'text' : 'password'}
                              placeholder="Filled automatically by Sign in with Discord"
                              value={integConfig.discordToken || ''}
                              onChange={(e) => setIntegConfig((prev) => ({ ...prev, discordToken: e.target.value.trim() }))}
                              className="w-full px-3 py-2 rounded-xl text-xs font-mono border outline-none"
                              style={{
                                background: 'var(--md-surface-container-high)',
                                borderColor: 'var(--md-outline-variant)',
                                color: 'var(--md-on-surface)',
                              }}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <SectionHeading>ListenBrainz Scrobbling</SectionHeading>
                <ToggleRow
                  title="Enable ListenBrainz Scrobbler"
                  description="Send Now Playing and scrobble tracks after 50% or 4 minutes"
                  checked={integConfig.listenBrainzEnabled}
                  onChange={(v) => setIntegConfig((prev) => ({ ...prev, listenBrainzEnabled: v }))}
                />

                <div
                  className="p-4 rounded-2xl space-y-2.5"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <div className="flex items-center justify-between">
                    <label htmlFor="ns-lb-token" className="text-xs font-semibold">
                      ListenBrainz User Token
                    </label>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setShowLbToken((v) => !v)}
                        className="text-[11px] opacity-75 hover:opacity-100 flex items-center gap-1 cursor-pointer"
                      >
                        {showLbToken ? <EyeOff size={12} /> : <Eye size={12} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => openExternal('https://listenbrainz.org/settings/')}
                        className="text-[11px] font-semibold flex items-center gap-1 cursor-pointer hover:underline"
                        style={{ color: 'var(--md-primary)' }}
                      >
                        Get Token <ExternalLink size={11} />
                      </button>
                    </div>
                  </div>
                  <input
                    id="ns-lb-token"
                    type={showLbToken ? 'text' : 'password'}
                    placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                    value={integConfig.listenBrainzToken || ''}
                    onChange={(e) => setIntegConfig((prev) => ({ ...prev, listenBrainzToken: e.target.value.trim() }))}
                    className="w-full px-3 py-2 rounded-xl text-xs font-mono border outline-none"
                    style={{
                      background: 'var(--md-surface-container-high)',
                      borderColor: 'var(--md-outline-variant)',
                      color: 'var(--md-on-surface)',
                    }}
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={savingInteg}
                    onClick={handleSaveIntegrations}
                    className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                  >
                    {savingInteg ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                    Save & Connect
                  </button>
                  <button
                    type="button"
                    disabled={testingDiscord}
                    onClick={handleTestDiscord}
                    className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    style={{ background: 'var(--md-surface-container-highest)' }}
                  >
                    {testingDiscord ? <Loader2 size={13} className="animate-spin" /> : <Radio size={13} />}
                    Test Discord
                  </button>
                  {integMessage && (
                    <span className="text-xs ml-1" style={{ color: 'var(--md-primary)' }}>
                      {integMessage}
                    </span>
                  )}
                </div>
              </>
            )}

            {/* 5. STORAGE & BACKUP */}
            {activeTab === 'storage' && (
              <>
                {isElectron && (
                  <>
                    <SectionHeading>Downloads Location</SectionHeading>
                    <div
                      className="p-4 rounded-2xl space-y-3"
                      style={{ background: 'var(--md-surface-container)' }}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <p className="text-sm font-semibold">Saved Music Folder</p>
                            <span
                              className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full"
                              style={{
                                background: downloadFolder.isCustom ? 'var(--md-primary-container)' : 'var(--md-surface-container-highest)',
                                color: downloadFolder.isCustom ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
                              }}
                            >
                              {downloadFolder.isCustom ? 'Custom' : 'Default'}
                            </span>
                          </div>
                          <p
                            className="text-xs font-mono break-all mt-1.5 px-2.5 py-1.5 rounded-xl"
                            style={{
                              background: 'var(--md-surface-container-low)',
                              color: 'var(--md-on-surface-variant)',
                            }}
                          >
                            {downloadFolder.currentDir || 'Default MyMusic folder'}
                          </p>
                          <p className="text-[11px] mt-1.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                            All downloaded songs &amp; library scans use this folder immediately.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={downloadFolder.busy}
                          onClick={async () => {
                            if (!window.api?.storage?.chooseDownloadFolder) return;
                            setDownloadFolder((s) => ({ ...s, busy: true, message: '' }));
                            try {
                              const res = await window.api.storage.chooseDownloadFolder();
                              if (res && !res.canceled && !res.error) {
                                setDownloadFolder({
                                  currentDir: res.currentDir,
                                  defaultDir: res.defaultDir || '',
                                  isCustom: Boolean(res.isCustom),
                                  busy: false,
                                  message: 'Download folder updated.',
                                });
                              } else {
                                setDownloadFolder((s) => ({
                                  ...s,
                                  busy: false,
                                  message: res?.error || '',
                                }));
                              }
                            } catch {
                              setDownloadFolder((s) => ({ ...s, busy: false, message: 'Could not update folder.' }));
                            }
                          }}
                          className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                        >
                          <FolderOpen size={13} /> Choose Folder
                        </button>
                        <button
                          type="button"
                          onClick={() => window.api?.storage?.openDownloadFolder?.()}
                          className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          style={{ background: 'var(--md-surface-container-highest)' }}
                        >
                          <Folder size={13} /> Open Folder
                        </button>
                        {downloadFolder.isCustom && (
                          <button
                            type="button"
                            disabled={downloadFolder.busy}
                            onClick={async () => {
                              if (!window.api?.storage?.resetDownloadFolder) return;
                              setDownloadFolder((s) => ({ ...s, busy: true, message: '' }));
                              try {
                                const res = await window.api.storage.resetDownloadFolder();
                                setDownloadFolder({
                                  currentDir: res?.currentDir || '',
                                  defaultDir: res?.defaultDir || '',
                                  isCustom: Boolean(res?.isCustom),
                                  busy: false,
                                  message: 'Restored default MyMusic folder.',
                                });
                              } catch {
                                setDownloadFolder((s) => ({ ...s, busy: false }));
                              }
                            }}
                            className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer ml-auto"
                            style={{ background: 'var(--md-surface-container-highest)' }}
                          >
                            <RotateCcw size={12} /> Reset Default
                          </button>
                        )}
                      </div>
                      {downloadFolder.message && (
                        <p className="text-xs font-medium" style={{ color: 'var(--md-primary)' }}>
                          {downloadFolder.message}
                        </p>
                      )}
                    </div>
                  </>
                )}

                <SectionHeading>Audio Stream Cache</SectionHeading>
                <div
                  className="p-4 rounded-2xl flex flex-wrap items-center justify-between gap-4"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <div>
                    <p className="text-sm font-semibold tabular-nums">
                      {cacheStats.loading ? 'Scanning…' : `${cacheStats.fileCount} cached tracks · ${formatBytes(cacheStats.totalBytes)}`}
                    </p>
                    <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
                      Capped automatically to keep disk footprint lean
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={refreshCacheStats}
                      className="px-3 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--md-surface-container-highest)' }}
                    >
                      <RefreshCw size={12} /> Refresh
                    </button>
                    <button
                      type="button"
                      disabled={clearingCache || cacheStats.fileCount === 0}
                      onClick={handleClearCache}
                      className="px-3.5 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                      style={{
                        background: isLight ? 'rgba(220,38,38,0.12)' : 'rgba(248,113,113,0.16)',
                        color: isLight ? '#dc2626' : '#f87171',
                      }}
                    >
                      <Trash2 size={12} /> {clearingCache ? 'Clearing…' : 'Clear Cache'}
                    </button>
                  </div>
                </div>

                <SectionHeading>Backup & Reset</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-3"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                    Export your theme, EQ, lyrics, and shortcut settings as a portable JSON file (tokens are excluded for safety).
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleExportBackup}
                      className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                    >
                      <Download size={13} /> Export JSON
                    </button>
                    <label
                      className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--md-surface-container-highest)' }}
                    >
                      <Upload size={13} /> Import JSON
                      <input type="file" accept=".json,application/json" onChange={handleImportBackup} className="hidden" />
                    </label>
                    {!confirmReset ? (
                      <button
                        type="button"
                        onClick={() => setConfirmReset(true)}
                        className="px-4 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer ml-auto"
                        style={{ background: 'var(--md-surface-container-highest)' }}
                      >
                        <RotateCcw size={13} /> Reset Defaults
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          onResetPrefs?.();
                          setConfirmReset(false);
                          setBackupMessage('Preferences restored to defaults.');
                        }}
                        className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer ml-auto"
                        style={{
                          background: isLight ? '#dc2626' : '#ef4444',
                          color: '#ffffff',
                        }}
                      >
                        Confirm Reset
                      </button>
                    )}
                  </div>
                  {backupMessage && (
                    <p className="text-xs font-medium" style={{ color: 'var(--md-primary)' }}>
                      {backupMessage}
                    </p>
                  )}
                </div>
              </>
            )}

            {/* 6. DESKTOP & SHORTCUTS */}
            {activeTab === 'desktop' && (
              <>
                <SectionHeading>Window & Tray Behavior</SectionHeading>
                <ToggleRow
                  title="Minimize to System Tray on Close"
                  description="Keep music playing in the background tray when closing the window (Quit via tray menu)"
                  checked={Boolean(prefs.minimizeToTray)}
                  onChange={(v) => {
                    onUpdatePrefs({ minimizeToTray: v });
                    if (isElectron) window.api?.integrations?.setMinimizeToTray?.(v).catch(() => {});
                  }}
                />

                {runtimeConfig && (
                  <div
                    className="p-4 rounded-2xl space-y-2.5"
                    style={{ background: 'var(--md-surface-container)' }}
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold flex items-center gap-2">
                        <Cpu size={14} style={{ color: 'var(--md-primary)' }} /> Graphics Acceleration Mode
                      </span>
                      <span className="text-[11px]" style={{ color: 'var(--md-on-surface-variant)' }}>
                        Restart required on change
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        { id: 'software', label: 'Universal Low-RAM' },
                        { id: 'gpu', label: 'Hardware GPU' },
                      ].map((opt) => {
                        const active = (runtimeConfig.effectiveMode || 'software') === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => {
                              if (active && !runtimeConfig.envOverride) return;
                              onSetGraphicsMode?.(opt.id);
                            }}
                            className="py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                            style={{
                              background: active ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                              color: active ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                            }}
                          >
                            <MonitorDown size={13} /> {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                <SectionHeading>Keyboard Shortcuts</SectionHeading>
                <div
                  className="rounded-2xl divide-y overflow-hidden"
                  style={{
                    background: 'var(--md-surface-container)',
                    borderColor: 'var(--md-outline-variant)',
                  }}
                >
                  {[
                    ['Space', 'Play / Pause'],
                    ['Left / Right', `Seek - / + ${prefs.seekStepSec || 10}s`],
                    ['Shift + Left / Right or P / N', 'Previous / Next Track'],
                    ['Up / Down', 'Volume + / - 5%'],
                    ['M', 'Mute / Unmute'],
                    ['L', 'Toggle Lyrics Drawer'],
                    ['Q', 'Toggle Queue Drawer'],
                    ['F', 'Toggle Fullscreen Now Playing'],
                    ['Ctrl + ,', 'Open Settings'],
                    ['Escape', 'Close Drawer / Fullscreen / Modal'],
                  ].map(([keys, desc]) => (
                    <div
                      key={keys}
                      className="flex items-center justify-between px-4 py-2.5 text-xs"
                      style={{ borderColor: 'var(--md-outline-variant)' }}
                    >
                      <span style={{ color: 'var(--md-on-surface-variant)' }}>{desc}</span>
                      <kbd
                        className="px-2 py-0.5 rounded-md font-mono text-[11px] font-semibold border"
                        style={{
                          background: 'var(--md-surface-container-high)',
                          borderColor: 'var(--md-outline-variant)',
                        }}
                      >
                        {keys}
                      </kbd>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* 7. TERMS & LEGAL */}
            {activeTab === 'legal' && (
              <>
                <SectionHeading>YouTube Terms of Service &amp; Risk Notice</SectionHeading>
                <div
                  className="p-4 rounded-2xl border space-y-2.5"
                  style={{
                    background: isLight ? 'rgba(217, 119, 6, 0.08)' : 'rgba(251, 191, 36, 0.08)',
                    borderColor: isLight ? 'rgba(217, 119, 6, 0.28)' : 'rgba(251, 191, 36, 0.25)',
                  }}
                >
                  <p className="text-sm font-semibold flex items-center gap-2" style={{ color: isLight ? '#b45309' : '#fbbf24' }}>
                    <AlertTriangle size={15} /> Third-Party Client Notice
                  </p>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface)' }}>
                    Using NatureSide to access YouTube Music may violate YouTube&apos;s Terms of Service. You use NatureSide strictly at your own risk and are solely responsible for any consequences, account actions, regional limits, and local copyright compliance.
                  </p>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                    Offline caching and save actions are intended solely for lawful, personal, non-commercial use — never for piracy or redistribution. Contributors accept zero liability for damages, claims, or account restrictions.
                  </p>
                </div>

                <SectionHeading>Non-Affiliation &amp; Trademarks</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-2"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface)' }}>
                    NatureSide is an independent, unofficial open-source project and is <strong>not</strong> affiliated with, funded, authorized, or endorsed by YouTube, Google LLC, Apple Inc., Discord Inc., ListenBrainz, or MetrolistGroup.
                  </p>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                    All trademarks, service marks, album artwork, lyrics, and copyrights belong strictly to their respective owners.
                  </p>
                </div>

                <SectionHeading>Zero-Server Privacy &amp; DMCA Contact</SectionHeading>
                <div
                  className="p-4 rounded-2xl space-y-3"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                    NatureSide hosts no music files, runs no ads or tracking, and stores cookies, tokens, history, and downloaded tracks strictly locally on your computer. Listen Together shares playback metadata only while each app streams independently.
                  </p>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => openExternal(`${COMMUNITY_CONFIG.githubRepoUrl}/blob/main/TERMS.md`)}
                      className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                    >
                      <ExternalLink size={12} /> Full Terms (TERMS.md)
                    </button>
                    <button
                      type="button"
                      onClick={() => openExternal(`${COMMUNITY_CONFIG.githubRepoUrl}/blob/main/LICENSE`)}
                      className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--md-surface-container-highest)' }}
                    >
                      <ExternalLink size={12} /> ISC License
                    </button>
                    <button
                      type="button"
                      onClick={() => openExternal(`${COMMUNITY_CONFIG.githubRepoUrl}/issues/new?title=${encodeURIComponent('[Legal / DMCA] ')}`)}
                      className="px-3.5 py-2 rounded-full text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      style={{ background: 'var(--md-surface-container-highest)' }}
                    >
                      <ExternalLink size={12} /> DMCA / Legal Issue
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
