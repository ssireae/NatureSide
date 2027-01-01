const LISTENBRAINZ_SUBMIT_URL = 'https://api.listenbrainz.org/1/submit-listens';

function createScrobbler({ getConfig }) {
  async function postListenBrainz(listenType, track) {
    const cfg = typeof getConfig === 'function' ? getConfig() : null;
    const token = String(cfg?.listenBrainzToken || '').trim();
    if (!cfg?.listenBrainzEnabled || !token || !track?.title) return { ok: false, skipped: true };

    const metadata = {
      artist_name: track.artist || 'Unknown Artist',
      track_name: track.title,
      ...(track.album ? { release_name: track.album } : {}),
      additional_info: {
        media_player: 'NatureSide',
        submission_client: 'NatureSide',
        ...(track.duration > 0 ? { duration_ms: Math.round(track.duration * 1000) } : {}),
        ...(track.videoId ? { origin_url: `https://music.youtube.com/watch?v=${track.videoId}` } : {}),
      },
    };

    const payloadEntry = listenType === 'playing_now'
      ? { track_metadata: metadata }
      : { listened_at: Math.floor(Date.now() / 1000), track_metadata: metadata };

    try {
      const resp = await fetch(LISTENBRAINZ_SUBMIT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Token ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          listen_type: listenType,
          payload: [payloadEntry],
        }),
      });
      return { ok: resp.ok, status: resp.status };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  return {
    nowPlaying: (track) => postListenBrainz('playing_now', track),
    submitScrobble: (track) => postListenBrainz('single', track),
  };
}

module.exports = { createScrobbler };
