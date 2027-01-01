import { useState, useEffect, useRef } from 'react';
import { Play, Music, Clock, BarChart2, Disc } from 'lucide-react';
import { isElectron } from '../utils/platform';

function formatTime(seconds) {
  if (!seconds || seconds < 1) return '0s';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.round(seconds % 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export default function StatsView({ songs, onPlay, currentSong }) {
  const [statsData, setStatsData] = useState({
    totalSeconds: 0,
    totalPlays: 0,
    uniquePlayed: 0,
    topSongs: [],
    topArtists: [],
  });
  const [loading, setLoading] = useState(true);
  const songsRef = useRef(songs);

  useEffect(() => {
    songsRef.current = songs;
  }, [songs]);

  useEffect(() => {
    let active = true;
    const fetchStats = async () => {
      if (isElectron && window.api?.stats) {
        try {
          const data = await window.api.stats.getOverview();
          if (active && data) {
            setStatsData(data);
            setLoading(false);
          }
        } catch {
          if (active) setLoading(false);
        }
      } else {
        const list = songsRef.current || [];
        const playedSongs = list.filter((s) => s.playTime > 0);
        const sortedSongs = [...playedSongs].sort((a, b) => b.playTime - a.playTime);
        const totalPlayTimeSeconds = list.reduce((acc, cur) => acc + (cur.playTime || 0), 0);
        const totalPlaysCount = list.reduce((acc, cur) => acc + (cur.playCount || 0), 0);
        const artistPlaytimes = {};
        list.forEach((s) => {
          if (s.playTime > 0) {
            const artist = s.artist || 'Unknown Artist';
            artistPlaytimes[artist] = (artistPlaytimes[artist] || 0) + s.playTime;
          }
        });
        const topArtistsList = Object.entries(artistPlaytimes)
          .map(([name, time]) => ({ name, time }))
          .sort((a, b) => b.time - a.time)
          .slice(0, 8);

        if (active) {
          setStatsData({
            totalSeconds: totalPlayTimeSeconds,
            totalPlays: totalPlaysCount,
            uniquePlayed: playedSongs.length,
            topSongs: sortedSongs,
            topArtists: topArtistsList,
          });
          setLoading(false);
        }
      }
    };

    fetchStats();
    const interval = setInterval(fetchStats, 5000);
    return () => { active = false; clearInterval(interval); };
  }, []);

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center p-6" style={{ color: 'var(--md-on-surface-variant)' }}>
        <div className="flex flex-col items-center gap-3">
          <Disc size={34} className="animate-spin" style={{ color: 'var(--md-primary)' }} />
          <span className="text-xs font-medium">Loading statistics...</span>
        </div>
      </div>
    );
  }

  const maxPlaytime = statsData.topSongs[0]?.total_seconds || statsData.topSongs[0]?.playTime || 1;

  return (
    <div className="flex-1 overflow-y-auto px-6 py-5 space-y-7">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight" style={{ color: 'var(--md-on-surface)' }}>
          Statistics
        </h1>
        <p className="text-xs mt-0.5" style={{ color: 'var(--md-on-surface-variant)' }}>
          Listening activity across your offline & online playback
        </p>
      </div>

      {/* Summary Metric Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-3xl p-5 relative overflow-hidden" style={{ background: 'var(--md-surface-container-low)' }}>
          <Clock size={36} className="absolute right-4 top-4 opacity-15" style={{ color: 'var(--md-primary)' }} />
          <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-on-surface-variant)' }}>
            Total Listening Time
          </span>
          <h3 className="text-3xl font-extrabold mt-2 tabular-nums" style={{ color: 'var(--md-primary)' }}>
            {formatTime(statsData.totalSeconds)}
          </h3>
        </div>

        <div className="rounded-3xl p-5 relative overflow-hidden" style={{ background: 'var(--md-surface-container-low)' }}>
          <Play size={36} className="absolute right-4 top-4 opacity-15" style={{ color: 'var(--md-secondary)' }} />
          <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-on-surface-variant)' }}>
            Total Streams
          </span>
          <h3 className="text-3xl font-extrabold mt-2 tabular-nums" style={{ color: 'var(--md-on-surface)' }}>
            {statsData.totalPlays} <span className="text-sm font-medium" style={{ color: 'var(--md-on-surface-variant)' }}>plays</span>
          </h3>
        </div>

        <div className="rounded-3xl p-5 relative overflow-hidden" style={{ background: 'var(--md-surface-container-low)' }}>
          <Music size={36} className="absolute right-4 top-4 opacity-15" style={{ color: 'var(--md-tertiary)' }} />
          <span className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--md-on-surface-variant)' }}>
            Unique Tracks
          </span>
          <h3 className="text-3xl font-extrabold mt-2 tabular-nums" style={{ color: 'var(--md-on-surface)' }}>
            {statsData.uniquePlayed} <span className="text-sm font-medium" style={{ color: 'var(--md-on-surface-variant)' }}>songs</span>
          </h3>
        </div>
      </div>

      {/* Top Tracks & Top Artists */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-3">
          <h2 className="text-lg font-bold flex items-center gap-2" style={{ color: 'var(--md-on-surface)' }}>
            <BarChart2 size={18} style={{ color: 'var(--md-primary)' }} /> Top Tracks
          </h2>

          {statsData.topSongs.length === 0 ? (
            <div className="rounded-3xl p-8 text-center text-xs" style={{ background: 'var(--md-surface-container-low)', color: 'var(--md-on-surface-variant)' }}>
              No listening stats yet. Play tracks to track listening insights.
            </div>
          ) : (
            <div className="space-y-2">
              {statsData.topSongs.slice(0, 12).map((song, idx) => {
                const songPlayTime = song.total_seconds || song.playTime || 0;
                const songPlayCount = song.play_count || song.playCount || 0;
                const relativeWidth = Math.max(4, (songPlayTime / maxPlaytime) * 100);
                const isCurr = currentSong?.id === song.id;

                return (
                  <div
                    key={song.id || idx}
                    className="group flex items-center gap-3.5 p-2.5 rounded-2xl m3-transition"
                    style={{
                      background: isCurr
                        ? 'color-mix(in srgb, var(--md-primary-container) 50%, transparent)'
                        : 'var(--md-surface-container-low)',
                    }}
                  >
                    <span className="text-sm font-bold w-6 text-center tabular-nums" style={{ color: 'var(--md-on-surface-variant)' }}>
                      {idx + 1}
                    </span>
                    <div className="w-11 h-11 rounded-xl overflow-hidden shrink-0 relative" style={{ background: 'var(--md-surface-container-highest)' }}>
                      {song.albumArt ? (
                        <img src={song.albumArt} alt={song.title} className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center"><Music size={16} /></div>
                      )}
                      {(song.fileUrl || song.source !== 'ytmusic') && onPlay && (
                        <button
                          type="button"
                          onClick={() => onPlay(song, idx, statsData.topSongs)}
                          className="absolute inset-0 bg-black/55 opacity-0 group-hover:opacity-100 flex items-center justify-center cursor-pointer transition-opacity"
                        >
                          <Play size={14} fill="white" className="text-white ml-0.5" />
                        </button>
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate" style={{ color: isCurr ? 'var(--md-primary)' : 'var(--md-on-surface)' }}>
                        {song.title}
                      </p>
                      <p className="text-xs truncate" style={{ color: 'var(--md-on-surface-variant)' }}>
                        {song.artist || 'Unknown Artist'}
                      </p>
                    </div>

                    <div className="w-40 hidden sm:flex flex-col gap-1 items-end pr-1">
                      <span className="text-xs font-mono font-semibold tabular-nums" style={{ color: 'var(--md-primary)' }}>
                        {formatTime(songPlayTime)} · {songPlayCount}x
                      </span>
                      <div className="w-full h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--md-surface-container-highest)' }}>
                        <div className="h-full rounded-full" style={{ width: `${relativeWidth}%`, background: 'var(--md-primary)' }} />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <h2 className="text-lg font-bold flex items-center gap-2" style={{ color: 'var(--md-on-surface)' }}>
            <Music size={18} style={{ color: 'var(--md-secondary)' }} /> Top Artists
          </h2>
          {statsData.topArtists.length === 0 ? (
            <div className="rounded-3xl p-8 text-center text-xs" style={{ background: 'var(--md-surface-container-low)', color: 'var(--md-on-surface-variant)' }}>
              No artist stats yet.
            </div>
          ) : (
            <div className="rounded-3xl p-4 space-y-3" style={{ background: 'var(--md-surface-container-low)' }}>
              {statsData.topArtists.map((artist, idx) => (
                <div key={artist.name} className="flex items-center justify-between border-b border-white/[0.06] last:border-0 pb-2.5 last:pb-0">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="text-xs font-bold tabular-nums w-5" style={{ color: 'var(--md-on-surface-variant)' }}>#{idx + 1}</span>
                    <span className="text-sm font-semibold truncate" style={{ color: 'var(--md-on-surface)' }}>{artist.name}</span>
                  </div>
                  <span className="text-xs font-mono font-semibold shrink-0 tabular-nums" style={{ color: 'var(--md-primary)' }}>
                    {formatTime(artist.time)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
