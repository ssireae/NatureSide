import QueueWindow from './QueueWindow';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown, Play, Pause, SkipBack, SkipForward, Shuffle, Repeat,
  Download, Check, Mic2, ListMusic, Volume2, VolumeX, Loader2, Sparkles, Moon,
  Heart, ListPlus, Radio,
} from 'lucide-react';
import LyricsPanel from './LyricsPanel';

function getMiniArtworkRect() {
  if (typeof document !== 'undefined') {
    const el = document.querySelector('[data-mini-artwork="true"]');
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return r;
    }
  }
  const h = typeof window !== 'undefined' ? window.innerHeight : 800;
  return { left: 24, top: h - 60, width: 48, height: 48 };
}

function fmt(s) {
  if (!s || isNaN(s)) return '0:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

export default function NowPlayingOverlay({
  open,
  closing = false,
  onClose,
  onExited,
  currentSong,
  queue = [],
  currentIndex = -1,
  isPlaying,
  isLoadingStream,
  duration,
  volume,
  playbackRate,
  isShuffle,
  isLoop,
  backgroundStyle = 'gradient',
  onChangeBackgroundStyle,
  sleepEndAt,
  sleepRemainingSec,
  onStartSleepTimer,
  onCancelSleepTimer,
  subscribeTime,
  getCurrentTime,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onVolumeChange,
  onSpeedChange,
  onToggleShuffle,
  onToggleLoop,
  onSelectQueueTrack,
  onDownloadCurrent,
  isCurrentDownloaded,
  isCurrentDownloading,
  isLiked = false,
  onToggleLike,
  onAddToPlaylist,
  onStartSongRadio,
  onArtistClick,
  prefs,
  onUpdatePrefs,
}) {
  const [time, setTime] = useState(0);
  const [rightTab, setRightTab] = useState('lyrics'); // 'lyrics' | 'queue'
  const [compactPanelState, setCompactPanel] = useState(null); // null | 'lyrics' | 'queue' for < lg viewports
  const compactPanel = closing ? null : compactPanelState;
  const [radioBusy, setRadioBusy] = useState(false);
  const [radioNotice, setRadioNotice] = useState('');
  const backdropShellRef = useRef(null);
  const chromeTopRef = useRef(null);
  const metaControlsRef = useRef(null);
  const rightPanelRef = useRef(null);
  const artworkFlipRef = useRef(null);
  const hasEnteredRef = useRef(false);
  const activeAnimsRef = useRef([]);

  useEffect(() => {
    if ((!open && !closing) || !subscribeTime) return;
    return subscribeTime((t) => {
      setTime(t);
    });
  }, [open, closing, subscribeTime]);

  // Synchronized Hero FLIP zoom from/to the miniplayer song artwork icon
  useLayoutEffect(() => {
    if (!open && !closing) return undefined;
    const artEl = artworkFlipRef.current;
    const shellEl = backdropShellRef.current;
    if (!artEl || !shellEl) return undefined;

    for (const a of activeAnimsRef.current) {
      try { a.cancel(); } catch { /* ignore */ }
    }
    activeAnimsRef.current = [];

    const reduced = typeof window !== 'undefined'
      && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const durOpen = reduced ? 1 : 400;
    const durClose = reduced ? 1 : 340;
    const easeOpen = 'cubic-bezier(0.22, 1, 0.36, 1)';
    const easeClose = 'cubic-bezier(0.32, 0.08, 0.24, 1)';

    const mini = getMiniArtworkRect();
    const miniCx = mini.left + mini.width / 2;
    const miniCy = mini.top + mini.height / 2;
    const bigRect = artEl.getBoundingClientRect();
    const bigCx = bigRect.left + bigRect.width / 2;
    const bigCy = bigRect.top + bigRect.height / 2;
    const dx = bigRect.width > 0 ? miniCx - bigCx : 0;
    const dy = bigRect.height > 0 ? miniCy - bigCy : 0;
    const scale = bigRect.width > 0 ? Math.max(0.08, mini.width / bigRect.width) : 0.2;
    const collapsedRadius = `${Math.round(12 / scale)}px`;

    const fadeTargets = [chromeTopRef.current, metaControlsRef.current, rightPanelRef.current].filter(Boolean);

    if (closing) {
      hasEnteredRef.current = false;
      shellEl.style.transformOrigin = `${miniCx}px ${miniCy}px`;
      const shellAnim = shellEl.animate(
        [
          { opacity: 1, transform: 'scale(1)' },
          { opacity: 0.4, transform: 'scale(0.95)', offset: 0.65 },
          { opacity: 0, transform: 'scale(0.86)' },
        ],
        { duration: durClose, easing: easeClose, fill: 'forwards' }
      );
      activeAnimsRef.current.push(shellAnim);

      for (const node of fadeTargets) {
        activeAnimsRef.current.push(
          node.animate(
            [
              { opacity: 1, transform: 'translate3d(0, 0, 0)' },
              { opacity: 0, transform: 'translate3d(0, 14px, 0)' },
            ],
            { duration: Math.round(durClose * 0.58), easing: 'ease-out', fill: 'forwards' }
          )
        );
      }

      const artAnim = artEl.animate(
        [
          { transform: 'translate3d(0px, 0px, 0px) scale(1)', borderRadius: '32px', opacity: 1 },
          { transform: `translate3d(${dx * 0.92}px, ${dy * 0.92}px, 0px) scale(${scale * 1.05})`, borderRadius: collapsedRadius, opacity: 1, offset: 0.86 },
          { transform: `translate3d(${dx}px, ${dy}px, 0px) scale(${scale})`, borderRadius: collapsedRadius, opacity: 0.25 },
        ],
        { duration: durClose, easing: easeClose, fill: 'forwards' }
      );
      activeAnimsRef.current.push(artAnim);
      artAnim.onfinish = () => {
        onExited?.();
      };
    } else if (open && !hasEnteredRef.current) {
      hasEnteredRef.current = true;
      shellEl.style.transformOrigin = `${miniCx}px ${miniCy}px`;
      activeAnimsRef.current.push(
        shellEl.animate(
          [
            { opacity: 0, transform: 'scale(0.88)' },
            { opacity: 1, transform: 'scale(1)' },
          ],
          { duration: durOpen, easing: easeOpen, fill: 'both' }
        )
      );

      for (const node of fadeTargets) {
        activeAnimsRef.current.push(
          node.animate(
            [
              { opacity: 0, transform: 'translate3d(0, 18px, 0)' },
              { opacity: 0, transform: 'translate3d(0, 18px, 0)', offset: 0.22 },
              { opacity: 1, transform: 'translate3d(0, 0, 0)' },
            ],
            { duration: durOpen + 40, easing: easeOpen, fill: 'both' }
          )
        );
      }

      activeAnimsRef.current.push(
        artEl.animate(
          [
            { transform: `translate3d(${dx}px, ${dy}px, 0px) scale(${scale})`, borderRadius: collapsedRadius, opacity: 0.85 },
            { transform: 'translate3d(0px, 0px, 0px) scale(1)', borderRadius: '32px', opacity: 1 },
          ],
          { duration: durOpen, easing: easeOpen, fill: 'both' }
        )
      );
    }

    return undefined;
  }, [open, closing, onExited]);

  if ((!open && !closing) || !currentSong) return null;

  const art = currentSong.albumArtLarge || currentSong.thumbnailLarge || currentSong.albumArt || currentSong.thumbnail;
  const pct = duration > 0 ? Math.min(100, (time / duration) * 100) : 0;
  const isSolid = backgroundStyle === 'solid';

  const bgStyles = ['gradient', 'animated_gradient', 'blurred_artwork', 'solid'];
  const cycleBgStyle = () => {
    const idx = bgStyles.indexOf(backgroundStyle);
    onChangeBackgroundStyle?.(bgStyles[(idx + 1) % bgStyles.length]);
  };

  const handleRadioMixClick = async () => {
    if (!onStartSongRadio || radioBusy) return;
    setRadioBusy(true);
    try {
      const res = await onStartSongRadio(currentSong);
      if (res?.count > 0) {
        setRadioNotice(`${res.count} mixed`);
        setTimeout(() => setRadioNotice(''), 2200);
      }
    } finally {
      setRadioBusy(false);
    }
  };

  return (
    <div
      data-testid="now-playing-overlay"
      className={`fixed inset-0 z-50 flex flex-col overflow-hidden select-none ${closing ? 'pointer-events-none' : ''}`}
      style={{
        color: isSolid ? 'var(--md-on-surface)' : '#f8fafc',
      }}
    >
      {/* Background Backdrop Layer (animates opacity/zoom separately so Hero artwork flies cleanly above it) */}
      <div
        ref={backdropShellRef}
        aria-hidden="true"
        className="absolute inset-0 overflow-hidden pointer-events-none"
        style={{
          background: isSolid ? 'var(--md-surface-container)' : '#09090d',
          willChange: 'transform, opacity',
        }}
      >
        {/* Metrolist FullscreenBackdropLayer */}
        {!isSolid && (backgroundStyle === 'gradient' || backgroundStyle === 'animated_gradient') && (
          <div
            className={`absolute inset-0 pointer-events-none ${backgroundStyle === 'animated_gradient' && isPlaying ? 'animate-metro-gradient' : ''}`}
            style={{
              background: `radial-gradient(circle at 24% 28%, var(--md-grad-1), transparent 58%), radial-gradient(circle at 78% 72%, var(--md-grad-2), transparent 62%), linear-gradient(155deg, var(--md-grad-1) 0%, var(--md-grad-2) 52%, var(--md-grad-3) 100%)`,
            }}
          />
        )}

        {!isSolid && backgroundStyle === 'blurred_artwork' && art && (
          <>
            <img
              src={art}
              alt=""
              className="absolute inset-0 w-full h-full object-cover blur-[72px] saturate-150 scale-125 pointer-events-none"
            />
            <div className="absolute inset-0 bg-black/55 pointer-events-none" />
          </>
        )}
      </div>

      {/* Top Header */}
      <div ref={chromeTopRef} className="relative z-10 flex items-center justify-between px-6 py-4 ns-drag-region">
        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white/[0.1] hover:bg-white/[0.18] text-xs font-semibold cursor-pointer m3-transition"
        >
          <ChevronDown size={16} /> Collapse
        </button>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={cycleBgStyle}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.1] hover:bg-white/[0.18] text-xs font-medium cursor-pointer m3-transition capitalize"
            title="Switch player backdrop style"
          >
            <Sparkles size={13} /> {backgroundStyle.replace('_', ' ')}
          </button>

          {sleepEndAt ? (
            <button
              type="button"
              onClick={onCancelSleepTimer}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium tabular-nums cursor-pointer"
              style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
            >
              <Moon size={12} /> {sleepEndAt === 'end_of_track' ? 'End track' : `${Math.ceil(sleepRemainingSec / 60)}m`}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onStartSleepTimer?.(30)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.1] hover:bg-white/[0.18] text-xs font-medium tabular-nums cursor-pointer"
              title="Set 30 min sleep timer"
            >
              <Moon size={13} /> 30m
            </button>
          )}

          <div className="hidden sm:flex items-center gap-1 bg-white/[0.08] p-1 rounded-full ns-no-drag">
            {[0.85, 1, 1.15, 1.25].map((spd) => (
              <button
                key={spd}
                type="button"
                onClick={() => onSpeedChange(spd)}
                className="px-2.5 py-1 rounded-full text-xs font-medium tabular-nums cursor-pointer m3-transition"
                style={{
                  background: playbackRate === spd ? 'var(--md-primary)' : 'transparent',
                  color: playbackRate === spd ? 'var(--md-on-primary)' : 'inherit',
                }}
              >
                {spd}×
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Main Split Content (Metrolist Wide FullscreenLayout) */}
      <div className="relative z-10 flex-1 min-h-0 max-w-6xl w-full mx-auto px-6 md:px-10 pb-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        {/* Left: Artwork (ComponentShapes.AlbumArtShape = 32px) + Controls (or Compact Lyrics/Queue on < lg) */}
        <div className="lg:col-span-6 flex flex-col items-center lg:items-start justify-center max-w-md w-full mx-auto">
          {compactPanel && (
            <div className="lg:hidden w-full h-[500px] rounded-3xl bg-black/45 border border-white/[0.12] overflow-hidden flex flex-col mb-4">
              {compactPanel === 'lyrics' ? (
                <LyricsPanel
                  active={open && compactPanel === 'lyrics'}
                  currentSong={currentSong}
                  duration={duration}
                  isPlaying={isPlaying}
                  playbackRate={playbackRate}
                  subscribeTime={subscribeTime}
                  getCurrentTime={getCurrentTime}
                  onSeek={onSeek}
                  prefs={prefs}
                  onUpdatePrefs={onUpdatePrefs}
                  immersive={!isSolid}
                  headerLeft={(
                    <div className="flex items-center gap-1 bg-white/[0.08] p-1 rounded-full">
                      <button
                        type="button"
                        onClick={() => setCompactPanel(null)}
                        className="px-3 py-1 rounded-full text-xs font-semibold bg-white/[0.12] cursor-pointer"
                      >
                        Player
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompactPanel('lyrics')}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                        style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                      >
                        <Mic2 size={12} /> Lyrics
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompactPanel('queue')}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                      >
                        <ListMusic size={12} /> Queue
                      </button>
                    </div>
                  )}
                />
              ) : (
                <>
                  <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between shrink-0">
                    <div className="flex items-center gap-1 bg-white/[0.08] p-1 rounded-full">
                      <button
                        type="button"
                        onClick={() => setCompactPanel(null)}
                        className="px-3 py-1 rounded-full text-xs font-semibold bg-white/[0.12] cursor-pointer"
                      >
                        Player
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompactPanel('lyrics')}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                      >
                        <Mic2 size={12} /> Lyrics
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompactPanel('queue')}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-semibold cursor-pointer"
                        style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
                      >
                        <ListMusic size={12} /> Queue ({queue.length})
                      </button>
                    </div>
                  </div>
                  <QueueWindow queue={queue} gap={4} className="flex-1 overflow-y-auto px-4 py-4">
                    {(qItem, qIdx) => {
                      const isCurr = qIdx === currentIndex;
                      const thumb = qItem.albumArt || qItem.thumbnail;
                      return (
                        <button
                          key={`${qItem.id || qItem.videoId || qIdx}-${qIdx}`}
                          type="button"
                          onClick={() => onSelectQueueTrack?.(qItem, qIdx)}
                          className="w-full flex items-center gap-3 p-2 rounded-xl text-left cursor-pointer hover:bg-white/[0.08] m3-transition"
                          style={{ background: isCurr ? 'rgba(255,255,255,0.12)' : 'transparent' }}
                        >
                          <div className="w-10 h-10 rounded-lg overflow-hidden bg-black/30 shrink-0">
                            {thumb && <img src={thumb} alt={qItem.title} className="w-full h-full object-cover" />}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold truncate" style={isCurr ? { color: 'var(--md-primary)' } : undefined}>
                              {qItem.title}
                            </p>
                            <p className="text-[11px] opacity-65 truncate">{qItem.artist}</p>
                          </div>
                        </button>
                      );
                    }}
                  </QueueWindow>
                </>
              )}
            </div>
          )}

          <div
            ref={artworkFlipRef}
            data-testid="hero-artwork"
            className={`${compactPanel ? 'hidden lg:block ' : ''}w-64 h-64 sm:w-80 sm:h-80 rounded-[32px] overflow-hidden shadow-[0_28px_80px_rgba(0,0,0,0.6)] bg-black/30 mb-6`}
            style={{ willChange: 'transform, border-radius, opacity' }}
          >
            <div
              className="w-full h-full transition-transform duration-500"
              style={{ transform: isPlaying ? 'scale(1)' : 'scale(0.95)' }}
            >
              {art ? (
                <img src={art} alt={currentSong.title} className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center opacity-50">No Artwork</div>
              )}
            </div>
          </div>

          <div ref={metaControlsRef} className="w-full">

          <div className="w-full mb-3.5">
            <h2 className="text-2xl sm:text-[26px] font-extrabold tracking-tight truncate">{currentSong.title}</h2>
            {onArtistClick && currentSong.artist ? (
              <button
                type="button"
                onClick={() => onArtistClick(currentSong.artist, currentSong.artistId)}
                className="text-sm opacity-75 hover:opacity-100 hover:underline truncate mt-0.5 block max-w-full text-left cursor-pointer m3-transition"
              >
                {currentSong.artist}
              </button>
            ) : (
              <p className="text-sm opacity-75 truncate mt-0.5">{currentSong.artist || 'Unknown Artist'}</p>
            )}
          </div>

          {/* Quick Track Actions: Like, Playlist, Save, Song Radio + Compact Lyrics/Queue */}
          <div className="w-full flex flex-wrap items-center gap-2 mb-5">
            {onToggleLike && (
              <button
                type="button"
                onClick={() => onToggleLike(currentSong)}
                aria-pressed={Boolean(isLiked)}
                aria-label={isLiked ? 'Unlike song' : 'Like song'}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold border cursor-pointer m3-transition active:scale-95 ${
                  isLiked
                    ? 'bg-rose-500/25 border-rose-400/50 text-rose-200 hover:bg-rose-500/35'
                    : 'bg-white/[0.12] border-transparent hover:bg-white/[0.20]'
                }`}
              >
                <Heart size={14} className={isLiked ? 'text-rose-400' : ''} fill={isLiked ? 'currentColor' : 'none'} />
                <span>{isLiked ? 'Liked' : 'Like'}</span>
              </button>
            )}

            {onAddToPlaylist && (
              <button
                type="button"
                onClick={() => onAddToPlaylist(currentSong)}
                aria-label="Add to or create playlist"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-white/[0.12] hover:bg-white/[0.20] cursor-pointer m3-transition active:scale-95"
              >
                <ListPlus size={14} />
                <span>Playlist</span>
              </button>
            )}

            {!currentSong.fileUrl && (
              <button
                type="button"
                onClick={onDownloadCurrent}
                disabled={isCurrentDownloaded || isCurrentDownloading}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-white/[0.12] hover:bg-white/[0.20] disabled:opacity-65 cursor-pointer m3-transition"
              >
                {isCurrentDownloaded ? <><Check size={14} /> Saved</> : isCurrentDownloading ? <><Loader2 size={14} className="animate-spin" /> Saving</> : <><Download size={14} /> Save</>}
              </button>
            )}

            {onStartSongRadio && (
              <button
                type="button"
                onClick={handleRadioMixClick}
                disabled={radioBusy}
                aria-label="Queue song mix radio"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-white/[0.12] hover:bg-white/[0.20] disabled:opacity-60 cursor-pointer m3-transition active:scale-95"
              >
                {radioBusy ? <Loader2 size={14} className="animate-spin" /> : radioNotice ? <Check size={14} /> : <Radio size={14} />}
                <span>{radioNotice || 'Song Radio'}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setCompactPanel((p) => (p === 'lyrics' ? null : 'lyrics'))}
              className="lg:hidden inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-white/[0.12] hover:bg-white/[0.20] cursor-pointer m3-transition"
              style={compactPanel === 'lyrics' ? { background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' } : undefined}
            >
              <Mic2 size={14} />
              <span>Lyrics</span>
            </button>
            <button
              type="button"
              onClick={() => setCompactPanel((p) => (p === 'queue' ? null : 'queue'))}
              className="lg:hidden inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-semibold bg-white/[0.12] hover:bg-white/[0.20] cursor-pointer m3-transition"
              style={compactPanel === 'queue' ? { background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' } : undefined}
            >
              <ListMusic size={14} />
              <span>Up Next</span>
            </button>
          </div>

          {/* Seek Slider */}
          <div className="w-full mb-6">
            <div className="relative h-4 flex items-center cursor-pointer group">
              <input
                type="range"
                aria-label="Seek timeline"
                min={0}
                max={duration || 1}
                value={time}
                onChange={(e) => onSeek(Number(e.target.value))}
                className="absolute inset-0 opacity-0 cursor-pointer w-full z-20 m-0"
              />
              <div className="w-full h-1.5 bg-white/20 rounded-full relative overflow-hidden">
                <div className="h-full rounded-full" style={{ width: `${pct}%`, background: 'var(--md-primary)' }} />
              </div>
            </div>
            <div className="flex justify-between text-xs font-mono opacity-75 mt-1 tabular-nums">
              <span>{fmt(time)}</span>
              <span>{fmt(duration)}</span>
            </div>
          </div>

          {/* Primary Transport Controls */}
          <div className="w-full flex items-center justify-between gap-4 mb-5">
            <button
              type="button"
              onClick={onToggleShuffle}
              aria-label="Shuffle"
              className="w-10 h-10 rounded-full flex items-center justify-center cursor-pointer m3-transition"
              style={{
                background: isShuffle ? 'var(--md-secondary-container)' : 'transparent',
                color: isShuffle ? 'var(--md-primary)' : 'inherit',
                opacity: isShuffle ? 1 : 0.72,
              }}
            >
              <Shuffle size={19} />
            </button>

            <div className="flex items-center gap-4">
              <button type="button" onClick={onPrev} aria-label="Previous" className="w-12 h-12 rounded-full bg-white/[0.1] hover:bg-white/[0.18] flex items-center justify-center cursor-pointer m3-transition">
                <SkipBack size={22} fill="currentColor" />
              </button>

              <button
                type="button"
                onClick={onTogglePlay}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                className={`w-16 h-16 flex items-center justify-center shadow-2xl cursor-pointer m3-transition hover:brightness-110 active:scale-95 ${
                  isPlaying ? 'rounded-2xl' : 'rounded-full'
                }`}
                style={{ background: 'var(--md-primary-container)', color: 'var(--md-on-primary-container)' }}
              >
                {isLoadingStream ? (
                  <Loader2 size={24} className="animate-spin" />
                ) : isPlaying ? (
                  <Pause size={26} fill="currentColor" />
                ) : (
                  <Play size={26} fill="currentColor" className="ml-1" />
                )}
              </button>

              <button type="button" onClick={onNext} aria-label="Next" className="w-12 h-12 rounded-full bg-white/[0.1] hover:bg-white/[0.18] flex items-center justify-center cursor-pointer m3-transition">
                <SkipForward size={22} fill="currentColor" />
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleLoop}
              aria-label="Repeat"
              className="w-10 h-10 rounded-full flex items-center justify-center cursor-pointer m3-transition"
              style={{
                background: isLoop ? 'var(--md-secondary-container)' : 'transparent',
                color: isLoop ? 'var(--md-primary)' : 'inherit',
                opacity: isLoop ? 1 : 0.72,
              }}
            >
              <Repeat size={19} />
            </button>
          </div>

          {/* Volume */}
          <div className="w-full flex items-center gap-2.5 opacity-85">
            <button type="button" onClick={() => onVolumeChange(volume > 0 ? 0 : 1)} className="cursor-pointer">
              {volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
            </button>
            <input
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.01}
              value={volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              className="flex-1 accent-[var(--md-primary)] cursor-pointer"
            />
          </div>
          </div>
        </div>

        {/* Right: Synchronized Lyrics / Up Next Queue Panel matching Metrolist Wide Fullscreen */}
        <div ref={rightPanelRef} className="hidden lg:flex lg:col-span-6 flex-col h-[540px] rounded-3xl bg-black/40 border border-white/[0.1] overflow-hidden">
          {rightTab === 'lyrics' ? (
            <LyricsPanel
              active={open && rightTab === 'lyrics'}
              currentSong={currentSong}
              duration={duration}
              isPlaying={isPlaying}
              playbackRate={playbackRate}
              subscribeTime={subscribeTime}
              getCurrentTime={getCurrentTime}
              onSeek={onSeek}
              prefs={prefs}
              onUpdatePrefs={onUpdatePrefs}
              immersive={!isSolid}
              headerLeft={(
                <div className="flex items-center gap-1 bg-white/[0.08] p-1 rounded-full">
                  <button
                    type="button"
                    onClick={() => setRightTab('lyrics')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition"
                    style={{
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }}
                  >
                    <Mic2 size={13} /> Lyrics
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightTab('queue')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition"
                  >
                    <ListMusic size={13} /> Up Next ({queue.length})
                  </button>
                </div>
              )}
            />
          ) : (
            <>
              <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between shrink-0">
                <div className="flex items-center gap-1 bg-white/[0.08] p-1 rounded-full">
                  <button
                    type="button"
                    onClick={() => setRightTab('lyrics')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition"
                  >
                    <Mic2 size={13} /> Lyrics
                  </button>
                  <button
                    type="button"
                    onClick={() => setRightTab('queue')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold cursor-pointer m3-transition"
                    style={{
                      background: 'var(--md-primary-container)',
                      color: 'var(--md-on-primary-container)',
                    }}
                  >
                    <ListMusic size={13} /> Up Next ({queue.length})
                  </button>
                </div>
              </div>
              <QueueWindow queue={queue} gap={4} className="flex-1 overflow-y-auto px-6 py-5">
                {(qItem, qIdx) => {
                  const isCurr = qIdx === currentIndex;
                  const thumb = qItem.albumArt || qItem.thumbnail;
                  return (
                    <button
                      key={`${qItem.id || qItem.videoId || qIdx}-${qIdx}`}
                      type="button"
                      onClick={() => onSelectQueueTrack?.(qItem, qIdx)}
                      className="w-full flex items-center gap-3 p-2 rounded-xl text-left cursor-pointer hover:bg-white/[0.08] m3-transition"
                      style={{
                        background: isCurr ? 'rgba(255,255,255,0.12)' : 'transparent',
                      }}
                    >
                      <div className="w-10 h-10 rounded-lg overflow-hidden bg-black/30 shrink-0">
                        {thumb && <img src={thumb} alt={qItem.title} className="w-full h-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold truncate" style={isCurr ? { color: 'var(--md-primary)' } : undefined}>
                          {qItem.title}
                        </p>
                        <p className="text-[11px] opacity-65 truncate">{qItem.artist}</p>
                      </div>
                    </button>
                  );
                }}
              </QueueWindow>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
