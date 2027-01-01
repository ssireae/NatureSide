import { memo, useEffect, useState, useRef, useCallback } from 'react';
import {
  Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Volume2, VolumeX,
  Mic2, ListMusic, Maximize2, Download, Check, Loader2, MoreVertical, FolderDown,
  PictureInPicture2, ListPlus,
} from 'lucide-react';

function formatTime(s) {
  if (!s || isNaN(s)) return '0:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

const PlayerBar = memo(function PlayerBar({
  isPlaying,
  isLoadingStream,
  currentSong,
  duration,
  volume,
  playbackRate = 1,
  isShuffle,
  isLoop,
  sleepEndAt,
  sleepRemainingSec,
  subscribeTime,
  onTogglePlay,
  onNext,
  onPrev,
  onSeek,
  onVolumeChange,
  onSpeedChange,
  onStartSleepTimer,
  onSetSleepEndOfTrack,
  onCancelSleepTimer,
  onToggleShuffle,
  onToggleLoop,
  onToggleQueue,
  onToggleLyrics,
  onExpand,
  onArtistClick,
  onDownloadCurrent,
  isCurrentDownloaded,
  isCurrentDownloading,
  showQueue,
  showLyrics,
  miniPlayerOpen = false,
  onToggleMiniPlayer,
  onAddCurrentToPlaylist,
  webMode = false,
  isLightTheme = false,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [selectedSleepMins, setSelectedSleepMins] = useState(null);
  const [savingFile, setSavingFile] = useState(false);
  const menuRef = useRef(null);
  const durationRef = useRef(duration || 0);
  const desktopRangeRef = useRef(null);
  const seekFillRef = useRef(null);
  const desktopTimeRef = useRef(null);
  const webRangeRef = useRef(null);
  const webTimeRef = useRef(null);
  const lastDisplayedSecRef = useRef(-1);

  const syncSeekVisuals = useCallback((t, dur) => {
    const safeDur = dur > 0 ? dur : 0;
    const clamped = safeDur > 0 ? Math.max(0, Math.min(safeDur, t || 0)) : Math.max(0, t || 0);
    const ratio = safeDur > 0 ? Math.min(1, Math.max(0, clamped / safeDur)) : 0;

    if (seekFillRef.current) {
      seekFillRef.current.style.transform = `scaleX(${ratio})`;
    }
    if (desktopRangeRef.current) {
      desktopRangeRef.current.value = clamped;
    }
    if (webRangeRef.current) {
      webRangeRef.current.value = clamped;
    }

    const wholeSec = Math.floor(clamped);
    if (wholeSec !== lastDisplayedSecRef.current) {
      lastDisplayedSecRef.current = wholeSec;
      const formatted = formatTime(wholeSec);
      if (desktopTimeRef.current) {
        desktopTimeRef.current.textContent = `· ${formatted} / ${formatTime(safeDur)}`;
      }
      if (webTimeRef.current) {
        webTimeRef.current.textContent = formatted;
      }
    }
  }, []);

  useEffect(() => {
    durationRef.current = duration || 0;
    lastDisplayedSecRef.current = -1;
    const curVal = Number(desktopRangeRef.current?.value ?? webRangeRef.current?.value ?? 0);
    syncSeekVisuals(curVal, duration || 0);
  }, [duration, currentSong?.id, currentSong?.videoId, syncSeekVisuals]);

  useEffect(() => {
    if (!subscribeTime) return;
    return subscribeTime((t) => {
      syncSeekVisuals(t, durationRef.current);
    });
  }, [subscribeTime, syncSeekVisuals]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const effectiveSleepPreset = !sleepEndAt || sleepEndAt === 'end_of_track' ? null : selectedSleepMins;

  const art = currentSong?.albumArt || currentSong?.thumbnail;

  return (
    <div
      className={
        webMode
          ? 'h-auto md:h-[86px] min-h-[82px] py-2.5 md:py-0 lusion-glass rounded-[26px] mx-3 sm:mx-6 mb-2 flex flex-col md:flex-row items-center px-4 md:px-5 gap-2 md:gap-4 shrink-0 relative'
          : 'shrink-0 flex flex-col relative select-none'
      }
      style={!webMode ? { background: 'var(--md-surface-container)' } : undefined}
    >
      {/* Top Interactive Expressive Seek Track matching StandardPlayerProgress */}
      {!webMode && (
        <div className="w-full px-3 pt-1">
          <div className="group/seek relative h-3 flex items-center cursor-pointer">
            <input
              ref={desktopRangeRef}
              type="range"
              aria-label="Seek playback position"
              min={0}
              max={duration || 1}
              step={0.5}
              defaultValue={0}
              onChange={(e) => {
                const v = Number(e.target.value);
                syncSeekVisuals(v, durationRef.current);
                onSeek(v);
              }}
              className="absolute inset-0 opacity-0 cursor-pointer w-full z-20 m-0"
            />
            <div
              className="w-full h-1 group-hover/seek:h-1.5 rounded-full overflow-hidden transition-[height] duration-150"
              style={{ background: 'var(--md-surface-container-highest)' }}
            >
              <div
                ref={seekFillRef}
                className="w-full h-full rounded-full origin-left will-change-transform"
                style={{
                  transform: 'scaleX(0)',
                  background: 'var(--md-primary)',
                }}
              />
            </div>
          </div>
        </div>
      )}

      <div
        className={
          webMode
            ? 'w-full flex flex-col md:flex-row items-center justify-between gap-2 md:gap-4'
            : 'h-[72px] w-full flex items-center justify-between px-4 md:px-6 gap-4'
        }
      >
        {/* Left: Cover + Track Info + Connected Like/Download/More */}
        <div className="flex items-center gap-3 w-[32%] min-w-0">
          {currentSong ? (
            <>
              <button
                type="button"
                data-mini-artwork="true"
                onClick={onExpand}
                title="Expand Now Playing"
                className="group relative w-12 h-12 rounded-xl shrink-0 overflow-hidden shadow-md cursor-pointer"
                style={{ background: 'var(--md-surface-container-high)' }}
              >
                {art ? (
                  <img src={art} alt={currentSong.title} className="w-full h-full object-cover" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center" style={{ color: 'var(--md-on-surface-variant)' }}>
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z" />
                    </svg>
                  </div>
                )}
                <div className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                  <Maximize2 size={14} className="text-white" />
                </div>
              </button>

              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  onClick={onExpand}
                  className="text-left block w-full text-[14px] font-semibold truncate cursor-pointer hover:underline"
                  style={{ color: 'var(--md-on-surface)' }}
                >
                  {currentSong.title}
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onArtistClick?.(currentSong.artist)}
                    className="text-xs truncate cursor-pointer hover:underline"
                    style={{ color: 'var(--md-on-surface-variant)' }}
                  >
                    {currentSong.artist || 'Unknown Artist'}
                  </button>
                  {!webMode && duration > 0 && (
                    <span
                      ref={desktopTimeRef}
                      className="text-[11px] font-mono hidden xl:inline tabular-nums shrink-0"
                      style={{ color: 'var(--md-on-surface-variant)' }}
                    >
                      · 0:00 / {formatTime(duration)}
                    </span>
                  )}
                </div>
              </div>

              {/* Connected Pill Actions */}
              <div className="hidden lg:flex items-center gap-1 shrink-0 relative" ref={menuRef}>
                {!webMode && !currentSong.fileUrl && (
                  <button
                    type="button"
                    onClick={onDownloadCurrent}
                    disabled={isCurrentDownloaded || isCurrentDownloading}
                    title={isCurrentDownloaded ? 'Saved offline' : 'Download lossless audio'}
                    className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer m3-transition disabled:opacity-75"
                    style={{
                      background: isCurrentDownloaded ? 'var(--md-secondary-container)' : 'var(--md-surface-container-high)',
                      color: isCurrentDownloaded ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface)',
                    }}
                  >
                    {isCurrentDownloaded ? (
                      <Check size={14} />
                    ) : isCurrentDownloading ? (
                      <Loader2 size={14} className="animate-spin" />
                    ) : (
                      <Download size={14} />
                    )}
                  </button>
                )}

                {!webMode && (
                  <button
                    type="button"
                    onClick={() => setMenuOpen((v) => !v)}
                    title="Speed & Sleep Timer"
                    aria-label="More playback options"
                    className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer m3-transition"
                    style={{
                      background: menuOpen || sleepEndAt ? 'var(--md-primary-container)' : 'var(--md-surface-container-high)',
                      color: menuOpen || sleepEndAt ? 'var(--md-on-primary-container)' : 'var(--md-on-surface-variant)',
                    }}
                  >
                    <MoreVertical size={14} />
                  </button>
                )}

                {menuOpen && (
                  <div
                    role="dialog"
                    aria-label="Playback speed and sleep timer"
                    className="absolute left-0 bottom-11 w-[228px] rounded-[14px] p-1.5 border z-50 select-none"
                    style={{
                      fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Inter', sans-serif",
                      background: isLightTheme ? 'rgba(250, 250, 252, 0.86)' : 'rgba(30, 30, 34, 0.80)',
                      backdropFilter: 'blur(36px) saturate(185%)',
                      WebkitBackdropFilter: 'blur(36px) saturate(185%)',
                      borderColor: isLightTheme ? 'rgba(0, 0, 0, 0.10)' : 'rgba(255, 255, 255, 0.14)',
                      boxShadow: isLightTheme
                        ? '0 20px 44px rgba(0, 0, 0, 0.16), inset 0 0.5px 0 rgba(255, 255, 255, 0.9)'
                        : '0 22px 48px rgba(0, 0, 0, 0.62), inset 0 0.5px 0 rgba(255, 255, 255, 0.18)',
                      color: isLightTheme ? 'rgba(0, 0, 0, 0.88)' : 'rgba(255, 255, 255, 0.92)',
                    }}
                  >
                    {/* Playback Speed */}
                    <div className="px-1.5 pt-1 pb-1.5">
                      <div
                        className="px-1 pb-1.5 text-[11px] font-medium tracking-[0.01em]"
                        style={{ color: isLightTheme ? 'rgba(0, 0, 0, 0.48)' : 'rgba(255, 255, 255, 0.48)' }}
                      >
                        Playback Speed
                      </div>
                      <div
                        className="grid grid-cols-4 p-[2.5px] rounded-[9px]"
                        style={{ background: isLightTheme ? 'rgba(0, 0, 0, 0.06)' : 'rgba(255, 255, 255, 0.08)' }}
                      >
                        {[0.85, 1, 1.15, 1.25].map((r) => {
                          const active = playbackRate === r;
                          return (
                            <button
                              key={r}
                              type="button"
                              onClick={() => onSpeedChange?.(r)}
                              className="h-[26px] rounded-[7px] text-[12.5px] tabular-nums transition-all duration-150 cursor-pointer"
                              style={{
                                background: active
                                  ? (isLightTheme ? '#ffffff' : 'rgba(255, 255, 255, 0.20)')
                                  : 'transparent',
                                color: active
                                  ? (isLightTheme ? '#111114' : '#ffffff')
                                  : (isLightTheme ? 'rgba(0, 0, 0, 0.58)' : 'rgba(255, 255, 255, 0.58)'),
                                fontWeight: active ? 600 : 400,
                                boxShadow: active
                                  ? (isLightTheme
                                      ? '0 1px 3px rgba(0, 0, 0, 0.12), 0 0.5px 1px rgba(0, 0, 0, 0.08)'
                                      : '0 1px 3px rgba(0, 0, 0, 0.35), inset 0 0.5px 0 rgba(255, 255, 255, 0.22)')
                                  : 'none',
                              }}
                            >
                              {r}×
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div
                      className="my-1 mx-2 border-t"
                      style={{ borderColor: isLightTheme ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.10)' }}
                    />

                    {/* Sleep Timer */}
                    <div className="pt-0.5">
                      <div className="px-2.5 py-1 flex items-center justify-between">
                        <span
                          className="text-[11px] font-medium tracking-[0.01em]"
                          style={{ color: isLightTheme ? 'rgba(0, 0, 0, 0.48)' : 'rgba(255, 255, 255, 0.48)' }}
                        >
                          Sleep Timer
                        </span>
                        {sleepEndAt && (
                          <span
                            className="text-[11px] font-medium tabular-nums"
                            style={{ color: isLightTheme ? 'rgba(0, 0, 0, 0.65)' : 'rgba(255, 255, 255, 0.72)' }}
                          >
                            {sleepEndAt === 'end_of_track'
                              ? 'Song end'
                              : `${Math.floor(sleepRemainingSec / 60)}:${String(sleepRemainingSec % 60).padStart(2, '0')}`}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-col">
                        {[
                          { label: '15 Minutes', mins: 15 },
                          { label: '30 Minutes', mins: 30 },
                          { label: '60 Minutes', mins: 60 },
                        ].map(({ label, mins }) => {
                          const isSelected = effectiveSleepPreset === mins;
                          return (
                            <button
                              key={mins}
                              type="button"
                              onClick={() => {
                                setSelectedSleepMins(mins);
                                onStartSleepTimer?.(mins);
                                setMenuOpen(false);
                              }}
                              className={`w-full h-[30px] px-2.5 rounded-[7px] flex items-center justify-between text-[13px] font-normal tracking-[-0.01em] transition-colors duration-100 cursor-pointer ${
                                isLightTheme ? 'hover:bg-black/[0.06]' : 'hover:bg-white/[0.12]'
                              }`}
                            >
                              <span>{label}</span>
                              {isSelected && <Check size={14} strokeWidth={2.2} />}
                            </button>
                          );
                        })}

                        <button
                          type="button"
                          onClick={() => {
                            setSelectedSleepMins(null);
                            onSetSleepEndOfTrack?.();
                            setMenuOpen(false);
                          }}
                          className={`w-full h-[30px] px-2.5 rounded-[7px] flex items-center justify-between text-[13px] font-normal tracking-[-0.01em] transition-colors duration-100 cursor-pointer ${
                            isLightTheme ? 'hover:bg-black/[0.06]' : 'hover:bg-white/[0.12]'
                          }`}
                        >
                          <span>When Song Ends</span>
                          {sleepEndAt === 'end_of_track' && <Check size={14} strokeWidth={2.2} />}
                        </button>

                        {sleepEndAt && (
                          <>
                            <div
                              className="my-1 mx-2 border-t"
                              style={{ borderColor: isLightTheme ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.10)' }}
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedSleepMins(null);
                                onCancelSleepTimer?.();
                                setMenuOpen(false);
                              }}
                              className={`w-full h-[30px] px-2.5 rounded-[7px] flex items-center text-[13px] font-normal tracking-[-0.01em] transition-colors duration-100 cursor-pointer ${
                                isLightTheme ? 'hover:bg-[#ff3b30]/[0.10]' : 'hover:bg-[#ff6961]/[0.14]'
                              }`}
                              style={{ color: isLightTheme ? '#ff3b30' : '#ff6961' }}
                            >
                              Turn Off Timer
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {onAddCurrentToPlaylist && (
                      <>
                        <div
                          className="my-1 mx-2 border-t"
                          style={{ borderColor: isLightTheme ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.10)' }}
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            onAddCurrentToPlaylist(currentSong);
                          }}
                          className={`w-full h-[30px] px-2.5 rounded-[7px] flex items-center justify-between text-[13px] font-normal tracking-[-0.01em] transition-colors duration-100 cursor-pointer ${
                            isLightTheme ? 'hover:bg-black/[0.06]' : 'hover:bg-white/[0.12]'
                          }`}
                        >
                          <span>Add to Playlist…</span>
                          <ListPlus size={13} />
                        </button>
                      </>
                    )}

                    {typeof window !== 'undefined' && window.api?.storage?.saveTrackAs && (
                      <>
                        <div
                          className="my-1 mx-2 border-t"
                          style={{ borderColor: isLightTheme ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.10)' }}
                        />
                        <button
                          type="button"
                          disabled={savingFile}
                          onClick={async () => {
                            setSavingFile(true);
                            try {
                              await window.api.storage.saveTrackAs({
                                songId: currentSong.id || currentSong.videoId,
                                title: currentSong.title,
                                artist: currentSong.artist,
                                fileName: currentSong.fileName,
                              });
                            } finally {
                              setSavingFile(false);
                              setMenuOpen(false);
                            }
                          }}
                          className={`w-full h-[30px] px-2.5 rounded-[7px] flex items-center justify-between text-[13px] font-normal tracking-[-0.01em] transition-colors duration-100 cursor-pointer disabled:opacity-50 ${
                            isLightTheme ? 'hover:bg-black/[0.06]' : 'hover:bg-white/[0.12]'
                          }`}
                        >
                          <span>{savingFile ? 'Saving File…' : 'Save File As…'}</span>
                          {savingFile ? <Loader2 size={13} className="animate-spin" /> : <FolderDown size={13} />}
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex items-center gap-3 text-xs" style={{ color: 'var(--md-on-surface-variant)' }}>
              <div className="w-12 h-12 rounded-xl shrink-0" style={{ background: 'var(--md-surface-container-high)' }} />
              <span>Nothing playing</span>
            </div>
          )}
        </div>

        {/* Center: Metrolist PlayerPrimaryControls (Morphing squircle Play/Pause + pill Previous/Next) */}
        <div className="flex flex-col items-center gap-1 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-label="Previous track"
              onClick={onPrev}
              className="w-11 h-11 rounded-full flex items-center justify-center cursor-pointer m3-transition hover:brightness-110 active:scale-95"
              style={{
                background: 'var(--md-surface-container-highest)',
                color: 'var(--md-on-surface-variant)',
              }}
            >
              <SkipBack size={18} fill="currentColor" />
            </button>

            <button
              type="button"
              aria-label={isPlaying ? 'Pause' : 'Play'}
              onClick={onTogglePlay}
              className={`h-11 px-5 flex items-center justify-center gap-2 font-semibold text-[13px] cursor-pointer m3-transition hover:brightness-110 active:scale-95 ${
                isPlaying ? 'rounded-2xl' : 'rounded-full'
              }`}
              style={{
                background: 'var(--md-primary-container)',
                color: 'var(--md-on-primary-container)',
              }}
            >
              {isLoadingStream ? (
                <Loader2 size={18} className="animate-spin" />
              ) : isPlaying ? (
                <>
                  <Pause size={18} fill="currentColor" />
                  <span className="hidden xl:inline">Pause</span>
                </>
              ) : (
                <>
                  <Play size={18} fill="currentColor" className="ml-0.5" />
                  <span className="hidden xl:inline">Play</span>
                </>
              )}
            </button>

            <button
              type="button"
              aria-label="Next track"
              onClick={onNext}
              className="w-11 h-11 rounded-full flex items-center justify-center cursor-pointer m3-transition hover:brightness-110 active:scale-95"
              style={{
                background: 'var(--md-surface-container-highest)',
                color: 'var(--md-on-surface-variant)',
              }}
            >
              <SkipForward size={18} fill="currentColor" />
            </button>
          </div>

          {webMode && (
            <div className="flex items-center gap-2 w-72 sm:w-80">
              <span ref={webTimeRef} className="text-slate-400 text-[10px] font-mono w-8 text-right tabular-nums">0:00</span>
              <input
                ref={webRangeRef}
                type="range"
                min={0}
                max={duration || 1}
                defaultValue={0}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  syncSeekVisuals(v, durationRef.current);
                  onSeek(v);
                }}
                className="flex-1 accent-[var(--md-primary)]"
              />
              <span className="text-slate-400 text-[10px] font-mono w-8 tabular-nums">{formatTime(duration)}</span>
            </div>
          )}
        </div>

        {/* Right: DesktopPlayerConnectedButtonGroup (Lyrics, Queue, Shuffle, Repeat, Volume, Fullscreen) */}
        <div className="hidden md:flex items-center gap-2 w-[32%] justify-end">
          <div
            className="flex items-center p-1 rounded-full gap-0.5"
            style={{ background: 'var(--md-surface-container-high)' }}
          >
            {!webMode && (
              <>
                <button
                  type="button"
                  onClick={onToggleLyrics}
                  title="Lyrics"
                  aria-label="Toggle lyrics drawer"
                  className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer m3-transition"
                  style={{
                    background: showLyrics ? 'var(--md-secondary-container)' : 'transparent',
                    color: showLyrics ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface-variant)',
                  }}
                >
                  <Mic2 size={15} />
                </button>
                <button
                  type="button"
                  onClick={onToggleQueue}
                  title="Queue"
                  aria-label="Toggle queue drawer"
                  className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer m3-transition"
                  style={{
                    background: showQueue ? 'var(--md-secondary-container)' : 'transparent',
                    color: showQueue ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface-variant)',
                  }}
                >
                  <ListMusic size={15} />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={onToggleShuffle}
              title="Shuffle"
              aria-label="Toggle shuffle"
              className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer m3-transition"
              style={{
                background: isShuffle ? 'var(--md-secondary-container)' : 'transparent',
                color: isShuffle ? 'var(--md-primary)' : 'var(--md-on-surface-variant)',
              }}
            >
              <Shuffle size={15} />
            </button>

            <button
              type="button"
              onClick={onToggleLoop}
              title="Repeat"
              aria-label="Toggle repeat"
              className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer m3-transition"
              style={{
                background: isLoop ? 'var(--md-secondary-container)' : 'transparent',
                color: isLoop ? 'var(--md-primary)' : 'var(--md-on-surface-variant)',
              }}
            >
              <Repeat size={15} />
            </button>
          </div>

          {/* Volume Pill */}
          <div
            className="flex items-center gap-1.5 px-2.5 h-9 rounded-full"
            style={{ background: 'var(--md-surface-container-high)' }}
          >
            <button
              type="button"
              onClick={() => onVolumeChange(volume > 0 ? 0 : 1)}
              aria-label="Toggle mute"
              className="cursor-pointer"
              style={{ color: 'var(--md-on-surface-variant)' }}
            >
              {volume === 0 ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>
            <div className="relative w-20 h-1.5 rounded-full overflow-hidden cursor-pointer" style={{ background: 'var(--md-surface-container-highest)' }}>
              <div className="h-full rounded-full" style={{ width: `${volume * 100}%`, background: 'var(--md-primary)' }} />
              <input
                type="range"
                aria-label="Volume"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(e) => onVolumeChange(Number(e.target.value))}
                className="absolute inset-0 opacity-0 cursor-pointer w-full"
              />
            </div>
          </div>

          {!webMode && onToggleMiniPlayer && (
            <button
              type="button"
              onClick={onToggleMiniPlayer}
              title="Floating Mini-Player"
              aria-label="Toggle floating mini-player"
              className="w-9 h-9 rounded-full flex items-center justify-center cursor-pointer m3-transition hover:brightness-110"
              style={{
                background: miniPlayerOpen ? 'var(--md-secondary-container)' : 'var(--md-surface-container-high)',
                color: miniPlayerOpen ? 'var(--md-primary)' : 'var(--md-on-surface)',
              }}
            >
              <PictureInPicture2 size={15} />
            </button>
          )}

          {currentSong && (
            <button
              type="button"
              onClick={onExpand}
              title="Fullscreen Player"
              aria-label="Expand fullscreen player"
              className="w-9 h-9 rounded-full flex items-center justify-center cursor-pointer m3-transition hover:brightness-110"
              style={{
                background: 'var(--md-surface-container-high)',
                color: 'var(--md-on-surface)',
              }}
            >
              <Maximize2 size={15} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
});

export default PlayerBar;
