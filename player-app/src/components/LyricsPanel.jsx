import { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import {
  Mic2, Loader2, MoreVertical, Edit3, RefreshCw, Search, Copy, Check,
  SlidersHorizontal, RotateCcw, Upload, X, ChevronDown, ChevronUp, Sparkles,
  AlignLeft, AlignCenter, Users, Eye, Music, CheckSquare, Square, Quote, Languages,
} from 'lucide-react';
import { isElectron } from '../utils/platform';

const sessionTranslationCache = new Map();
const TRANSLATION_LANGUAGES = [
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

function putSessionTranslation(key, lines) {
  if (sessionTranslationCache.has(key)) sessionTranslationCache.delete(key);
  sessionTranslationCache.set(key, lines);
  while (sessionTranslationCache.size > 40) {
    sessionTranslationCache.delete(sessionTranslationCache.keys().next().value);
  }
}

function cleanDisplayArtist(raw = '') {
  return String(raw || '').split(/\s*[•·|]\s*/)[0].trim();
}

const SIZE_CLASSES = {
  sm: { active: 'text-[19px] leading-[1.3]', inactive: 'text-[16px] leading-[1.36]', plain: 'text-[13px]' },
  md: { active: 'text-[23px] leading-[1.26]', inactive: 'text-[19px] leading-[1.35]', plain: 'text-[14px]' },
  lg: { active: 'text-[27px] leading-[1.22]', inactive: 'text-[22px] leading-[1.32]', plain: 'text-[15px]' },
  xl: { active: 'text-[31px] leading-[1.20]', inactive: 'text-[25px] leading-[1.30]', plain: 'text-[16px]' },
};

function computeSyncSnapshot(lines, effectiveTimeSec) {
  if (!lines || !lines.length) {
    return { primaryIdx: -1, activeKey: '', activeSet: new Set(), gapBeforeIdx: -1, gapProgress: 0 };
  }

  const active = new Set();
  let latestStarted = -1;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.timeSec <= effectiveTimeSec + 0.04) {
      latestStarted = i;
      const end = l.endSec ?? (lines[i + 1] ? lines[i + 1].timeSec : l.timeSec + 4);
      if (effectiveTimeSec < end) {
        active.add(i);
      }
    } else {
      break;
    }
  }

  let gIdx = -1;
  let gProg = 0;
  if (active.size === 0 && latestStarted === -1 && lines[0].timeSec > 5 && effectiveTimeSec < lines[0].timeSec) {
    gIdx = 0;
    gProg = Math.max(0, Math.min(1, effectiveTimeSec / lines[0].timeSec));
  } else if (active.size === 0 && latestStarted >= 0 && latestStarted + 1 < lines.length) {
    const prevLine = lines[latestStarted];
    const nextLine = lines[latestStarted + 1];
    const prevEnd = prevLine.endSec ?? prevLine.timeSec;
    if (nextLine.timeSec - prevEnd > 5) {
      gIdx = latestStarted + 1;
      gProg = Math.max(0, Math.min(1, (effectiveTimeSec - prevEnd) / (nextLine.timeSec - prevEnd)));
    } else {
      active.add(latestStarted);
    }
  }

  const pIdx = active.size > 0 ? Math.min(...active) : latestStarted;
  const activeKey = Array.from(active).join(',');
  return { primaryIdx: pIdx, activeKey, activeSet: active, gapBeforeIdx: gIdx, gapProgress: gProg };
}

function groupWordSyllables(words = []) {
  const groups = [];
  let cur = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    cur.push({ w, idx: i });
    if (w.hasTrailingSpace || i === words.length - 1) {
      groups.push(cur);
      cur = [];
    }
  }
  return groups;
}

const EMPTY_LYRICS = {
  synced: [],
  plain: '',
  wordSynced: false,
  songwriters: [],
  agents: {},
  multiSinger: false,
  source: null,
  offsetMs: 0,
};

const sessionLyricsCache = new Map(); // key -> lyricsPayload (LRU bounded)
const MAX_SESSION_LYRICS_CACHE = 6;
const sessionLyricsListeners = new Set();

function publishSessionLyrics(key, payload) {
  if (!key || !payload) return;
  if (sessionLyricsCache.has(key)) sessionLyricsCache.delete(key);
  sessionLyricsCache.set(key, payload);
  while (sessionLyricsCache.size > MAX_SESSION_LYRICS_CACHE) {
    const oldestKey = sessionLyricsCache.keys().next().value;
    sessionLyricsCache.delete(oldestKey);
  }
  for (const fn of sessionLyricsListeners) {
    try { fn(key, payload); } catch { /* ignore */ }
  }
}

