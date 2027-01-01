import { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Users, Radio, Search, Plus, Play, Trash2, Copy, Check, Link as LinkIcon,
  Globe, Loader2, Maximize2, ListMusic, Activity, Share2, Wifi, BookOpen,
  Power, Crown, UserPlus, UserX, ArrowRightLeft, ShieldAlert,
  Sparkles, Volume2, Server, LogOut, FolderPlus,
} from 'lucide-react';
import { validateRelayServerUrl, parseInviteLink, normalizeRoomCode } from '../lt/serverUrlPolicy';

const QUICK_MOODS = [
  'Arijit Singh Hits',
  'Lo-fi Chill Beats',
  'Late Night Drive',
  'Bollywood Acoustic',
  'English Pop Hits',
];

const GUIDE_SEEN_KEY = 'natureside_lt_guide_seen';

function fmtDur(s) {
  if (!s || isNaN(s)) return '';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, '0')}`;
}

export default function TogetherView({
  jamHost,
  currentSong,
  isPlaying,
  queue = [],
  currentIndex = -1,
  playlists = [],
  onPlayPlaylist,
  onCreatePlaylist,
  onDeletePlaylist,
  onSharePlaylist,
  onExpandPlayer,
  onOpenBrowse,
}) {
  const { ltConfig, ltState, barrierStatus, canControlRoom = true, roomPlaylists = [] } = jamHost;

  const [serverStatus, setServerStatus] = useState({
    isRunning: false,
    url: null,
    lanUrl: null,
    relayWsUrl: null,
    localRelayWsUrl: 'ws://127.0.0.1:3000/ws',
  });
  const [copiedKey, setCopiedKey] = useState('');
  const [activeTab, setActiveTab] = useState('queue'); // 'queue' | 'playlists' | 'search' | 'logs'
  const [searchQuery, setSearchQuery] = useState('');
  const [newRoomPlName, setNewRoomPlName] = useState('');
  const [creatingRoomPl, setCreatingRoomPl] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [addedIds, setAddedIds] = useState({});

  const [usernameDraft, setUsernameDraft] = useState(null);
  const [selectedServerDraft, setSelectedServerDraft] = useState(null);
  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [lanPinDraft, setLanPinDraft] = useState(null);
  const usernameInput = usernameDraft ?? ltConfig.username ?? 'Listener';
  const selectedServerUrl = selectedServerDraft ?? ltConfig.activeServerUrl ?? '';
  const lanPinInput = lanPinDraft ?? ltConfig.accessCode ?? '';

  // Add Custom Server panel
  const [showAddServer, setShowAddServer] = useState(false);
  const [newServerName, setNewServerName] = useState('');
  const [newServerUrl, setNewServerUrl] = useState('');
  const [newServerMaintainer, setNewServerMaintainer] = useState('');
  const [wsLanConfirmed, setWsLanConfirmed] = useState(false);
  const [serverFormError, setServerFormError] = useState('');

  // Guides & LAN Companion Browser drawer
  const [showGuide, setShowGuide] = useState(() => {
    try { return localStorage.getItem(GUIDE_SEEN_KEY) !== '1'; } catch { return true; }
  });
  const [showLanBrowser, setShowLanBrowser] = useState(false);

  const refreshServerInfo = useCallback(async () => {
    try {
      const status = await window.api?.getServerStatus?.();
      if (status) setServerStatus(status);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    let active = true;
    window.api?.getServerStatus?.().then((s) => {
      if (active && s) setServerStatus(s);
    }).catch(() => {});
    const off = window.api?.onPublicUrlUpdated?.(() => refreshServerInfo());
    return () => {
      active = false;
      off?.();
    };
  }, [refreshServerInfo]);

  const builtInLanRelay = useMemo(() => ({
    url: serverStatus.relayWsUrl || serverStatus.localRelayWsUrl || 'ws://127.0.0.1:3000/ws',
    name: 'Built-in Same Wi-Fi Relay',
    maintainer: 'Local PC',
    isBuiltIn: true,
  }), [serverStatus.relayWsUrl, serverStatus.localRelayWsUrl]);

  const allServers = useMemo(() => {
    const customs = Array.isArray(ltConfig.customServers) ? ltConfig.customServers : [];
    return [...customs, builtInLanRelay];
  }, [ltConfig.customServers, builtInLanRelay]);

  const effectiveServerUrl = useMemo(() => {
    if (selectedServerUrl && allServers.some((s) => s.url === selectedServerUrl)) {
      return selectedServerUrl;
    }
    return allServers[0]?.url || builtInLanRelay.url;
  }, [selectedServerUrl, allServers, builtInLanRelay.url]);

  const activeRoom = ltState.roomState;
  const isHost = Boolean(activeRoom && ltState.isHost);
  const isGuest = Boolean(activeRoom && !ltState.isHost);

  const flashCopied = (key, value) => {
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1800);
  };

  const dismissGuide = () => {
    try { localStorage.setItem(GUIDE_SEEN_KEY, '1'); } catch { /* ignore */ }
    setShowGuide(false);
  };

  const handleToggleMaster = async () => {
    const nextEnabled = ltConfig.enabled === false;
    if (!nextEnabled && activeRoom) {
      jamHost.ltLeaveRoom();
    }
    await jamHost.saveTogetherConfig({ enabled: nextEnabled });
  };

  const handleAddCustomServer = async (e) => {
    e.preventDefault();
    setServerFormError('');
    const check = validateRelayServerUrl(newServerUrl);
    if (!check.valid) {
      setServerFormError(check.reason);
      return;
    }
    if (check.requiresUnencryptedWarning && !wsLanConfirmed) {
      setServerFormError('Plain ws:// exposes room traffic on this network. Tick the confirmation box below to allow LAN ws://.');
      return;
    }
    const existing = Array.isArray(ltConfig.customServers) ? ltConfig.customServers : [];
    const nextEntry = {
      url: check.url,
      name: newServerName.trim() || check.host,
      maintainer: newServerMaintainer.trim() || 'Self-hosted',
    };
    const nextList = [nextEntry, ...existing.filter((s) => s.url !== check.url)];
    await jamHost.saveTogetherConfig({ customServers: nextList, activeServerUrl: check.url });
    setSelectedServerDraft(check.url);
    setNewServerName('');
    setNewServerUrl('');
    setNewServerMaintainer('');
    setWsLanConfirmed(false);
    setShowAddServer(false);
  };

  const handleRemoveCustomServer = async (urlToRemove) => {
    const nextList = (ltConfig.customServers || []).filter((s) => s.url !== urlToRemove);
    const nextActive = effectiveServerUrl === urlToRemove ? (nextList[0]?.url || builtInLanRelay.url) : effectiveServerUrl;
    await jamHost.saveTogetherConfig({ customServers: nextList, activeServerUrl: nextActive });
    setSelectedServerDraft(nextActive);
  };

  const handleCreateRoom = async () => {
    const cleanName = usernameInput.trim();
    if (!cleanName) return;
    await jamHost.ltCreateRoom({
      serverUrl: effectiveServerUrl,
      username: cleanName,
      autoApprove: Boolean(ltConfig.autoApprove),
      allowGuestControls: ltConfig.allowGuestControls !== false,
    });
  };

  const handleJoinRoom = async (e) => {
    e?.preventDefault();
    const cleanName = usernameInput.trim();
    if (!cleanName || !joinCodeInput.trim()) return;
    const parsed = parseInviteLink(joinCodeInput);
    const code = parsed?.roomCode || normalizeRoomCode(joinCodeInput);
    const srv = parsed?.serverUrl || effectiveServerUrl;
    if (parsed?.serverUrl) setSelectedServerDraft(parsed.serverUrl);
    await jamHost.ltJoinRoom({
      serverUrl: srv,
      roomCode: code,
      username: cleanName,
    });
  };

  const handleSaveLanPin = async () => {
    await jamHost.saveTogetherConfig({ accessCode: lanPinInput.trim() });
  };

  const toggleLocalRoomServer = async () => {
    if (!window.api?.toggleServer) return;
    await window.api.toggleServer();
    await refreshServerInfo();
  };

  const lanShareUrl = serverStatus.lanUrl
    ? (ltConfig.accessCode ? `${serverStatus.lanUrl}/?code=${encodeURIComponent(ltConfig.accessCode)}` : `${serverStatus.lanUrl}/`)
    : '';

  const roomInviteUrl = activeRoom
    ? `natureside://listen-together/${activeRoom.roomCode}?lt_server=${encodeURIComponent(ltState.serverUrl || effectiveServerUrl)}`
    : '';

  const runRoomSearch = async (qOverride) => {
    const q = (qOverride ?? searchQuery).trim();
    if (!q) return;
    setSearchQuery(q);
    setSearching(true);
    setSearchError('');
    try {
      const res = await jamHost.emitSearch(q);
      setSearchResults(res.items || []);
      if (res.error) setSearchError(res.error);
    } finally {
      setSearching(false);
    }
  };

  const handleQueueOrSuggest = (item) => {
    jamHost.addToTogetherQueue(item);
    setAddedIds((prev) => ({ ...prev, [item.videoId]: true }));
    setTimeout(() => {
      setAddedIds((prev) => {
        const next = { ...prev };
        delete next[item.videoId];
        return next;
      });
    }, 1400);
  };

  const handleSyncDesktopQueue = () => {
    if (!currentSong) return;
    const upcoming = currentIndex >= 0 ? queue.slice(currentIndex + 1) : queue.slice(1);
    jamHost.setTogetherLive(true);
    jamHost.syncHostTrack(currentSong, upcoming);
  };

  const art = currentSong?.albumArtLarge || currentSong?.thumbnailLarge || currentSong?.albumArt || currentSong?.thumbnail;
  const masterEnabled = ltConfig.enabled !== false;

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0"
            style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
          >
            <Users size={21} />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight" style={{ color: 'var(--md-on-surface)' }}>
                Listen Together
              </h1>
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold"
                style={{
                  background: activeRoom ? 'var(--md-primary-container)' : 'var(--md-surface-container-highest)',
                  color: activeRoom ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
                }}
              >
                <span className={`w-1.5 h-1.5 rounded-full ${activeRoom ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'}`} />
                {activeRoom
                  ? `${isHost ? 'Host' : 'Guest'} · Room ${activeRoom.roomCode}`
                  : jamHost.lanGuests > 0
                    ? `${jamHost.lanGuests} LAN browser${jamHost.lanGuests > 1 ? 's' : ''}`
                    : 'Idle · Zero background load'}
              </span>
              {activeRoom && ltState.rttMs > 0 && (
                <span
                  className="text-[11px] font-mono px-2 py-0.5 rounded-full"
                  style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
                >
                  {ltState.rttMs} ms
                </span>
              )}
            </div>
            <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
              Metrolist-style metadata sync over WebSocket relay—each friend streams audio independently with synced clock &amp; buffer barrier.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowGuide((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition border"
            style={{
              background: showGuide ? 'var(--md-primary-container)' : 'var(--md-surface-container-high)',
              color: showGuide ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <BookOpen size={14} />
            <span>{showGuide ? 'Hide Guide' : 'Relay Guide'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowLanBrowser((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition border"
            style={{
              background: showLanBrowser ? 'var(--md-secondary-container)' : 'var(--md-surface-container-high)',
              color: showLanBrowser ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface)',
              borderColor: 'var(--md-outline-variant)',
            }}
          >
            <Wifi size={14} />
            <span>Same Wi-Fi Link</span>
          </button>

          <button
            type="button"
            onClick={handleToggleMaster}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition"
            style={{
              background: masterEnabled ? 'var(--md-secondary-container)' : 'var(--md-surface-container-high)',
              color: masterEnabled ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface-variant)',
            }}
          >
            <Power size={13} />
            <span>Together: {masterEnabled ? 'Enabled' : 'Disabled'}</span>
          </button>
        </div>
      </div>

      {/* Guide Card */}
      {showGuide && (
        <div
          className="rounded-3xl p-5 border space-y-3"
          style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1 max-w-3xl">
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-primary)' }}>
                <BookOpen size={13} /> How Listen Together Works (Metrolist Architecture)
              </div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                Only lightweight track metadata, queue updates, and synced timestamps travel through a WebSocket relay—so <strong style={{ color: 'var(--md-on-surface)' }}>no external tunnels</strong> are needed and every user streams audio directly from YouTube. Connections only open when you click Create or Join.
              </p>
            </div>
            <button
              type="button"
              onClick={dismissGuide}
              className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer shrink-0"
              style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              Got it
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded-2xl p-3.5 border space-y-1" style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)' }}>
              <p className="font-bold" style={{ color: 'var(--md-on-surface)' }}>1. Internet Rooms (Free Cloud Relay)</p>
              <p style={{ color: 'var(--md-on-surface-variant)' }}>
                Deploy the included <code className="font-mono text-[11px]">relay-server/worker.mjs</code> to Cloudflare Workers once (free permanent <code className="font-mono text-[11px]">wss://...workers.dev/ws</code> URL), add it below, and share 8-character Room Codes anywhere.
              </p>
            </div>
            <div className="rounded-2xl p-3.5 border space-y-1" style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)' }}>
              <p className="font-bold" style={{ color: 'var(--md-on-surface)' }}>2. Instant Same Wi-Fi Mode</p>
              <p style={{ color: 'var(--md-on-surface-variant)' }}>
                Select <strong style={{ color: 'var(--md-on-surface)' }}>Built-in Same Wi-Fi Relay</strong> for zero cloud setup between NatureSide apps on the same router, or open <strong style={{ color: 'var(--md-on-surface)' }}>Same Wi-Fi Link</strong> for phone browsers.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Optional Same Wi-Fi Browser Link Card */}
      {showLanBrowser && (
        <div
          className="rounded-3xl p-4 border flex flex-col md:flex-row items-center justify-between gap-4"
          style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
        >
          <div className="space-y-2 flex-1 min-w-0 w-full">
            <div className="flex flex-wrap items-center gap-2">
              <Wifi size={14} style={{ color: 'var(--md-primary)' }} />
              <span className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--md-primary)' }}>
                Same Wi-Fi Phone Browser Invite
              </span>
              <button
                type="button"
                onClick={toggleLocalRoomServer}
                className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full cursor-pointer"
                style={{
                  background: serverStatus.isRunning ? 'var(--md-primary-container)' : 'var(--md-surface-container-high)',
                  color: serverStatus.isRunning ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)',
                }}
              >
                {serverStatus.isRunning ? 'LAN Server: ON' : 'Start LAN Server'}
              </button>
            </div>
            {lanShareUrl ? (
              <div className="flex items-center gap-2">
                <LinkIcon size={13} style={{ color: 'var(--md-on-surface-variant)' }} />
                <code className="text-xs font-mono truncate flex-1" style={{ color: 'var(--md-on-surface)' }}>{lanShareUrl}</code>
                <button
                  type="button"
                  onClick={() => flashCopied('lan', lanShareUrl)}
                  className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                >
                  {copiedKey === 'lan' ? 'Copied' : 'Copy'}
                </button>
              </div>
            ) : (
              <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>Start LAN server to share with browsers on this Wi-Fi.</p>
            )}
            <div className="flex items-center gap-2 pt-1">
              <label className="text-[11px] font-semibold" style={{ color: 'var(--md-on-surface-variant)' }}>Optional LAN PIN:</label>
              <input
                type="text"
                value={lanPinInput}
                onChange={(e) => setLanPinDraft(e.target.value)}
                placeholder="No PIN"
                className="w-28 rounded-lg px-2.5 h-7 text-xs outline-none border"
                style={{ background: 'var(--md-surface-container-high)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
              />
              <button
                type="button"
                onClick={handleSaveLanPin}
                className="px-2.5 h-7 rounded-lg text-[11px] font-semibold cursor-pointer"
                style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
              >
                Save PIN
              </button>
            </div>
          </div>
          {lanShareUrl && (
            <div className="bg-white p-1.5 rounded-xl shrink-0">
              <img
                src={`https://api.qrserver.com/v1/create-qr-code/?size=110x110&data=${encodeURIComponent(lanShareUrl)}`}
                alt="Same Wi-Fi QR Code"
                className="w-16 h-16 object-contain"
              />
            </div>
          )}
        </div>
      )}

      {/* Relay Error / Status Banner */}
      {ltState.connectionError && (
        <div
          className="rounded-2xl px-4 py-2.5 text-xs font-medium border flex items-center gap-2"
          style={{ background: 'rgba(239, 68, 68, 0.12)', borderColor: 'rgba(248, 113, 113, 0.35)', color: 'var(--md-on-surface)' }}
        >
          <ShieldAlert size={14} className="text-red-400 shrink-0" />
          <span>{ltState.connectionError}</span>
        </div>
      )}

      {!masterEnabled ? (
        <div
          className="rounded-3xl p-8 text-center border space-y-2"
          style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
        >
          <p className="text-sm font-bold" style={{ color: 'var(--md-on-surface)' }}>Listen Together is turned off</p>
          <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
            Enable Listen Together above whenever you want to create or join a synchronized room.
          </p>
        </div>
      ) : !activeRoom ? (
        /* Pre-Room Setup: Identity + Relay Server Picker + Create / Join */
        <div className="space-y-4">
          {ltState.pendingRequest ? (
            <div
              className="rounded-3xl p-6 border flex flex-wrap items-center justify-between gap-4"
              style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
            >
              <div className="flex items-center gap-3">
                <Loader2 size={20} className="animate-spin shrink-0" style={{ color: 'var(--md-primary)' }} />
                <div>
                  <p className="text-sm font-bold" style={{ color: 'var(--md-on-surface)' }}>
                    Waiting for {ltState.pendingRequest.hostName} to approve...
                  </p>
                  <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                    Room <span className="font-mono font-semibold">{ltState.pendingRequest.roomCode}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={jamHost.ltCancelJoin}
                className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer bg-red-500/15 text-red-300 hover:bg-red-500/25"
              >
                Cancel Request
              </button>
            </div>
          ) : (
            <>
              {/* Identity + Relay Server Card */}
              <div
                className="rounded-3xl p-5 border space-y-4"
                style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-bold uppercase tracking-wider block" style={{ color: 'var(--md-on-surface-variant)' }}>
                      Your Display Name
                    </label>
                    <input
                      type="text"
                      maxLength={32}
                      value={usernameInput}
                      onChange={(e) => setUsernameDraft(e.target.value)}
                      placeholder="Enter your name..."
                      className="w-full rounded-xl px-3.5 h-10 text-xs outline-none border"
                      style={{ background: 'var(--md-surface-container-high)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-[11px] font-bold uppercase tracking-wider flex items-center gap-1" style={{ color: 'var(--md-on-surface-variant)' }}>
                        <Server size={12} /> Relay Server
                      </label>
                      <button
                        type="button"
                        onClick={() => setShowAddServer((v) => !v)}
                        className="text-[11px] font-bold cursor-pointer hover:underline"
                        style={{ color: 'var(--md-primary)' }}
                      >
                        {showAddServer ? 'Close Add Server' : '+ Add Custom Relay'}
                      </button>
                    </div>
                    <select
                      aria-label="Listen Together Relay Server"
                      value={effectiveServerUrl}
                      onChange={(e) => {
                        setSelectedServerDraft(e.target.value);
                        jamHost.saveTogetherConfig({ activeServerUrl: e.target.value });
                      }}
                      className="w-full rounded-xl px-3.5 h-10 text-xs outline-none border cursor-pointer"
                      style={{ background: 'var(--md-surface-container-high)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                    >
                      {allServers.map((s) => (
                        <option key={s.url} value={s.url}>
                          {s.name} ({s.url})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Custom Servers Chips */}
                {(ltConfig.customServers || []).length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {ltConfig.customServers.map((srv) => (
                      <span
                        key={srv.url}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] border"
                        style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                      >
                        <Globe size={11} style={{ color: 'var(--md-primary)' }} />
                        <span className="font-semibold">{srv.name}</span>
                        {srv.maintainer && <span className="opacity-65">· {srv.maintainer}</span>}
                        <button
                          type="button"
                          onClick={() => handleRemoveCustomServer(srv.url)}
                          aria-label={`Remove ${srv.name}`}
                          className="ml-1 opacity-70 hover:text-red-400 cursor-pointer"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                )}

                {/* Add Custom Relay Server Form */}
                {showAddServer && (
                  <form
                    onSubmit={handleAddCustomServer}
                    className="rounded-2xl p-4 border space-y-3"
                    style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)' }}
                  >
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <input
                        type="text"
                        value={newServerName}
                        onChange={(e) => setNewServerName(e.target.value)}
                        placeholder="Server Name (e.g. My Relay)"
                        className="rounded-xl px-3 h-9 text-xs outline-none border"
                        style={{ background: 'var(--md-surface-container-high)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                      />
                      <input
                        type="text"
                        value={newServerUrl}
                        onChange={(e) => setNewServerUrl(e.target.value)}
                        placeholder="wss://my-relay.workers.dev/ws"
                        className="rounded-xl px-3 h-9 text-xs outline-none border font-mono"
                        style={{ background: 'var(--md-surface-container-high)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                      />
                      <input
                        type="text"
                        value={newServerMaintainer}
                        onChange={(e) => setNewServerMaintainer(e.target.value)}
                        placeholder="Maintainer (optional)"
                        className="rounded-xl px-3 h-9 text-xs outline-none border"
                        style={{ background: 'var(--md-surface-container-high)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                      />
                    </div>
                    {validateRelayServerUrl(newServerUrl).requiresUnencryptedWarning && (
                      <label className="flex items-center gap-2 text-[11px] text-amber-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={wsLanConfirmed}
                          onChange={(e) => setWsLanConfirmed(e.target.checked)}
                        />
                        <span>I trust this local network and understand plain <code className="font-mono">ws://</code> traffic is unencrypted.</span>
                      </label>
                    )}
                    {serverFormError && <p className="text-xs text-red-400">{serverFormError}</p>}
                    <div className="flex items-center gap-2">
                      <button
                        type="submit"
                        className="px-4 py-1.5 rounded-full text-xs font-bold cursor-pointer"
                        style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                      >
                        Save Relay Server
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddServer(false)}
                        className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                        style={{ color: 'var(--md-on-surface-variant)' }}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Create vs Join Two-Column Cards */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div
                  className="rounded-3xl p-5 border flex flex-col justify-between gap-4"
                  style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
                >
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <Crown size={16} style={{ color: 'var(--md-primary)' }} />
                      <h2 className="text-base font-bold" style={{ color: 'var(--md-on-surface)' }}>Create a Room</h2>
                    </div>
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                      Generates an 8-character Room Code on your selected relay server. You approve incoming friends, control playback, accept suggestions, and can transfer Host anytime.
                    </p>
                    <label className="flex items-center gap-2 text-xs pt-1 cursor-pointer" style={{ color: 'var(--md-on-surface)' }}>
                      <input
                        type="checkbox"
                        checked={Boolean(ltConfig.autoApprove)}
                        onChange={(e) => jamHost.saveTogetherConfig({ autoApprove: e.target.checked })}
                      />
                      <span>Auto-approve join requests (no manual popup)</span>
                    </label>
                    <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--md-on-surface)' }}>
                      <input
                        type="checkbox"
                        checked={ltConfig.allowGuestControls !== false}
                        onChange={(e) => jamHost.saveTogetherConfig({ allowGuestControls: e.target.checked })}
                      />
                      <span>Allow friends to control play, pause, skip &amp; shared playlists</span>
                    </label>
                  </div>
                  <button
                    type="button"
                    disabled={!usernameInput.trim() || ltState.connectionState === 'connecting'}
                    onClick={handleCreateRoom}
                    className="w-full py-2.5 rounded-full text-xs font-bold cursor-pointer hover:brightness-110 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                    style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                  >
                    {ltState.connectionState === 'connecting' ? <Loader2 size={14} className="animate-spin" /> : <Radio size={14} />}
                    Create Room
                  </button>
                </div>

                <form
                  onSubmit={handleJoinRoom}
                  className="rounded-3xl p-5 border flex flex-col justify-between gap-4"
                  style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center gap-2">
                      <UserPlus size={16} style={{ color: 'var(--md-primary)' }} />
                      <h2 className="text-base font-bold" style={{ color: 'var(--md-on-surface)' }}>Join a Room</h2>
                    </div>
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--md-on-surface-variant)' }}>
                      Enter your friend&apos;s 8-character Room Code or paste an invite link to synchronize playback directly in NatureSide.
                    </p>
                    <input
                      type="text"
                      value={joinCodeInput}
                      onChange={(e) => setJoinCodeInput(e.target.value)}
                      placeholder="Room Code (e.g. 8X4K2P9M) or invite link"
                      className="w-full rounded-xl px-3.5 h-10 text-xs font-mono outline-none border"
                      style={{ background: 'var(--md-surface-container-high)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!usernameInput.trim() || !joinCodeInput.trim() || ltState.connectionState === 'connecting'}
                    className="w-full py-2.5 rounded-full text-xs font-bold cursor-pointer hover:brightness-110 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                    style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                  >
                    {ltState.connectionState === 'connecting' ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={14} />}
                    Join Room
                  </button>
                </form>
              </div>
            </>
          )}
        </div>
      ) : (
        /* Active Relay Room Stage */
        <div className="space-y-4">
          {/* Room Invite + Moderation Header */}
          <div
            className="rounded-3xl p-4 sm:p-5 border flex flex-wrap items-center justify-between gap-4"
            style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-primary)' }}>
                  Room Code
                </span>
                {barrierStatus === 'buffering' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300">
                    <Loader2 size={10} className="animate-spin" /> Syncing Buffers...
                  </span>
                )}
                {barrierStatus === 'synced' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-500/20 text-emerald-300">
                    <Check size={10} /> Synced
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-2xl font-black font-mono tracking-[0.18em]" style={{ color: 'var(--md-on-surface)' }}>
                  {activeRoom.roomCode}
                </span>
                <button
                  type="button"
                  onClick={() => flashCopied('code', activeRoom.roomCode)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
                >
                  {copiedKey === 'code' ? <Check size={12} /> : <Copy size={12} />}
                  {copiedKey === 'code' ? 'Copied Code' : 'Copy Code'}
                </button>
                <button
                  type="button"
                  onClick={() => flashCopied('invite', roomInviteUrl)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                  style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                >
                  {copiedKey === 'invite' ? <Check size={12} /> : <LinkIcon size={12} />}
                  {copiedKey === 'invite' ? 'Copied Invite' : 'Copy Invite'}
                </button>
              </div>
              <p className="text-[11px] font-mono truncate max-w-lg" style={{ color: 'var(--md-on-surface-variant)' }}>
                Relay: {ltState.serverUrl} · Host: {activeRoom.hostName}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isHost ? (
                <>
                  <label className="inline-flex items-center gap-2 px-3 py-2 rounded-full text-xs font-semibold cursor-pointer border"
                    style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}>
                    <input
                      type="checkbox"
                      checked={Boolean(activeRoom.settings?.autoApprove)}
                      onChange={(e) => jamHost.ltUpdateRoomSettings({ autoApprove: e.target.checked })}
                    />
                    <span>Auto-Approve Joins</span>
                  </label>
                  <label className="inline-flex items-center gap-2 px-3 py-2 rounded-full text-xs font-semibold cursor-pointer border"
                    style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}>
                    <input
                      type="checkbox"
                      checked={activeRoom.settings?.allowGuestControls !== false}
                      onChange={(e) => jamHost.ltUpdateRoomSettings({ allowGuestControls: e.target.checked })}
                    />
                    <span>Shared Controls</span>
                  </label>
                </>
              ) : (
                <>
                  <span
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-full text-xs font-semibold border"
                    style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)', color: canControlRoom ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }}
                  >
                    {canControlRoom ? 'Shared Controls: ON' : 'Host-Only Lock'}
                  </span>
                  <label className="inline-flex items-center gap-2 px-3 py-2 rounded-full text-xs font-semibold cursor-pointer border"
                    style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}>
                    <Volume2 size={13} style={{ color: 'var(--md-primary)' }} />
                    <input
                      type="checkbox"
                      checked={Boolean(ltConfig.syncHostVolume)}
                      onChange={(e) => jamHost.saveTogetherConfig({ syncHostVolume: e.target.checked })}
                    />
                    <span>Sync Host Volume</span>
                  </label>
                </>
              )}

              <button
                type="button"
                onClick={jamHost.ltLeaveRoom}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold cursor-pointer bg-red-500/15 text-red-300 hover:bg-red-500/25"
              >
                <LogOut size={13} /> Leave Room
              </button>
            </div>
          </div>

          {/* Pending Join Requests (Host Only) */}
          {isHost && ltState.pendingJoins.length > 0 && (
            <div
              className="rounded-3xl p-4 border space-y-2.5"
              style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-primary)' }}
            >
              <p className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--md-primary)' }}>
                Incoming Join Requests ({ltState.pendingJoins.length})
              </p>
              <div className="space-y-2">
                {ltState.pendingJoins.map((req) => (
                  <div
                    key={req.userId}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl"
                    style={{ background: 'var(--md-surface-container)' }}
                  >
                    <span className="text-xs font-semibold" style={{ color: 'var(--md-on-surface)' }}>
                      {req.username} wants to join
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => jamHost.ltApproveJoin(req.userId, true)}
                        className="px-3.5 py-1.5 rounded-full text-xs font-bold cursor-pointer"
                        style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => jamHost.ltApproveJoin(req.userId, false)}
                        className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer bg-red-500/15 text-red-300 hover:bg-red-500/25"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Incoming Track Suggestions (Host Only) */}
          {isHost && ltState.suggestions.length > 0 && (
            <div
              className="rounded-3xl p-4 border space-y-2.5"
              style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
            >
              <p className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--md-primary)' }}>
                <Sparkles size={13} /> Guest Song Suggestions ({ltState.suggestions.length})
              </p>
              <div className="space-y-2">
                {ltState.suggestions.map((sug) => (
                  <div
                    key={sug.suggestionId}
                    className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl"
                    style={{ background: 'var(--md-surface-container)' }}
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0">
                        {sug.track?.thumbnail && <img src={sug.track.thumbnail} alt={sug.track.title} className="w-full h-full object-cover" />}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold truncate" style={{ color: 'var(--md-on-surface)' }}>{sug.track?.title}</p>
                        <p className="text-[11px] truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
                          {sug.track?.artist} · suggested by {sug.fromUsername}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => jamHost.ltRespondSuggestion(sug.suggestionId, 'play_now')}
                        className="px-3 py-1.5 rounded-full text-xs font-bold cursor-pointer"
                        style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                      >
                        Play Now
                      </button>
                      <button
                        type="button"
                        onClick={() => jamHost.ltRespondSuggestion(sug.suggestionId, 'play_next')}
                        className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                        style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                      >
                        Play Next
                      </button>
                      <button
                        type="button"
                        onClick={() => jamHost.ltRespondSuggestion(sug.suggestionId, 'queue')}
                        className="px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                        style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface)' }}
                      >
                        Add Queue
                      </button>
                      <button
                        type="button"
                        onClick={() => jamHost.ltRespondSuggestion(sug.suggestionId, 'dismiss')}
                        className="px-2.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer hover:bg-red-500/20 text-red-300"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Connected Participants List */}
          <div
            className="rounded-3xl p-4 border space-y-2.5"
            style={{ background: 'var(--md-surface-container-low)', borderColor: 'var(--md-outline-variant)' }}
          >
            <p className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--md-on-surface-variant)' }}>
              Participants ({activeRoom.users?.length || 1})
            </p>
            <div className="flex flex-wrap gap-2">
              {(activeRoom.users || []).map((u) => {
                const isSelf = u.userId === ltState.userId;
                return (
                  <div
                    key={u.userId}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-2xl border text-xs"
                    style={{ background: 'var(--md-surface-container)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                  >
                    <span className={`w-2 h-2 rounded-full ${u.connected ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                    {u.isHost && <Crown size={13} style={{ color: 'var(--md-primary)' }} />}
                    <span className="font-semibold">{u.username}{isSelf ? ' (You)' : ''}</span>
                    {isHost && !u.isHost && (
                      <div className="flex items-center gap-1 ml-1 pl-1.5 border-l border-white/10">
                        <button
                          type="button"
                          onClick={() => jamHost.ltTransferHost(u.userId)}
                          title={`Transfer Host to ${u.username}`}
                          className="p-1 rounded-full hover:bg-white/10 cursor-pointer"
                          style={{ color: 'var(--md-primary)' }}
                        >
                          <ArrowRightLeft size={12} />
                        </button>
                        <button
                          type="button"
                          onClick={() => jamHost.ltKickUser(u.userId)}
                          title={`Kick ${u.username}`}
                          className="p-1 rounded-full hover:bg-red-500/20 text-red-300 cursor-pointer"
                        >
                          <UserX size={12} />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Active Track Hero */}
      <div
        className="rounded-3xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-4"
        style={{
          background: `linear-gradient(135deg, color-mix(in srgb, var(--md-primary-container) 32%, var(--md-surface-container-low)), var(--md-surface-container-low))`,
        }}
      >
        <div className="flex items-center gap-4 min-w-0 flex-1">
          <div
            className="w-16 h-16 rounded-2xl overflow-hidden shrink-0 shadow-lg"
            style={{ background: 'var(--md-surface-container-highest)' }}
          >
            {art ? (
              <img src={art} alt={currentSong?.title || 'Now playing'} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center" style={{ color: 'var(--md-on-surface-variant)' }}>
                <Radio size={24} />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <span className="text-[10px] font-bold uppercase tracking-widest" style={{ color: 'var(--md-primary)' }}>
              {currentSong ? (isPlaying ? 'Now Playing Together' : 'Paused in Room') : 'No Track Active'}
            </span>
            <h2 className="text-lg font-bold truncate" style={{ color: 'var(--md-on-surface)' }}>
              {currentSong?.title || 'Pick any song from Home, Search, or Library'}
            </h2>
            <p className="text-xs truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
              {isGuest
                ? (canControlRoom
                  ? `Synced with ${activeRoom?.hostName || 'Host'} · Shared Controls ON (both PCs can control playback & playlists)`
                  : `Synced with ${activeRoom?.hostName || 'Host'} · Host-Only Lock (search below to suggest songs)`)
                : currentSong?.artist || 'Controlled from your main player'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {currentSong && (
            <>
              {(!isGuest || canControlRoom) && (
                <button
                  type="button"
                  onClick={handleSyncDesktopQueue}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                  style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                >
                  <Share2 size={13} /> Sync Current Track
                </button>
              )}
              <button
                type="button"
                onClick={onExpandPlayer}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold cursor-pointer m3-transition hover:brightness-110"
                style={{ background: 'var(--md-surface-container-highest)', color: 'var(--md-on-surface)' }}
              >
                <Maximize2 size={13} /> Fullscreen
              </button>
            </>
          )}
          {!currentSong && !isGuest && (
            <button
              type="button"
              onClick={onOpenBrowse}
              className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer"
              style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
            >
              Browse Home
            </button>
          )}
        </div>
      </div>

      {/* Tabs: Queue / Suggest Track / Activity */}
      <div className="rounded-3xl p-4 sm:p-5 space-y-4" style={{ background: 'var(--md-surface-container-low)' }}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1 p-1 rounded-full" style={{ background: 'var(--md-surface-container-high)' }}>
            {[
              { id: 'queue', label: `Shared Queue (${jamHost.jamQueue.length})`, Icon: ListMusic },
              { id: 'playlists', label: `Playlists (${roomPlaylists.length || playlists.length})`, Icon: FolderPlus },
              { id: 'search', label: canControlRoom ? 'Quick Add / Play' : 'Suggest a Track', Icon: Search },
              { id: 'logs', label: `Activity (${jamHost.notifications.length})`, Icon: Activity },
            ].map(({ id, label, Icon }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition"
                  style={{
                    background: active ? 'var(--md-primary-container)' : 'transparent',
                    color: active ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
                  }}
                >
                  <Icon size={13} /> {label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Shared Queue */}
        {activeTab === 'queue' && (
          jamHost.jamQueue.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-sm font-semibold" style={{ color: 'var(--md-on-surface)' }}>
                Shared room queue is empty
              </p>
              <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
                {canControlRoom
                  ? 'Add tracks from Quick Add, Home, Search, or Library.'
                  : 'Switch to Suggest a Track to recommend songs to your Host.'}
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {jamHost.jamQueue.map((item, idx) => (
                <div
                  key={`${item.videoId}-${idx}`}
                  className="group flex items-center gap-3 px-3 py-2 rounded-xl m3-transition"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <span className="text-xs font-mono w-5 text-center" style={{ color: 'var(--md-on-surface-variant)' }}>
                    {idx + 1}
                  </span>
                  <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0" style={{ background: 'var(--md-surface-container-highest)' }}>
                    {item.thumbnail && <img src={item.thumbnail} alt={item.title} className="w-full h-full object-cover" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold truncate" style={{ color: 'var(--md-on-surface)' }}>{item.title}</p>
                    <p className="text-xs truncate" style={{ color: 'var(--md-on-surface-variant)' }}>{item.channel || item.artist}</p>
                  </div>
                  {item.duration ? (
                    <span className="text-xs font-mono" style={{ color: 'var(--md-on-surface-variant)' }}>
                      {fmtDur(item.duration)}
                    </span>
                  ) : null}
                  {canControlRoom && (
                    <>
                      <button
                        type="button"
                        onClick={() => jamHost.playInTogetherNow(item)}
                        title="Play now for everyone"
                        className="p-2 rounded-full cursor-pointer"
                        style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                      >
                        <Play size={13} fill="currentColor" className="ml-0.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => jamHost.removeFromTogetherQueue(item.videoId)}
                        title="Remove from room queue"
                        className="p-2 rounded-full hover:bg-red-500/20 hover:text-red-300 cursor-pointer"
                        style={{ color: 'var(--md-on-surface-variant)' }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )
        )}

        {/* Shared Room Playlists & Library Sync */}
        {activeTab === 'playlists' && (
          <div className="space-y-4">
            <p className="text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
              {activeRoom
                ? 'Playlists created or edited in Library or here sync across every connected friend in this room.'
                : 'Create or share playlists so they synchronize automatically once you are inside a Listen Together room.'}
            </p>

            {onCreatePlaylist && canControlRoom && (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  const clean = newRoomPlName.trim();
                  if (!clean || creatingRoomPl) return;
                  setCreatingRoomPl(true);
                  try {
                    await onCreatePlaylist(clean);
                    setNewRoomPlName('');
                  } finally {
                    setCreatingRoomPl(false);
                  }
                }}
                className="flex gap-2"
              >
                <input
                  type="text"
                  maxLength={80}
                  value={newRoomPlName}
                  onChange={(e) => setNewRoomPlName(e.target.value)}
                  placeholder="New shared playlist name..."
                  className="flex-1 h-9 px-3.5 rounded-full text-xs outline-none border"
                  style={{ background: 'var(--md-surface-container-high)', borderColor: 'var(--md-outline-variant)', color: 'var(--md-on-surface)' }}
                />
                <button
                  type="submit"
                  disabled={!newRoomPlName.trim() || creatingRoomPl}
                  className="px-4 h-9 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-40"
                  style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                >
                  Create &amp; Sync
                </button>
              </form>
            )}

            {activeRoom && (
              <div className="space-y-2">
                <p className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-primary)' }}>
                  Shared Room Playlists ({roomPlaylists.length})
                </p>
                {roomPlaylists.length === 0 ? (
                  <p className="text-xs py-4 text-center rounded-2xl border border-dashed" style={{ color: 'var(--md-on-surface-variant)', borderColor: 'var(--md-outline-variant)' }}>
                    No shared playlists in this room yet — create one above or share a Library playlist below.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {roomPlaylists.map((pl) => (
                      <div
                        key={pl.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl"
                        style={{ background: 'var(--md-surface-container)' }}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="w-10 h-10 rounded-xl overflow-hidden flex items-center justify-center shrink-0" style={{ background: 'var(--md-surface-container-highest)', color: 'var(--md-primary)' }}>
                            {pl.items?.[0]?.thumbnail ? (
                              <img src={pl.items[0].thumbnail} alt={pl.name} className="w-full h-full object-cover" />
                            ) : (
                              <FolderPlus size={16} />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-bold truncate" style={{ color: 'var(--md-on-surface)' }}>{pl.name}</p>
                            <p className="text-[11px] truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
                              {pl.items?.length || 0} {(pl.items?.length || 0) === 1 ? 'track' : 'tracks'}
                              {pl.createdBy ? ` · by ${pl.createdBy}` : ''}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {canControlRoom && (pl.items?.length || 0) > 0 && onPlayPlaylist && (
                            <button
                              type="button"
                              onClick={() => onPlayPlaylist(pl, 0)}
                              className="px-3 py-1.5 rounded-full text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                              style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
                            >
                              <Play size={11} fill="currentColor" /> Play Together
                            </button>
                          )}
                          {canControlRoom && onDeletePlaylist && (
                            <button
                              type="button"
                              onClick={() => onDeletePlaylist(pl.id)}
                              title="Delete shared playlist"
                              className="p-2 rounded-full hover:bg-red-500/20 text-red-300 cursor-pointer"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {playlists.length > 0 && (
              <div className="space-y-2 pt-1">
                <p className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-on-surface-variant)' }}>
                  Your Library Playlists ({playlists.length})
                </p>
                <div className="space-y-1.5">
                  {playlists.map((pl) => {
                    const alreadyInRoom = roomPlaylists.some((rp) => rp.id === pl.id);
                    return (
                      <div
                        key={pl.id}
                        className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-2xl"
                        style={{ background: 'var(--md-surface-container)' }}
                      >
                        <div className="flex items-center gap-3 min-w-0 flex-1">
                          <div className="w-10 h-10 rounded-xl overflow-hidden flex items-center justify-center shrink-0" style={{ background: 'var(--md-surface-container-highest)', color: 'var(--md-on-surface-variant)' }}>
                            {pl.coverArt ? (
                              <img src={pl.coverArt} alt={pl.name} className="w-full h-full object-cover" />
                            ) : (
                              <FolderPlus size={16} />
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold truncate" style={{ color: 'var(--md-on-surface)' }}>{pl.name}</p>
                            <p className="text-[11px] truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
                              {pl.trackCount || pl.items?.length || 0} tracks {alreadyInRoom ? '· Synced in Room' : '· Local'}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {activeRoom && canControlRoom && onSharePlaylist && (
                            <button
                              type="button"
                              onClick={() => onSharePlaylist(pl)}
                              className="px-3 py-1.5 rounded-full text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                              style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
                            >
                              <Share2 size={11} /> {alreadyInRoom ? 'Re-sync' : 'Share to Room'}
                            </button>
                          )}
                          {canControlRoom && (pl.items?.length || 0) > 0 && onPlayPlaylist && (
                            <button
                              type="button"
                              onClick={() => onPlayPlaylist(pl, 0)}
                              className="px-3 py-1.5 rounded-full text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                              style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                            >
                              <Play size={11} fill="currentColor" /> Play
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Quick Add / Suggest Search */}
        {activeTab === 'search' && (
          <div className="space-y-4">
            <form onSubmit={(e) => { e.preventDefault(); runRoomSearch(); }} className="flex gap-2">
              <div
                className="flex-1 flex items-center gap-2.5 px-3.5 h-10 rounded-full"
                style={{ background: 'var(--md-surface-container-high)' }}
              >
                <Search size={15} style={{ color: 'var(--md-on-surface-variant)' }} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={canControlRoom ? 'Search songs to play or queue together...' : 'Search tracks to suggest to Host...'}
                  className="bg-transparent text-xs outline-none flex-1"
                  style={{ color: 'var(--md-on-surface)' }}
                />
              </div>
              <button
                type="submit"
                className="px-5 h-10 rounded-full text-xs font-semibold cursor-pointer"
                style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                Search
              </button>
            </form>

            {searchResults.length === 0 && !searching && (
              <div className="flex flex-wrap gap-2">
                {QUICK_MOODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => runRoomSearch(m)}
                    className="px-3.5 py-1.5 rounded-xl text-xs font-semibold cursor-pointer"
                    style={{ background: 'var(--md-surface-container-high)', color: 'var(--md-on-surface-variant)' }}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}

            {searching && (
              <div className="py-10 flex justify-center">
                <Loader2 size={24} className="animate-spin" style={{ color: 'var(--md-primary)' }} />
              </div>
            )}

            {searchError && <p className="text-xs text-red-400">{searchError}</p>}

            {searchResults.length > 0 && (
              <div className="space-y-1.5">
                {searchResults.map((res, i) => {
                  const added = addedIds[res.videoId];
                  return (
                    <div
                      key={`${res.videoId}-${i}`}
                      className="flex items-center gap-3 px-3 py-2 rounded-xl"
                      style={{ background: 'var(--md-surface-container)' }}
                    >
                      <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0" style={{ background: 'var(--md-surface-container-highest)' }}>
                        {res.thumbnail && <img src={res.thumbnail} alt={res.title} className="w-full h-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold truncate" style={{ color: 'var(--md-on-surface)' }}>{res.title}</p>
                        <p className="text-xs truncate" style={{ color: 'var(--md-on-surface-variant)' }}>{res.channel}</p>
                      </div>
                      {canControlRoom && (
                        <button
                          type="button"
                          onClick={() => jamHost.playInTogetherNow(res)}
                          className="px-3 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1 cursor-pointer"
                          style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                        >
                          <Play size={11} fill="currentColor" /> Play
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleQueueOrSuggest(res)}
                        className="px-3 py-1.5 rounded-full text-xs font-semibold flex items-center gap-1 cursor-pointer"
                        style={{
                          background: added ? 'var(--md-primary)' : 'var(--md-surface-container-high)',
                          color: added ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                        }}
                      >
                        {added ? <Check size={12} /> : <Plus size={12} />}
                        {added ? (canControlRoom ? 'Queued' : 'Suggested') : (canControlRoom ? 'Queue' : 'Suggest')}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Activity Feed */}
        {activeTab === 'logs' && (
          <div className="space-y-1.5">
            {jamHost.notifications.map((n) => (
              <div
                key={n.id}
                className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl text-xs"
                style={{ background: 'var(--md-surface-container)' }}
              >
                <span style={{ color: 'var(--md-on-surface)' }}>{n.text}</span>
                <span className="font-mono text-[11px] shrink-0" style={{ color: 'var(--md-on-surface-variant)' }}>
                  {n.time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
