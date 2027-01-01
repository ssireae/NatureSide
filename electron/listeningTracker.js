const database = require('./database');

let activeTrack = null;

function flushActiveTrackStats(forceCountAsPlay = false) {
  if (!activeTrack) return;

  // Calculate elapsed time for current segment
  let segmentSeconds = 0;
  if (activeTrack.isPlaying && activeTrack.startTime) {
    segmentSeconds = (Date.now() - activeTrack.startTime) / 1000;
  }

  const elapsed = segmentSeconds;
  if (elapsed > 0 && elapsed < 7200) {
    activeTrack.accumulatedSeconds += elapsed;
  }

  // Update startTime so we don't double-count this segment next time
  if (activeTrack.isPlaying) {
    activeTrack.startTime = Date.now();
  }

  const duration = activeTrack.duration;
  const accumulated = activeTrack.accumulatedSeconds;

  // Spotify rules: Play counts if played >= 30 seconds OR >= 50% of track duration
  const metDurationThreshold = duration > 0 && accumulated >= (duration / 2);
  const metAbsoluteThreshold = accumulated >= 30;
  
  let countAsPlay = false;
  if (!activeTrack.playCounted && (forceCountAsPlay || metAbsoluteThreshold || metDurationThreshold)) {
    countAsPlay = true;
    activeTrack.playCounted = true;
  }

  // Write segment to SQLite
  if (elapsed > 0.1 || countAsPlay) {
    database.recordPlay(activeTrack.songId, elapsed, countAsPlay);
  }
}

function startTracking(songId, title, artist, source, duration) {
  if (!songId) return;

  // If a track was already being tracked, save it first
  if (activeTrack) {
    if (activeTrack.songId === songId) {
      resumeTracking();
      return;
    }
    stopTracking(false);
  }

  // Register/Upsert song info to database
  database.upsertSong(songId, title, artist, source);

  activeTrack = {
    songId,
    title,
    artist,
    source,
    duration: duration || 0,
    startTime: Date.now(),
    accumulatedSeconds: 0,
    isPlaying: true,
    playCounted: false
  };
}

function pauseTracking() {
  if (!activeTrack || !activeTrack.isPlaying) return;

  // Flush progress immediately on pause
  flushActiveTrackStats(false);
  
  activeTrack.isPlaying = false;
  activeTrack.startTime = null;
}

function resumeTracking() {
  if (!activeTrack) return;
  if (activeTrack.isPlaying) return;

  activeTrack.startTime = Date.now();
  activeTrack.isPlaying = true;
}

function stopTracking(forceCountAsPlay = false) {
  if (!activeTrack) return;

  flushActiveTrackStats(forceCountAsPlay);
  activeTrack = null;
}

module.exports = {
  startTracking,
  pauseTracking,
  resumeTracking,
  stopTracking
};