function fmtTime(sec) {
  if (!sec || isNaN(sec)) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function GapDotsIndicator({ progress, visible }) {
  if (!visible) return null;
  const activeCount = progress > 0.66 ? 3 : progress > 0.33 ? 2 : 1;
  return (
    <div className="py-3 flex items-center justify-center gap-2 select-none" aria-hidden="true">
      {[0, 1, 2].map((dotIdx) => {
        const filled = dotIdx < activeCount;
        const partial = dotIdx === activeCount - 1;
        return (
          <span
            key={dotIdx}
            className="rounded-full transition-all duration-300"
            style={{
              width: partial ? '10px' : '8px',
              height: partial ? '10px' : '8px',
              background: filled ? 'var(--md-primary)' : 'currentColor',
              opacity: filled ? 0.95 : 0.25,
              transform: partial ? 'scale(1.18)' : 'scale(1)',
            }}
          />
        );
      })}
    </div>
  );
}

function WordKaraokeText({
  words,
  isActiveLine,
  animationStyle,
  activeColor,
  inactiveColor,
  subscribeFrame,
  getEffectiveTime,
}) {
  const spanRefs = useRef([]);
  const wordGroups = useMemo(() => groupWordSyllables(words), [words]);

  const applyFrame = useCallback((effTime) => {
    if (!isActiveLine || !words?.length) return;
    for (let idx = 0; idx < words.length; idx++) {
      const el = spanRefs.current[idx];
      if (!el) continue;
      const w = words[idx];
      const dur = Math.max(0.06, (w.endSec || w.startSec + 0.35) - w.startSec);
      const p = Math.max(0, Math.min(1, (effTime - w.startSec) / dur));

      if (animationStyle === 'none') {
        el.style.color = activeColor;
        el.style.backgroundImage = 'none';
        el.style.WebkitTextFillColor = '';
        el.style.textShadow = 'none';
        el.style.transform = '';
        continue;
      }

      if (animationStyle === 'simple') {
        el.style.color = p > 0.01 ? activeColor : inactiveColor;
        el.style.backgroundImage = 'none';
        el.style.WebkitTextFillColor = '';
        el.style.textShadow = 'none';
        el.style.transform = '';
        continue;
      }

      if (animationStyle === 'glow') {
        const lit = p > 0.01;
        const activeNow = p > 0.005 && p < 1;
        el.style.color = lit ? activeColor : inactiveColor;
        el.style.backgroundImage = 'none';
        el.style.WebkitTextFillColor = '';
        el.style.textShadow = activeNow
          ? `0 0 18px rgba(var(--md-primary-rgb), 0.72), 0 0 12px ${activeColor}`
          : lit
            ? '0 0 10px rgba(255, 255, 255, 0.25)'
            : 'none';
        el.style.transform = lit ? 'translateY(-1.2px)' : 'translateY(0px)';
        continue;
      }

      const len = (w.text || '').length || 1;
      const feather = len <= 3 ? 28 : Math.max(12, Math.min(22, 72 / len));
      el.style.backgroundImage = p <= 0
        ? `linear-gradient(90deg, ${activeColor} -${feather}%, ${inactiveColor} 0%)`
        : p >= 1
          ? `linear-gradient(90deg, ${activeColor} 0%, ${activeColor} 100%)`
          : (() => {
              const tail = p * (100 + feather);
              const lead = tail - feather;
              return `linear-gradient(90deg, ${activeColor} ${lead.toFixed(2)}%, ${inactiveColor} ${tail.toFixed(2)}%)`;
            })();
      el.style.WebkitBackgroundClip = 'text';
      el.style.backgroundClip = 'text';
      el.style.WebkitTextFillColor = 'transparent';

      const glowAlpha = p <= 0
        ? 0
        : p >= 1
          ? 0.22
          : Math.min(0.36, 0.22 + 0.14 * Math.sin(p * Math.PI)) * Math.min(1, p * 4);
      el.style.textShadow = glowAlpha > 0.005 ? `0 0 12px rgba(255, 255, 255, ${glowAlpha.toFixed(3)})` : 'none';
      el.style.transform = p > 0.005 ? 'translateY(-1.2px)' : 'translateY(0px)';
    }
  }, [isActiveLine, words, animationStyle, activeColor, inactiveColor]);

  useEffect(() => {
    if (!isActiveLine) return;
    applyFrame(getEffectiveTime ? getEffectiveTime() : 0);
    if (!subscribeFrame) return;
    return subscribeFrame(applyFrame);
  }, [isActiveLine, applyFrame, subscribeFrame, getEffectiveTime]);

  if (!isActiveLine) {
    return (
      <span>
        {wordGroups.map((grp, gIdx) => (
          <span key={gIdx}>
            <span className="inline whitespace-nowrap">
              {grp.map(({ w, idx }) => <span key={idx}>{w.text}</span>)}
            </span>
            {grp[grp.length - 1]?.w.hasTrailingSpace ? ' ' : ''}
          </span>
        ))}
      </span>
    );
  }

  return (
    <span>
      {wordGroups.map((grp, gIdx) => (
        <span key={gIdx}>
          <span className="inline whitespace-nowrap">
            {grp.map(({ w, idx }) => (
              <span
                key={idx}
                ref={(el) => { spanRefs.current[idx] = el; }}
                style={{
                  display: 'inline-block',
                  paddingBottom: '0.06em',
                  marginBottom: '-0.06em',
                  ...(animationStyle === 'simple'
                    ? { color: inactiveColor, transition: 'color 80ms linear' }
                    : animationStyle === 'glow'
                      ? { color: inactiveColor, transform: 'translateY(0px)', transition: 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1), color 120ms linear, text-shadow 180ms ease-out' }
                      : animationStyle === 'none'
                        ? { color: activeColor }
                        : {
                            backgroundImage: `linear-gradient(90deg, ${activeColor} -20%, ${inactiveColor} 0%)`,
                            WebkitBackgroundClip: 'text',
                            backgroundClip: 'text',
                            WebkitTextFillColor: 'transparent',
                            transform: 'translateY(0px)',
                            transition: 'transform 500ms cubic-bezier(0.22, 1, 0.36, 1)',
                          }),
                }}
              >
                {w.text}
              </span>
            ))}
          </span>
          {grp[grp.length - 1]?.w.hasTrailingSpace ? ' ' : ''}
        </span>
      ))}
    </span>
  );
}

function LyricsSourcesModal({
  onClose,
  songId,
  videoId,
  initialTitle,
  initialArtist,
  album,
  duration,
  onApplyResult,
}) {
  const [queryTitle, setQueryTitle] = useState(initialTitle || '');
  const [queryArtist, setQueryArtist] = useState(initialArtist || '');
  const [searching, setSearching] = useState(() => Boolean(initialTitle && isElectron && window.api?.lyrics?.searchProviders));
  const [results, setResults] = useState([]);
  const [expandedId, setExpandedId] = useState(null);
  const [applyingId, setApplyingId] = useState(null);
  const [error, setError] = useState('');

  const runSearch = useCallback(async (t, a) => {
    if (!t.trim() || !isElectron || !window.api?.lyrics?.searchProviders) return;
    setSearching(true);
    setError('');
    try {
      const list = await window.api.lyrics.searchProviders({
        songId,
        videoId,
        title: t.trim(),
        artist: a.trim(),
        album,
        duration,
      });
      setResults(Array.isArray(list) ? list : []);
    } catch (e) {
      setError(e.message || 'Provider search failed');
    } finally {
      setSearching(false);
    }
  }, [songId, videoId, album, duration]);

  useEffect(() => {
    if (!initialTitle || !isElectron || !window.api?.lyrics?.searchProviders) return;
    let cancelled = false;
    window.api.lyrics
      .searchProviders({
        songId,
        videoId,
        title: initialTitle.trim(),
        artist: (initialArtist || '').trim(),
        album,
        duration,
      })
      .then((list) => {
        if (cancelled) return;
        setResults(Array.isArray(list) ? list : []);
        setSearching(false);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(e.message || 'Provider search failed');
        setSearching(false);
      });
    return () => { cancelled = true; };
  }, [songId, videoId, initialTitle, initialArtist, album, duration]);

  const badgeColors = {
    word: { bg: 'var(--md-primary-container)', fg: 'var(--md-on-primary-container)', label: 'Word Sync' },
    line: { bg: 'var(--md-secondary-container)', fg: 'var(--md-on-secondary-container)', label: 'Line Sync' },
    plain: { bg: 'var(--md-surface-container-highest)', fg: 'var(--md-on-surface-variant)', label: 'Plain' },
  };

  const handleSelect = async (item) => {
    if (!window.api?.lyrics?.saveCustom) return;
    setApplyingId(item.id);
    try {
      const saved = await window.api.lyrics.saveCustom({
        songId,
        title: initialTitle || item.title,
        artist: initialArtist || item.artist,
        rawPayload: item.rawPayload,
        syncedLrc: item.syncedLrc,
        plainLyrics: item.plainLyrics,
        rawFormat: item.rawFormat,
        source: item.provider,
        songwriters: item.songwriters,
      });
      onApplyResult(saved);
      onClose();
    } catch (e) {
      setError(e.message || 'Could not apply lyrics');
    } finally {
      setApplyingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/75" onClick={onClose}>
      <div
        className="w-full max-w-xl max-h-[82vh] rounded-3xl border shadow-2xl flex flex-col overflow-hidden"
        style={{
          background: 'var(--md-surface-container-high)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Search size={17} style={{ color: 'var(--md-primary)' }} />
            <h3 className="text-base font-bold">Choose Lyrics Source</h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close sources" className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer">
            <X size={17} />
          </button>
        </div>

        <form
          onSubmit={(e) => { e.preventDefault(); runSearch(queryTitle, queryArtist); }}
          className="px-5 py-3 border-b border-white/[0.06] flex flex-wrap gap-2 items-center"
          style={{ background: 'var(--md-surface-container)' }}
        >
          <input
            type="text"
            value={queryTitle}
            onChange={(e) => setQueryTitle(e.target.value)}
            placeholder="Song title"
            className="flex-1 min-w-[150px] px-3 py-1.5 rounded-xl text-xs border outline-none"
            style={{
              background: 'var(--md-surface-container-lowest)',
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface)',
            }}
          />
          <input
            type="text"
            value={queryArtist}
            onChange={(e) => setQueryArtist(e.target.value)}
            placeholder="Artist"
            className="flex-1 min-w-[130px] px-3 py-1.5 rounded-xl text-xs border outline-none"
            style={{
              background: 'var(--md-surface-container-lowest)',
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface)',
            }}
          />
          <button
            type="submit"
            disabled={searching || !queryTitle.trim()}
            className="px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
            style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            {searching ? 'Searching...' : 'Search All'}
          </button>
        </form>

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {error && <p className="text-xs text-red-400 px-2">{error}</p>}
          {searching ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs opacity-75">
              <Loader2 size={16} className="animate-spin" /> Querying Limusic, BetterLyrics, Paxsenix, LrcLib, KuGou & SimpMusic...
            </div>
          ) : results.length === 0 ? (
            <p className="text-xs text-center py-12 opacity-60">No matching lyrics found across providers. Try adjusting the title or artist above.</p>
          ) : (
            results.map((item) => {
              const b = badgeColors[item.timingType] || badgeColors.plain;
              const isExp = expandedId === item.id;
              return (
                <div
                  key={item.id}
                  className="rounded-2xl p-3.5 border transition-colors"
                  style={{
                    background: 'var(--md-surface-container)',
                    borderColor: 'var(--md-outline-variant)',
                  }}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span className="text-xs font-bold">{item.provider}</span>
                        <span
                          className="text-[10px] font-semibold px-2 py-0.5 rounded-full"
                          style={{ background: b.bg, color: b.fg }}
                        >
                          {b.label}
                        </span>
                        {item.durationSec > 0 && (
                          <span className="text-[10px] font-mono opacity-65">{fmtTime(item.durationSec)}</span>
                        )}
                        <span className="text-[10px] opacity-55">· {item.lineCount} lines</span>
                      </div>
                      <p className="text-xs opacity-80 truncate">
                        {item.title}{item.artist ? ` — ${item.artist}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExp ? null : item.id)}
                        className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer"
                        title="Preview lines"
                      >
                        {isExp ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                      </button>
                      <button
                        type="button"
                        disabled={applyingId === item.id}
                        onClick={() => handleSelect(item)}
                        className="px-3 py-1 rounded-full text-xs font-semibold cursor-pointer hover:brightness-110"
                        style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                      >
                        {applyingId === item.id ? 'Applying...' : 'Use'}
                      </button>
                    </div>
                  </div>
                  <div
                    className="mt-2.5 rounded-xl px-3 py-2 text-[11px] leading-relaxed opacity-75 space-y-0.5"
                    style={{ background: 'var(--md-surface-container-lowest)' }}
                  >
                    {(isExp ? (item.plainLyrics || '').split(/\r?\n/).slice(0, 14) : item.previewLines).map((line, i) => (
                      <p key={i} className="truncate">{line}</p>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

function LyricsEditorModal({ onClose, songId, songTitle, songArtist, initialText, onSaved }) {
  const [text, setText] = useState(initialText || '');
  const [saving, setSaving] = useState(false);
  const fileRef = useRef(null);

  const handleImportFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setText(reader.result);
    };
    reader.readAsText(file);
  };

  const handleSave = async () => {
    if (!window.api?.lyrics?.saveCustom) return;
    setSaving(true);
    try {
      const saved = await window.api.lyrics.saveCustom({
        songId,
        title: songTitle,
        artist: songArtist,
        rawPayload: text,
        source: 'Custom',
      });
      onSaved(saved);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/75" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-3xl border shadow-2xl flex flex-col overflow-hidden"
        style={{
          background: 'var(--md-surface-container-high)',
          borderColor: 'var(--md-outline-variant)',
          color: 'var(--md-on-surface)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold">Edit or Import Lyrics</h3>
            <p className="text-[11px] opacity-65 truncate max-w-xs">{songTitle}</p>
          </div>
          <div className="flex items-center gap-2">
            <input ref={fileRef} type="file" accept=".lrc,.txt,.ttml" className="hidden" onChange={handleImportFile} />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold cursor-pointer hover:brightness-110"
              style={{ background: 'var(--md-surface-container)', color: 'var(--md-on-surface)' }}
            >
              <Upload size={13} /> Import .lrc
            </button>
            <button type="button" onClick={onClose} aria-label="Close editor" className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer">
              <X size={17} />
            </button>
          </div>
        </div>

        <div className="p-4">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={14}
            placeholder="Paste synced [00:12.34] LRC, enhanced <00:12.50> word-sync, TTML, or plain lyrics..."
            className="w-full rounded-2xl p-3 text-xs font-mono leading-relaxed border outline-none resize-none"
            style={{
              background: 'var(--md-surface-container-lowest)',
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface)',
            }}
          />
        </div>

        <div className="px-5 pb-4 flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-full text-xs font-semibold hover:bg-white/10 cursor-pointer">
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || !text.trim()}
            onClick={handleSave}
            className="px-4 py-2 rounded-full text-xs font-semibold cursor-pointer disabled:opacity-50"
            style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
          >
            {saving ? 'Saving...' : 'Save Lyrics'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function LyricsPanel({
  active = true,
  currentSong,
  duration = 0,
  isPlaying = false,
  playbackRate = 1,
  subscribeTime,
  getCurrentTime,
  onSeek,
  prefs = {},
  onUpdatePrefs,
  immersive = false,
  headerLeft = null,
  onClose = null,
}) {
  const songId = currentSong?.videoId || currentSong?.id || '';
  const songTitle = currentSong?.title || '';
  const songArtist = currentSong?.artist || '';
  const songAlbum = currentSong?.album || '';
  const songDuration = duration || currentSong?.duration || 0;
  const targetKey = songId || songTitle;

  const [lyricsResult, setLyricsResult] = useState(() => {
    const cached = targetKey ? sessionLyricsCache.get(targetKey) : null;
    return cached ? { key: targetKey, data: cached } : { key: '', data: EMPTY_LYRICS };
  });
  const [refetching, setRefetching] = useState(false);
  const [syncSnapshot, setSyncSnapshot] = useState({
    primaryIdx: -1,
    activeKey: '',
    activeSet: new Set(),
    gapBeforeIdx: -1,
  });
  const [gapProgress, setGapProgress] = useState(0);
  const [autoScroll, setAutoScroll] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showOffsetEditor, setShowOffsetEditor] = useState(false);
  const [offsetOverride, setOffsetOverride] = useState({ key: '', ms: null });
  const [copied, setCopied] = useState(false);
  const [copyToast, setCopyToast] = useState('');
  const [selectionState, setSelectionState] = useState({ key: '', active: false, indices: new Set() });
  const [showSourcesModal, setShowSourcesModal] = useState(false);
  const [showEditorModal, setShowEditorModal] = useState(false);
  const [translatedState, setTranslatedState] = useState({ key: '', lines: [] });

  const lineRefs = useRef([]);
  const scrollRef = useRef(null);
  const menuRef = useRef(null);
  const toastTimerRef = useRef(null);
  const lastAudioSampleRef = useRef({ baseTime: 0, atMs: 0 });
  const frameListenersRef = useRef(new Set());
  const effectiveTimeRef = useRef(0);
  const syncClockRef = useRef({ key: '', initialized: false, lastRaw: 0, smoothed: 0, lastWallMs: 0, stallFrames: 0 });
  const prevSyncStateRef = useRef({ primaryIdx: -1, activeKey: '', gapBeforeIdx: -1, gapProgInt: -1 });
  const programmaticScrollUntilRef = useRef(0);
  const springScrollRef = useRef({ pos: 0, vel: 0, target: 0, rafId: 0, lastTs: 0, active: false, initializedKey: '' });
  const songMetaRef = useRef({ songId, videoId: currentSong?.videoId || null, title: songTitle, artist: songArtist, album: songAlbum, duration: songDuration });

  const isSelectionActive = selectionState.key === targetKey && selectionState.active;
  const selectedIndices = useMemo(
    () => (selectionState.key === targetKey ? selectionState.indices : new Set()),
    [selectionState, targetKey]
  );

  useEffect(() => {
    songMetaRef.current = { songId, videoId: currentSong?.videoId || null, title: songTitle, artist: songArtist, album: songAlbum, duration: songDuration };
  }, [songId, currentSong?.videoId, songTitle, songArtist, songAlbum, songDuration]);

  useEffect(() => {
    const onPublish = (k, payload) => {
      if (k === targetKey) {
        setLyricsResult({ key: k, data: payload });
      }
    };
    sessionLyricsListeners.add(onPublish);
    return () => sessionLyricsListeners.delete(onPublish);
  }, [targetKey]);

  const animStyle = prefs.lyricsAnimationStyle || 'apple';
  const textAlign = prefs.lyricsTextAlign || 'center';
  const sizeKey = prefs.lyricsTextSize || 'md';
  const duetAlign = prefs.lyricsDuetAlign !== false;
  const showGapDots = prefs.lyricsShowGapDots !== false;
  const blurInactive = Boolean(prefs.lyricsBlurInactive);
  const autoTranslate = Boolean(prefs.lyricsAutoTranslate);
  const translateLang = prefs.lyricsTranslateLang || 'en';
  const isLightTheme = !immersive && prefs.themeMode === 'light';
  const sizePreset = SIZE_CLASSES[sizeKey] || SIZE_CLASSES.md;

  const cachedHit = targetKey ? sessionLyricsCache.get(targetKey) : null;
  const activeEntry = lyricsResult.key === targetKey ? lyricsResult.data : cachedHit;
  const loading = Boolean(active && targetKey && !activeEntry);
  const lyricsData = useMemo(() => activeEntry || EMPTY_LYRICS, [activeEntry]);
  const translateKey = (autoTranslate && targetKey && (lyricsData.synced?.length || lyricsData.plain))
    ? `${targetKey}::${translateLang}`
    : '';
  const activeTranslated = useMemo(() => {
    if (!translateKey) return [];
    if (translatedState.key === translateKey) return translatedState.lines;
    return sessionTranslationCache.get(translateKey) || [];
  }, [translateKey, translatedState]);
  const offsetMs = offsetOverride.key === targetKey && offsetOverride.ms != null
    ? offsetOverride.ms
    : (Number(lyricsData.offsetMs) || 0);

  // Fetch lyrics translation lazily only when toggled on
  useEffect(() => {
    if (!active || !translateKey || !isElectron || !window.api?.lyrics?.translate) return;
    if (sessionTranslationCache.has(translateKey)) return;
    const sourceLines = lyricsData.synced?.length
      ? lyricsData.synced.map((l) => l.text || '')
      : (lyricsData.plain ? lyricsData.plain.split('\n') : []);
    if (!sourceLines.length) return;
    let cancelled = false;
    window.api.lyrics
      .translate({ texts: sourceLines, targetLang: translateLang })
      .then((res) => {
        if (cancelled || !Array.isArray(res)) return;
        putSessionTranslation(translateKey, res);
        setTranslatedState({ key: translateKey, lines: res });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [active, translateKey, translateLang, lyricsData]);

  // Fetch lyrics automatically once per track key (shared session cache prevents drawer/caption duplicates)
  useEffect(() => {
    if (!active || !targetKey || !isElectron || !window.api?.lyrics?.get) return;
    if (sessionLyricsCache.has(targetKey)) return;
    let cancelled = false;
    const meta = songMetaRef.current;
    window.api.lyrics
      .get({
        songId: meta.songId,
        videoId: meta.videoId,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        duration: meta.duration,
      })
      .then((res) => {
        if (cancelled) return;
        const safe = res || EMPTY_LYRICS;
        publishSessionLyrics(targetKey, safe);
        setAutoScroll(true);
      })
      .catch(() => {
        if (cancelled) return;
        publishSessionLyrics(targetKey, EMPTY_LYRICS);
      });
    return () => { cancelled = true; };
  }, [active, targetKey]);

  const offsetMsRef = useRef(0);
  useEffect(() => { offsetMsRef.current = offsetMs; }, [offsetMs]);

  const subscribeFrame = useCallback((fn) => {
    frameListenersRef.current.add(fn);
    return () => frameListenersRef.current.delete(fn);
  }, []);

  const getEffectiveTime = useCallback(() => effectiveTimeRef.current, []);

  // Subscribe to player clock + run native refresh phase-locked rAF sync directly over getCurrentTime()
  useEffect(() => {
    if (!active || !subscribeTime) return;
    const unsub = subscribeTime((t) => {
      lastAudioSampleRef.current = { baseTime: t, atMs: performance.now() };
      if (!getCurrentTime) {
        const eff = Math.max(0, t + offsetMsRef.current / 1000);
        effectiveTimeRef.current = eff;
        for (const fn of frameListenersRef.current) fn(eff);
      }
    });
    return unsub;
  }, [active, subscribeTime, getCurrentTime]);

  useEffect(() => {
    if (!active) return;
    const lines = lyricsData.synced || [];
    const rate = playbackRate || 1;
    const clk = syncClockRef.current;
    if (clk.key !== targetKey) {
      clk.key = targetKey;
      clk.initialized = false;
      clk.stallFrames = 0;
    }

    const sampleAudioSec = () => {
      if (getCurrentTime) return Number(getCurrentTime()) || 0;
      const s = lastAudioSampleRef.current;
      if (s.atMs <= 0) return 0;
      const dt = isPlaying ? Math.min(0.6, Math.max(0, ((performance.now() - s.atMs) / 1000) * rate)) : 0;
      return s.baseTime + dt;
    };

    const syncAtFrame = (nowMs, playingTick) => {
      const raw = sampleAudioSec();
      const dtWall = clk.lastWallMs > 0 ? Math.min(0.05, Math.max(0.0005, (nowMs - clk.lastWallMs) / 1000)) : 0.016;
      clk.lastWallMs = nowMs;

      if (!playingTick) {
        clk.smoothed = raw;
        clk.lastRaw = raw;
        clk.stallFrames = 0;
        clk.initialized = true;
      } else {
        const predicted = clk.smoothed + dtWall * rate;
        if (!clk.initialized || raw < clk.lastRaw - 0.06 || Math.abs(raw - predicted) > 0.09) {
          clk.smoothed = raw;
          clk.stallFrames = 0;
          clk.initialized = true;
        } else if (raw === clk.lastRaw && clk.stallFrames < 6) {
          clk.stallFrames += 1;
          clk.smoothed = predicted;
        } else {
          clk.stallFrames = 0;
          const blended = predicted + 0.35 * (raw - predicted);
          clk.smoothed = Math.max(clk.smoothed, blended);
        }
        clk.lastRaw = raw;
      }

      const displayLead = playingTick ? 0.018 * rate : 0;
      const eff = Math.max(0, clk.smoothed + displayLead + offsetMsRef.current / 1000);
      effectiveTimeRef.current = eff;

      for (const fn of frameListenersRef.current) fn(eff);

      if (lines.length) {
        const snap = computeSyncSnapshot(lines, eff);
        const prev = prevSyncStateRef.current;
        if (snap.primaryIdx !== prev.primaryIdx || snap.activeKey !== prev.activeKey || snap.gapBeforeIdx !== prev.gapBeforeIdx) {
          prev.primaryIdx = snap.primaryIdx;
          prev.activeKey = snap.activeKey;
          prev.gapBeforeIdx = snap.gapBeforeIdx;
          setSyncSnapshot({
            primaryIdx: snap.primaryIdx,
            activeKey: snap.activeKey,
            activeSet: snap.activeSet,
            gapBeforeIdx: snap.gapBeforeIdx,
          });
        }
        if (snap.gapBeforeIdx >= 0) {
          const gpInt = Math.round(snap.gapProgress * 40);
          if (gpInt !== prev.gapProgInt) {
            prev.gapProgInt = gpInt;
            setGapProgress(snap.gapProgress);
          }
        } else if (prev.gapProgInt !== -1) {
          prev.gapProgInt = -1;
          setGapProgress(0);
        }
      } else if (prevSyncStateRef.current.primaryIdx !== -1 || prevSyncStateRef.current.activeKey !== '') {
        prevSyncStateRef.current = { primaryIdx: -1, activeKey: '', gapBeforeIdx: -1, gapProgInt: -1 };
        setSyncSnapshot({ primaryIdx: -1, activeKey: '', activeSet: new Set(), gapBeforeIdx: -1 });
      }
    };

    syncAtFrame(performance.now(), false);
    if (!isPlaying || !lines.length) return;

    let rafId = 0;
    const tick = (nowMs) => {
      if (!document.hidden) syncAtFrame(nowMs, true);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => { if (rafId) cancelAnimationFrame(rafId); };
  }, [active, isPlaying, playbackRate, lyricsData.synced, getCurrentTime, targetKey, offsetMs]);

  const renderedWordsByLine = useMemo(() => {
    const lines = lyricsData.synced || [];
    // Never fabricate fake linear start-to-end word wipes on line-only lyrics
    return lines.map((line) => (Array.isArray(line.words) && line.words.length > 0 ? line.words : null));
  }, [lyricsData.synced]);

  // Close menu when clicking outside
  useEffect(() => {
    if (!menuOpen) return;
    const handler = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [menuOpen]);

  const { primaryIdx, activeSet, gapBeforeIdx } = syncSnapshot;

  // Center active line with Metrolist-style velocity-carrying damped spring scroll
  useEffect(() => {
    if (!active || !autoScroll || isSelectionActive || primaryIdx < 0) return;
    const container = scrollRef.current;
    const el = lineRefs.current[primaryIdx];
    if (!container || !el) return;

    const cRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const viewH = container.clientHeight;
    const maxScroll = Math.max(0, container.scrollHeight - viewH);
    const targetTop = Math.max(
      0,
      Math.min(maxScroll, container.scrollTop + (elRect.top - cRect.top) - (viewH - elRect.height) / 2)
    );

    const st = springScrollRef.current;
    st.target = targetTop;

    if (st.initializedKey !== targetKey) {
      st.initializedKey = targetKey;
      st.pos = targetTop;
      st.vel = 0;
      st.active = false;
      if (st.rafId) { cancelAnimationFrame(st.rafId); st.rafId = 0; }
      programmaticScrollUntilRef.current = Date.now() + 120;
      container.scrollTop = targetTop;
      return;
    }

    if (!st.active) {
      st.pos = container.scrollTop;
      st.active = true;
      st.lastTs = performance.now();
      const tick = (now) => {
        const curContainer = scrollRef.current;
        if (!curContainer || !st.active) {
          st.active = false;
          st.rafId = 0;
          return;
        }
        const dt = Math.min(0.035, Math.max(0.001, (now - st.lastTs) / 1000));
        st.lastTs = now;
        const disp = st.pos - st.target;
        // Critically-smooth spring (omega ~ 7.6 rad/s, zeta ~ 0.92 -> ~620ms glide with carried momentum)
        const accel = -58 * disp - 14.0 * st.vel;
        st.vel += accel * dt;
        st.pos += st.vel * dt;
        programmaticScrollUntilRef.current = Date.now() + 100;
        curContainer.scrollTop = st.pos;
        if (Math.abs(disp) < 0.4 && Math.abs(st.vel) < 1.2) {
          curContainer.scrollTop = st.target;
          st.pos = st.target;
          st.vel = 0;
          st.active = false;
          st.rafId = 0;
          return;
        }
        st.rafId = requestAnimationFrame(tick);
      };
      st.rafId = requestAnimationFrame(tick);
    }
  }, [active, autoScroll, isSelectionActive, primaryIdx, targetKey]);

  useEffect(() => {
    const st = springScrollRef.current;
    return () => {
      st.active = false;
      if (st.rafId) cancelAnimationFrame(st.rafId);
    };
  }, []);

  const writeClipboard = useCallback((text, toastMsg = 'Copied to clipboard') => {
    const str = String(text || '').trim();
    if (!str) return;
    try { window.api?.copyText?.(str); } catch { /* ignore */ }
    try { navigator.clipboard?.writeText?.(str)?.catch?.(() => {}); } catch { /* ignore */ }
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setCopyToast(toastMsg);
    toastTimerRef.current = setTimeout(() => setCopyToast(''), 1800);
  }, []);

  const toggleSelectLine = useCallback((idx) => {
    setSelectionState((prev) => {
      const nextSet = new Set(prev.key === targetKey ? prev.indices : []);
      if (nextSet.has(idx)) nextSet.delete(idx);
      else nextSet.add(idx);
      return { key: targetKey, active: true, indices: nextSet };
    });
  }, [targetKey]);

  const toggleSelectionMode = useCallback(() => {
    setSelectionState((prev) => {
      const currentlyOn = prev.key === targetKey && prev.active;
      return { key: targetKey, active: !currentlyOn, indices: new Set() };
    });
  }, [targetKey]);

  const clearSelection = useCallback(() => {
    setSelectionState({ key: targetKey, active: false, indices: new Set() });
  }, [targetKey]);

  const getSelectedText = useCallback((asQuote = false) => {
    const lines = lyricsData.synced || [];
    const ordered = [...selectedIndices].sort((a, b) => a - b);
    const body = ordered
      .map((i) => lines[i])
      .filter(Boolean)
      .map((l) => (l.backgroundText ? `${l.text}\n(${l.backgroundText})` : l.text))
      .join('\n');
    if (!body) return '';
    if (!asQuote) return body;
    const creditArtist = cleanDisplayArtist(songArtist);
    return `"${body}"\n— ${songTitle}${creditArtist ? ` · ${creditArtist}` : ''}`;
  }, [lyricsData.synced, selectedIndices, songTitle, songArtist]);

  const handleUserScrollIntent = () => {
    if (Date.now() < programmaticScrollUntilRef.current) return;
    const st = springScrollRef.current;
    if (st.rafId) {
      cancelAnimationFrame(st.rafId);
      st.rafId = 0;
    }
    st.active = false;
    st.vel = 0;
    if (lyricsData.synced?.length && autoScroll) {
      setAutoScroll(false);
    }
  };

  const handlePanelKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      const sel = window.getSelection()?.toString()?.trim();
      if (sel) {
        writeClipboard(sel, 'Copied highlighted text');
        return;
      }
      if (isSelectionActive && selectedIndices.size > 0) {
        e.preventDefault();
        writeClipboard(getSelectedText(false), `Copied ${selectedIndices.size} line${selectedIndices.size > 1 ? 's' : ''}`);
      }
    } else if (e.key === 'Escape' && isSelectionActive) {
      clearSelection();
    }
  };

  const handleRefetch = async () => {
    if (!targetKey || !window.api?.lyrics?.get) return;
    setMenuOpen(false);
    setRefetching(true);
    try {
      const res = await window.api.lyrics.get({
        songId,
        videoId: currentSong?.videoId || null,
        title: songTitle,
        artist: songArtist,
        album: songAlbum,
        duration: songDuration,
        skipCache: true,
      });
      const safe = res || EMPTY_LYRICS;
      publishSessionLyrics(targetKey, safe);
    } finally {
      setRefetching(false);
    }
  };

  const handleOffsetChange = async (nextMs) => {
    const clamped = Math.max(-30000, Math.min(30000, Math.round(nextMs)));
    setOffsetOverride({ key: targetKey, ms: clamped });
    if (activeEntry) {
      publishSessionLyrics(targetKey, { ...activeEntry, offsetMs: clamped });
    }
    if (songId && window.api?.lyrics?.setOffset) {
      await window.api.lyrics.setOffset({ songId, offsetMs: clamped }).catch(() => {});
    }
  };

  const handleCopyAll = () => {
    const txt = lyricsData.synced?.length
      ? lyricsData.synced.map((l) => (l.backgroundText ? `${l.text}\n(${l.backgroundText})` : l.text)).join('\n')
      : lyricsData.plain || '';
    if (!txt) return;
    writeClipboard(txt, 'Copied full lyrics');
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
    setMenuOpen(false);
  };

  const activeColor = isLightTheme ? '#111118' : '#ffffff';
  const inactiveWordColor = isLightTheme ? 'rgba(17, 17, 24, 0.36)' : 'rgba(255, 255, 255, 0.38)';
  const activeCardBg = isLightTheme ? 'rgba(17, 17, 24, 0.06)' : 'rgba(255, 255, 255, 0.06)';

  const getLineAlign = (line, idx) => {
    if (!duetAlign || !lyricsData.multiSinger || !line.agent) {
      return textAlign === 'center' ? 'text-center' : 'text-left';
    }
    const agType = lyricsData.agents?.[line.agent];
    if (agType === 'group' || line.agent === 'v1000') return 'text-center';
    // Alternate first vs second singer left/right
    let firstAgent = null;
    for (let i = 0; i <= idx; i++) {
      const a = lyricsData.synced[i]?.agent;
      if (a && lyricsData.agents?.[a] !== 'group' && a !== 'v1000') {
        firstAgent = a;
        break;
      }
    }
    return line.agent === firstAgent ? 'text-left pr-6' : 'text-right pl-6';
  };

  return (
    <div className="flex flex-col h-full min-h-0 relative" onKeyDown={handlePanelKeyDown}>
      {/* Header matching Metrolist LyricsSideSheet */}
      <div
        className={`px-4 py-3 border-b flex items-center justify-between gap-2 shrink-0 ${
          immersive ? 'border-white/[0.08]' : 'border-white/[0.06]'
        }`}
      >
        {headerLeft || (
          <div className="flex items-center gap-2 min-w-0">
            <Mic2 size={17} style={{ color: 'var(--md-primary)' }} />
            <div className="min-w-0">
              <h3 className="text-sm font-bold leading-none">Lyrics</h3>
              {lyricsData.source && (
                <p className="text-[10px] mt-1 opacity-60 truncate">
                  {lyricsData.source}{lyricsData.wordSynced ? ' · Word Sync' : ''}{offsetMs !== 0 ? ` · ${offsetMs > 0 ? `+${offsetMs}` : offsetMs}ms` : ''}
                </p>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center gap-1 shrink-0 relative" ref={menuRef}>
          {refetching && <Loader2 size={14} className="animate-spin opacity-75 mr-1" />}

          {immersive && lyricsData.source && (
            <span className="text-[11px] opacity-65 mr-1 hidden sm:inline">
              {lyricsData.source}{lyricsData.wordSynced ? ' · Word Sync' : ''}
            </span>
          )}

          {currentSong && (lyricsData.synced?.length > 0 || lyricsData.plain) && (
            <button
              type="button"
              onClick={() => onUpdatePrefs?.({ lyricsAutoTranslate: !autoTranslate })}
              title={autoTranslate ? `Translation active (${translateLang.toUpperCase()})` : 'Translate lyrics'}
              aria-label="Toggle lyrics translation"
              className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer m3-transition"
              style={{
                background: autoTranslate ? 'rgba(255,255,255,0.16)' : 'transparent',
                color: autoTranslate ? 'var(--md-primary)' : undefined,
              }}
            >
              <Languages size={15} />
            </button>
          )}

          {currentSong && lyricsData.synced?.length > 0 && (
            <button
              type="button"
              onClick={toggleSelectionMode}
              title={isSelectionActive ? 'Exit line selection' : 'Select lines to copy'}
              aria-label="Select lyrics lines"
              className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer m3-transition"
              style={{
                background: isSelectionActive ? 'var(--md-primary-container)' : 'transparent',
                color: isSelectionActive ? 'var(--md-on-primary-container)' : 'inherit',
              }}
            >
              <CheckSquare size={15} />
            </button>
          )}

          {currentSong && (
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              title="Lyrics menu & offset"
              aria-label="Lyrics actions menu"
              className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer m3-transition"
              style={{
                background: menuOpen || showOffsetEditor ? 'rgba(255,255,255,0.12)' : 'transparent',
              }}
            >
              <MoreVertical size={16} />
            </button>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close lyrics"
              className="p-1.5 rounded-full hover:bg-white/10 cursor-pointer"
            >
              <X size={16} />
            </button>
          )}

          {/* Metrolist LyricsActionsMenuCard popover */}
          {menuOpen && (
            <div
              className="absolute right-0 top-10 w-72 rounded-3xl p-3 shadow-2xl border z-50 space-y-2.5 text-left"
              style={{
                background: 'var(--md-surface-container-high)',
                borderColor: 'var(--md-outline-variant)',
                color: 'var(--md-on-surface)',
              }}
            >
              {/* Top 4 action chips: Edit, Refetch, Sources, Copy */}
              <div className="grid grid-cols-4 gap-1.5">
                <button
                  type="button"
                  onClick={() => { setMenuOpen(false); setShowEditorModal(true); }}
                  className="flex flex-col items-center gap-1 py-2 rounded-2xl text-[11px] font-medium hover:brightness-110 cursor-pointer"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <Edit3 size={14} /> Edit
                </button>
                <button
                  type="button"
                  onClick={handleRefetch}
                  className="flex flex-col items-center gap-1 py-2 rounded-2xl text-[11px] font-medium hover:brightness-110 cursor-pointer"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <RefreshCw size={14} /> Refetch
                </button>
                <button
                  type="button"
                  onClick={() => { setMenuOpen(false); setShowSourcesModal(true); }}
                  className="flex flex-col items-center gap-1 py-2 rounded-2xl text-[11px] font-medium hover:brightness-110 cursor-pointer"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  <Search size={14} /> Sources
                </button>
                <button
                  type="button"
                  onClick={handleCopyAll}
                  className="flex flex-col items-center gap-1 py-2 rounded-2xl text-[11px] font-medium hover:brightness-110 cursor-pointer"
                  style={{ background: 'var(--md-surface-container)' }}
                >
                  {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy'}
                </button>
              </div>

              <div className="border-t border-white/[0.08] pt-2 space-y-2">
                {lyricsData.synced?.length > 0 && (
                  <button
                    type="button"
                    onClick={() => { setShowOffsetEditor((v) => !v); setMenuOpen(false); }}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-xl hover:bg-white/[0.06] text-xs cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <SlidersHorizontal size={13} style={{ color: 'var(--md-primary)' }} /> Lyrics Offset
                    </span>
                    <span className="font-mono text-[11px] opacity-75">
                      {offsetMs > 0 ? `+${offsetMs}ms` : `${offsetMs}ms`}
                    </span>
                  </button>
                )}

                {/* Word sync animation style */}
                <div className="px-2.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider opacity-60 mb-1 flex items-center gap-1">
                    <Sparkles size={11} /> Animation Style
                  </p>
                  <div className="grid grid-cols-3 gap-1">
                    {['apple', 'glow', 'simple'].map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => onUpdatePrefs?.({ lyricsAnimationStyle: st })}
                        className="py-1 rounded-lg text-[11px] capitalize cursor-pointer font-medium"
                        style={{
                          background: animStyle === st ? 'var(--md-primary)' : 'var(--md-surface-container)',
                          color: animStyle === st ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                        }}
                      >
                        {st}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Text Size + Alignment */}
                <div className="px-2.5 flex items-center justify-between gap-2">
                  <div className="flex gap-1">
                    {['sm', 'md', 'lg', 'xl'].map((sz) => (
                      <button
                        key={sz}
                        type="button"
                        onClick={() => onUpdatePrefs?.({ lyricsTextSize: sz })}
                        className="w-7 h-7 rounded-lg text-[11px] font-bold uppercase cursor-pointer"
                        style={{
                          background: sizeKey === sz ? 'var(--md-primary)' : 'var(--md-surface-container)',
                          color: sizeKey === sz ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                        }}
                      >
                        {sz[0].toUpperCase()}
                      </button>
                    ))}
                  </div>
                  <div className="flex gap-1">
                    <button
                      type="button"
                      onClick={() => onUpdatePrefs?.({ lyricsTextAlign: 'left' })}
                      title="Align Left"
                      className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer"
                      style={{
                        background: textAlign === 'left' ? 'var(--md-primary)' : 'var(--md-surface-container)',
                        color: textAlign === 'left' ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                      }}
                    >
                      <AlignLeft size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdatePrefs?.({ lyricsTextAlign: 'center' })}
                      title="Align Center"
                      className="w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer"
                      style={{
                        background: textAlign === 'center' ? 'var(--md-primary)' : 'var(--md-surface-container)',
                        color: textAlign === 'center' ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
                      }}
                    >
                      <AlignCenter size={13} />
                    </button>
                  </div>
                </div>

                {/* Duet & Depth Blur toggles */}
                <div className="px-2.5 pt-1 space-y-1.5 text-xs">
                  <button
                    type="button"
                    onClick={() => onUpdatePrefs?.({ lyricsDuetAlign: !duetAlign })}
                    className="w-full flex items-center justify-between py-1 cursor-pointer"
                  >
                    <span className="flex items-center gap-2"><Users size={13} /> Duet Alignment</span>
                    <span className="text-[11px] font-semibold" style={{ color: duetAlign ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }}>
                      {duetAlign ? 'On' : 'Off'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdatePrefs?.({ lyricsBlurInactive: !blurInactive })}
                    className="w-full flex items-center justify-between py-1 cursor-pointer"
                  >
                    <span className="flex items-center gap-2"><Eye size={13} /> Depth Focus Blur</span>
                    <span className="text-[11px] font-semibold" style={{ color: blurInactive ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }}>
                      {blurInactive ? 'On' : 'Off'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onUpdatePrefs?.({ lyricsShowMiniCaption: prefs.lyricsShowMiniCaption === false })}
                    className="w-full flex items-center justify-between py-1 cursor-pointer"
                  >
                    <span className="flex items-center gap-2"><Music size={13} /> Miniplayer Caption</span>
                    <span className="text-[11px] font-semibold" style={{ color: prefs.lyricsShowMiniCaption !== false ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }}>
                      {prefs.lyricsShowMiniCaption !== false ? 'On' : 'Off'}
                    </span>
                  </button>
                  <div className="pt-1.5 mt-1 border-t border-white/[0.08] flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onUpdatePrefs?.({ lyricsAutoTranslate: !autoTranslate })}
                      className="flex items-center gap-2 py-1 cursor-pointer"
                    >
                      <Languages size={13} /> Translate
                    </button>
                    <select
                      aria-label="Translation language"
                      value={translateLang}
                      onChange={(e) => onUpdatePrefs?.({ lyricsTranslateLang: e.target.value, lyricsAutoTranslate: true })}
                      className="px-2 py-1 rounded-lg text-[11px] border outline-none cursor-pointer"
                      style={{
                        background: 'var(--md-surface-container)',
                        borderColor: 'var(--md-outline-variant)',
                        color: 'var(--md-on-surface)',
                      }}
                    >
                      {TRANSLATION_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>{l.label}</option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Inline Lyrics Offset Editor matching Metrolist LyricsOffsetEditor */}
      {showOffsetEditor && lyricsData.synced?.length > 0 && (
        <div
          className="px-4 py-2.5 border-b border-white/[0.08] flex flex-col gap-2 shrink-0"
          style={{ background: immersive ? 'rgba(0,0,0,0.35)' : 'var(--md-surface-container)' }}
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold">Timing Offset</span>
            <div className="flex items-center gap-1.5">
              {offsetMs !== 0 && (
                <button
                  type="button"
                  onClick={() => handleOffsetChange(0)}
                  className="p-1 rounded-full hover:bg-white/10 cursor-pointer"
                  title="Reset offset"
                >
                  <RotateCcw size={13} />
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowOffsetEditor(false)}
                className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold cursor-pointer"
                style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
              >
                Done
              </button>
            </div>
          </div>
          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => handleOffsetChange(offsetMs - 500)}
              className="px-2 py-1 rounded-lg text-[11px] font-mono bg-white/[0.08] hover:bg-white/[0.15] cursor-pointer"
            >
              -0.5s
            </button>
            <button
              type="button"
              onClick={() => handleOffsetChange(offsetMs - 50)}
              className="px-2.5 py-1 rounded-lg text-xs font-mono bg-white/[0.1] hover:bg-white/[0.18] cursor-pointer"
            >
              -50ms
            </button>
            <span className="font-mono text-xs font-bold min-w-[68px] text-center">
              {offsetMs === 0 ? 'In sync' : offsetMs > 0 ? `+${offsetMs}ms` : `${offsetMs}ms`}
            </span>
            <button
              type="button"
              onClick={() => handleOffsetChange(offsetMs + 50)}
              className="px-2.5 py-1 rounded-lg text-xs font-mono bg-white/[0.1] hover:bg-white/[0.18] cursor-pointer"
            >
              +50ms
            </button>
            <button
              type="button"
              onClick={() => handleOffsetChange(offsetMs + 500)}
              className="px-2 py-1 rounded-lg text-[11px] font-mono bg-white/[0.08] hover:bg-white/[0.15] cursor-pointer"
            >
              +0.5s
            </button>
          </div>
        </div>
      )}

      {/* Scrollable Lyrics Viewport with top/bottom smooth edge mask */}
      <div
        ref={scrollRef}
        onWheel={handleUserScrollIntent}
        onTouchMove={handleUserScrollIntent}
        className="flex-1 overflow-y-auto px-5 py-24 relative scrollbar-none"
        style={{
          maskImage: 'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
          WebkitMaskImage: 'linear-gradient(to bottom, transparent 0%, black 12%, black 88%, transparent 100%)',
        }}
      >
        {!currentSong ? (
          <div className="h-full flex flex-col items-center justify-center gap-2 text-xs opacity-60">
            <Mic2 size={24} />
            <p>Play a song to view lyrics</p>
          </div>
        ) : loading ? (
          <div className="space-y-4 py-8 px-1">
            {[72, 88, 60, 82, 54].map((w, i) => (
              <div
                key={i}
                className="h-5 rounded-full animate-pulse"
                style={{ width: `${w}%`, background: immersive ? 'rgba(255,255,255,0.12)' : 'var(--md-surface-container-highest)' }}
              />
            ))}
          </div>
        ) : lyricsData.synced?.length > 0 ? (
          <div className="space-y-2.5 pb-20">
            {gapBeforeIdx === 0 && <GapDotsIndicator visible={showGapDots} progress={gapProgress} />}

            {lyricsData.synced.map((line, idx) => {
              const isActive = activeSet.has(idx);
              const isSelected = isSelectionActive && selectedIndices.has(idx);
              const dist = primaryIdx >= 0 ? Math.abs(idx - primaryIdx) : 99;
              const distantBlur = blurInactive && !isSelectionActive && !isActive && autoScroll && dist >= 2 ? (dist >= 4 ? 'blur-[1.1px]' : 'blur-[0.45px]') : '';
              const alignCls = getLineAlign(line, idx);
              const renderWords = renderedWordsByLine[idx];
              const depthScale = isSelectionActive ? 1 : isActive ? 1.03 : dist === 1 ? 0.975 : dist === 2 ? 0.945 : 0.915;
              const depthOpacity = isSelectionActive
                ? (isSelected ? 1 : 0.65)
                : isActive
                  ? 1
                  : dist === 1
                    ? 0.44
                    : dist === 2
                      ? 0.30
                      : 0.22;
              const staggerMs = !isActive && autoScroll && !isSelectionActive ? Math.min(180, dist * 32) : 0;

              return (
                <div key={`${line.timeSec}-${idx}`}>
                  {gapBeforeIdx === idx && idx > 0 && (
                    <GapDotsIndicator visible={showGapDots} progress={gapProgress} />
                  )}
                  <div
                    ref={(el) => { lineRefs.current[idx] = el; }}
                    role="button"
                    tabIndex={0}
                    onClick={(e) => {
                      const browserSel = window.getSelection()?.toString()?.trim();
                      if (browserSel) return;
                      if (isSelectionActive || e.shiftKey) {
                        toggleSelectLine(idx);
                        return;
                      }
                      setAutoScroll(true);
                      onSeek?.(Math.max(0, line.timeSec - offsetMs / 1000));
                    }}
                    onContextMenu={(e) => {
                      const browserSel = window.getSelection()?.toString()?.trim();
                      if (browserSel) return; // let native Copy menu appear for highlighted text
                      e.preventDefault();
                      toggleSelectLine(idx);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        if (isSelectionActive) toggleSelectLine(idx);
                        else {
                          setAutoScroll(true);
                          onSeek?.(Math.max(0, line.timeSec - offsetMs / 1000));
                        }
                      }
                    }}
                    className={`group relative flex items-start gap-2.5 rounded-2xl px-3.5 py-2.5 -mx-1 hover:blur-none ${
                      isSelected ? 'ring-1 ring-[var(--md-primary)]' : 'hover:bg-white/[0.04]'
                    } ${distantBlur}`}
                    style={{
                      background: isSelected
                        ? 'color-mix(in srgb, var(--md-primary-container) 55%, transparent)'
                        : isActive && !isSelectionActive
                          ? activeCardBg
                          : undefined,
                      transition: 'background-color 520ms cubic-bezier(0.22, 1, 0.36, 1), filter 520ms ease',
                    }}
                  >
                    {isSelectionActive && (
                      <span className="pt-1 shrink-0 cursor-pointer" style={{ color: isSelected ? 'var(--md-primary)' : 'var(--md-on-surface-variant)' }}>
                        {isSelected ? <CheckSquare size={16} /> : <Square size={16} />}
                      </span>
                    )}

                    <div
                      className={`lyrics-selectable select-text cursor-text flex-1 min-w-0 font-bold ${alignCls} ${
                        isActive ? sizePreset.active : sizePreset.inactive
                      }`}
                      style={{
                        color: activeColor,
                        opacity: depthOpacity,
                        transform: `scale(${depthScale})`,
                        transformOrigin: alignCls.includes('text-center')
                          ? 'center center'
                          : alignCls.includes('text-right')
                            ? 'right center'
                            : 'left center',
                        transitionProperty: 'transform, opacity, color, filter',
                        transitionDuration: '600ms',
                        transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
                        transitionDelay: `${staggerMs}ms`,
                        willChange: isActive || dist <= 2 ? 'transform, opacity' : undefined,
                      }}
                    >
                      {renderWords?.length ? (
                        <WordKaraokeText
                          words={renderWords}
                          isActiveLine={isActive && !isSelectionActive}
                          animationStyle={animStyle}
                          activeColor={activeColor}
                          inactiveColor={inactiveWordColor}
                          subscribeFrame={subscribeFrame}
                          getEffectiveTime={getEffectiveTime}
                        />
                      ) : (
                        <span>{line.text}</span>
                      )}

                      {line.backgroundText && (
                        <span
                          className="block text-[0.76em] font-medium italic mt-0.5"
                          style={{ opacity: isActive ? 0.8 : 0.65 }}
                        >
                          ({line.backgroundText})
                        </span>
                      )}

                      {autoTranslate && activeTranslated[idx] && activeTranslated[idx].trim().toLowerCase() !== String(line.text || '').trim().toLowerCase() && (
                        <span
                          className="block text-[0.68em] font-normal mt-1 leading-snug tracking-normal"
                          style={{ opacity: isActive ? 0.84 : 0.56 }}
                        >
                          {activeTranslated[idx]}
                        </span>
                      )}
                    </div>

                    {!isSelectionActive && (
                      <button
                        type="button"
                        aria-label="Copy line"
                        title="Copy this line (or drag text / right-click to multi-select)"
                        onClick={(e) => {
                          e.stopPropagation();
                          writeClipboard(line.backgroundText ? `${line.text}\n(${line.backgroundText})` : line.text, 'Copied line');
                        }}
                        className="opacity-0 group-hover:opacity-80 hover:!opacity-100 p-1 rounded-lg hover:bg-white/10 shrink-0 mt-1 transition-opacity cursor-pointer"
                      >
                        <Copy size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}

            {/* Songwriters & Provider Attribution */}
            {(lyricsData.songwriters?.length > 0 || lyricsData.source) && (
              <div className={`pt-8 pb-4 space-y-1 text-[11px] opacity-60 lyrics-selectable select-text cursor-text ${textAlign === 'center' ? 'text-center' : 'text-left'}`}>
                {lyricsData.songwriters?.length > 0 && (
                  <p>Written by: {lyricsData.songwriters.join(', ')}</p>
                )}
                {lyricsData.source && (
                  <p>Lyrics provided by {lyricsData.source}</p>
                )}
              </div>
            )}
          </div>
        ) : lyricsData.plain ? (
          <div className={`pb-12 ${textAlign === 'center' ? 'text-center' : 'text-left'}`}>
            {autoTranslate && activeTranslated.length > 0 ? (
              <div className={`lyrics-selectable select-text cursor-text space-y-2 leading-relaxed ${sizePreset.plain}`}>
                {lyricsData.plain.split('\n').map((lineText, idx) => {
                  const sub = activeTranslated[idx];
                  const showSub = sub && sub.trim().toLowerCase() !== lineText.trim().toLowerCase();
                  return (
                    <div key={idx} className={lineText.trim() ? '' : 'h-3'}>
                      <p className="opacity-85">{lineText}</p>
                      {showSub && <p className="text-[0.86em] opacity-60">{sub}</p>}
                    </div>
                  );
                })}
              </div>
            ) : (
              <pre className={`lyrics-selectable select-text cursor-text whitespace-pre-wrap font-sans leading-relaxed opacity-85 ${sizePreset.plain}`}>
                {lyricsData.plain}
              </pre>
            )}
            {lyricsData.source && (
              <p className="pt-6 text-[11px] opacity-60 lyrics-selectable select-text">Lyrics provided by {lyricsData.source}</p>
            )}
          </div>
        ) : (
          <div className="h-full flex flex-col items-center justify-center gap-3 text-center py-12">
            <p className="text-xs opacity-60">No lyrics found automatically</p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowSourcesModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer"
                style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
              >
                <Search size={13} /> Search Sources
              </button>
              <button
                type="button"
                onClick={() => setShowEditorModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer bg-white/10 hover:bg-white/15"
              >
                <Edit3 size={13} /> Add / Import LRC
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Floating Copy Feedback Toast */}
      {copyToast && (
        <div
          className="absolute top-14 left-1/2 -translate-x-1/2 z-30 px-3.5 py-1.5 rounded-full text-xs font-semibold shadow-xl flex items-center gap-1.5 pointer-events-none"
          style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
        >
          <Check size={13} /> {copyToast}
        </div>
      )}

      {/* Floating Metrolist Selection Bar when lines are being picked */}
      {isSelectionActive && (
        <div className="px-3 pb-3 pt-1 shrink-0 z-20">
          <div
            className="w-full rounded-2xl px-3.5 py-2.5 border shadow-2xl flex items-center justify-between gap-2"
            style={{
              background: 'var(--md-surface-container-high)',
              borderColor: 'var(--md-outline-variant)',
              color: 'var(--md-on-surface)',
            }}
          >
            <span className="text-xs font-semibold truncate">
              {selectedIndices.size > 0 ? `${selectedIndices.size} selected` : 'Click lines to select'}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={selectedIndices.size === 0}
                onClick={() => {
                  writeClipboard(getSelectedText(false), `Copied ${selectedIndices.size} line${selectedIndices.size > 1 ? 's' : ''}`);
                  clearSelection();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                <Copy size={12} /> Copy
              </button>
              <button
                type="button"
                disabled={selectedIndices.size === 0}
                onClick={() => {
                  writeClipboard(getSelectedText(true), 'Copied lyric quote');
                  clearSelection();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                style={{ background: 'var(--md-secondary-container)', color: 'var(--md-on-secondary-container)' }}
              >
                <Quote size={12} /> Quote
              </button>
              <button
                type="button"
                onClick={clearSelection}
                className="px-2 py-1 rounded-full text-[11px] font-medium hover:bg-white/10 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Metrolist 'Sync' Pill when manually scrolled away */}
      {!autoScroll && !isSelectionActive && lyricsData.synced?.length > 0 && (
        <div className="absolute bottom-5 inset-x-0 flex justify-center pointer-events-none z-20">
          <button
            type="button"
            onClick={() => setAutoScroll(true)}
            className="pointer-events-auto inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-semibold shadow-xl cursor-pointer hover:brightness-110 m3-transition"
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <RefreshCw size={13} /> Sync
          </button>
        </div>
      )}

      {showSourcesModal && (
        <LyricsSourcesModal
          onClose={() => setShowSourcesModal(false)}
          songId={songId}
          videoId={currentSong?.videoId || null}
          initialTitle={songTitle}
          initialArtist={cleanDisplayArtist(songArtist)}
          album={songAlbum}
          duration={songDuration}
          onApplyResult={(saved) => publishSessionLyrics(targetKey, saved)}
        />
      )}

      {showEditorModal && (
        <LyricsEditorModal
          onClose={() => setShowEditorModal(false)}
          songId={songId}
          songTitle={songTitle}
          songArtist={cleanDisplayArtist(songArtist)}
          initialText={lyricsData.rawPayload || lyricsData.plain || ''}
          onSaved={(saved) => publishSessionLyrics(targetKey, saved)}
        />
      )}
    </div>
  );
}

export function ActiveLyricsCaption({
  visible = true,
  showVisual = true,
  currentSong,
  duration = 0,
  isPlaying = false,
  playbackRate = 1,
  animationStyle = 'apple',
  isLightTheme = false,
  subscribeTime,
  getCurrentTime,
  onOpenLyrics,
  onActiveLyricChange,
}) {
  const songId = currentSong?.videoId || currentSong?.id || '';
  const songTitle = currentSong?.title || '';
  const targetKey = songId || songTitle;

  const [lyricsState, setLyricsState] = useState(() => {
    const cached = targetKey ? sessionLyricsCache.get(targetKey) : null;
    return cached
      ? { key: targetKey, lines: cached.synced || [], offsetMs: Number(cached.offsetMs) || 0 }
      : { key: '', lines: [], offsetMs: 0 };
  });
  const [captionState, setCaptionState] = useState({ key: '', idx: -1 });
  const lastAudioRef = useRef({ baseTime: 0, atMs: 0 });
  const prevIdxRef = useRef(-2);
  const effectiveTimeRef = useRef(0);
  const frameListenersRef = useRef(new Set());
  const syncClockRef = useRef({ key: '', lastWallMs: 0, smoothed: 0, lastRaw: 0, stallFrames: 0, initialized: false });
  const songMetaRef = useRef({
    songId,
    videoId: currentSong?.videoId || null,
    title: songTitle,
    artist: currentSong?.artist || '',
    album: currentSong?.album || '',
    duration: duration || currentSong?.duration || 0,
  });

  useEffect(() => {
    songMetaRef.current = {
      songId,
      videoId: currentSong?.videoId || null,
      title: songTitle,
      artist: currentSong?.artist || '',
      album: currentSong?.album || '',
      duration: duration || currentSong?.duration || 0,
    };
  }, [songId, currentSong?.videoId, songTitle, currentSong?.artist, currentSong?.album, currentSong?.duration, duration]);

  useEffect(() => {
    const onPublish = (k, payload) => {
      if (k === targetKey) {
        setLyricsState({
          key: k,
          lines: Array.isArray(payload?.synced) ? payload.synced : [],
          offsetMs: Number(payload?.offsetMs) || 0,
        });
      }
    };
    sessionLyricsListeners.add(onPublish);
    return () => sessionLyricsListeners.delete(onPublish);
  }, [targetKey]);

  useEffect(() => {
    if (!visible || !targetKey || !isElectron || !window.api?.lyrics?.get) return;
    if (sessionLyricsCache.has(targetKey)) return;
    let cancelled = false;
    const meta = songMetaRef.current;
    window.api.lyrics
      .get({
        songId: meta.songId,
        videoId: meta.videoId,
        title: meta.title,
        artist: meta.artist,
        album: meta.album,
        duration: meta.duration,
      })
      .then((res) => {
        if (cancelled) return;
        const safe = res || EMPTY_LYRICS;
        publishSessionLyrics(targetKey, safe);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [visible, targetKey]);

  const cachedLines = targetKey ? sessionLyricsCache.get(targetKey) : null;
  const activeLines = useMemo(
    () => (lyricsState.key === targetKey ? lyricsState.lines : (cachedLines?.synced || [])),
    [lyricsState, cachedLines, targetKey]
  );
  const activeOffsetMs = lyricsState.key === targetKey
    ? lyricsState.offsetMs
    : (Number(cachedLines?.offsetMs) || 0);

  const subscribeFrame = useCallback((fn) => {
    frameListenersRef.current.add(fn);
    return () => frameListenersRef.current.delete(fn);
  }, []);
  const getEffectiveTime = useCallback(() => effectiveTimeRef.current, []);

  useEffect(() => {
    if (!visible || !subscribeTime) return;
    return subscribeTime((t) => {
      lastAudioRef.current = { baseTime: t, atMs: performance.now() };
      if ((document.hidden || !showVisual) && activeLines.length > 0) {
        const eff = Math.max(0, t + activeOffsetMs / 1000);
        let foundIdx = -1;
        for (let i = 0; i < activeLines.length; i++) {
          if (activeLines[i].timeSec <= eff + 0.05) {
            const end = activeLines[i].endSec ?? (activeLines[i + 1] ? activeLines[i + 1].timeSec : activeLines[i].timeSec + 4);
            if (eff < end || !activeLines[i + 1]) foundIdx = i;
            else if (activeLines[i + 1].timeSec - end <= 5) foundIdx = i;
            else foundIdx = -1;
          } else {
            break;
          }
        }
        if (foundIdx !== prevIdxRef.current) {
          prevIdxRef.current = foundIdx;
          setCaptionState({ key: targetKey, idx: foundIdx });
        }
      }
    });
  }, [visible, showVisual, subscribeTime, activeLines, activeOffsetMs, targetKey]);

  useEffect(() => {
    if (!visible || !activeLines.length) {
      prevIdxRef.current = -2;
      return;
    }
    prevIdxRef.current = -2;
    const rate = playbackRate || 1;
    const clk = syncClockRef.current;
    if (clk.key !== targetKey) {
      clk.key = targetKey;
      clk.initialized = false;
      clk.stallFrames = 0;
    }

    const readSec = () => {
      if (getCurrentTime) return Number(getCurrentTime()) || 0;
      const s = lastAudioRef.current;
      return s.atMs > 0
        ? s.baseTime + (isPlaying ? Math.min(0.6, Math.max(0, ((performance.now() - s.atMs) / 1000) * rate)) : 0)
        : 0;
    };

    const syncCaptionAtFrame = (nowMs, playingTick) => {
      const raw = readSec();
      const dtWall = clk.lastWallMs > 0 ? Math.min(0.05, Math.max(0.0005, (nowMs - clk.lastWallMs) / 1000)) : 0.016;
      clk.lastWallMs = nowMs;

      if (!playingTick) {
        clk.smoothed = raw;
        clk.lastRaw = raw;
        clk.stallFrames = 0;
        clk.initialized = true;
      } else {
        const predicted = clk.smoothed + dtWall * rate;
        if (!clk.initialized || raw < clk.lastRaw - 0.06 || Math.abs(raw - predicted) > 0.09) {
          clk.smoothed = raw;
          clk.stallFrames = 0;
          clk.initialized = true;
        } else if (raw === clk.lastRaw && clk.stallFrames < 6) {
          clk.stallFrames += 1;
          clk.smoothed = predicted;
        } else {
          clk.stallFrames = 0;
          const blended = predicted + 0.35 * (raw - predicted);
          clk.smoothed = Math.max(clk.smoothed, blended);
        }
        clk.lastRaw = raw;
      }

      const eff = Math.max(0, clk.smoothed + (playingTick ? 0.018 * rate : 0) + activeOffsetMs / 1000);
      effectiveTimeRef.current = eff;
      for (const fn of frameListenersRef.current) fn(eff);

      let foundIdx = -1;
      for (let i = 0; i < activeLines.length; i++) {
        if (activeLines[i].timeSec <= eff + 0.05) {
          const end = activeLines[i].endSec ?? (activeLines[i + 1] ? activeLines[i + 1].timeSec : activeLines[i].timeSec + 4);
          if (eff < end || !activeLines[i + 1]) foundIdx = i;
          else if (activeLines[i + 1].timeSec - end <= 5) foundIdx = i;
          else foundIdx = -1;
        } else {
          break;
        }
      }
      if (foundIdx !== prevIdxRef.current) {
        prevIdxRef.current = foundIdx;
        setCaptionState({ key: targetKey, idx: foundIdx });
      }
    };

    syncCaptionAtFrame(performance.now(), false);
    if (!isPlaying) return;
    let raf = 0;
    const step = (nowMs) => {
      if (!document.hidden) syncCaptionAtFrame(nowMs, true);
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [visible, isPlaying, playbackRate, activeLines, activeOffsetMs, getCurrentTime, targetKey]);

  const activeIdx = captionState.key === targetKey ? captionState.idx : -1;
  const activeLine = activeIdx >= 0 && activeIdx < activeLines.length ? activeLines[activeIdx] : null;

  useEffect(() => {
    if (!onActiveLyricChange) return;
    onActiveLyricChange(visible && activeLine?.text ? activeLine.text : '');
  }, [visible, activeLine?.text, targetKey, onActiveLyricChange]);

  if (!visible || !showVisual || !activeLine?.text) return null;

  const hasWords = Array.isArray(activeLine.words) && activeLine.words.length > 0;
  const activeColor = isLightTheme ? '#111118' : '#ffffff';
  const inactiveWordColor = isLightTheme ? 'rgba(17, 17, 24, 0.36)' : 'rgba(255, 255, 255, 0.38)';

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center px-4 z-30">
      <button
        type="button"
        onClick={onOpenLyrics}
        title="Open full synced lyrics"
        className="pointer-events-auto max-w-[min(42rem,calc(100%-1rem))] px-5 py-2 rounded-full text-[14.5px] sm:text-[15.5px] font-bold tracking-[-0.01em] border backdrop-blur-md cursor-pointer m3-transition hover:scale-[1.015] hover:brightness-110 active:scale-[0.99] flex items-center gap-2.5 overflow-hidden"
        style={{
          background: 'color-mix(in srgb, var(--md-primary-container) 32%, color-mix(in srgb, var(--md-surface-container-high) 92%, transparent))',
          borderColor: 'color-mix(in srgb, var(--md-primary) 42%, var(--md-outline-variant))',
          boxShadow: '0 10px 28px -4px rgba(0, 0, 0, 0.65), 0 0 18px rgba(var(--md-primary-rgb), 0.24)',
          color: activeColor,
        }}
      >
        <Mic2
          size={14}
          className="shrink-0"
          style={{
            color: 'var(--md-primary)',
            filter: 'drop-shadow(0 0 6px rgba(var(--md-primary-rgb), 0.7))',
          }}
        />
        <span key={`${targetKey}-${activeIdx}`} className="leading-snug truncate animate-mini-lyric-pop">
          {hasWords ? (
            <WordKaraokeText
              words={activeLine.words}
              isActiveLine={true}
              animationStyle={animationStyle}
              activeColor={activeColor}
              inactiveColor={inactiveWordColor}
              subscribeFrame={subscribeFrame}
              getEffectiveTime={getEffectiveTime}
            />
          ) : (
            activeLine.text
          )}
        </span>
      </button>
    </div>
  );
}
