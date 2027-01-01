import { normalizeRoomCode, validateRelayServerUrl } from './serverUrlPolicy.js';

const INITIAL_PING_INTERVAL_MS = 2000;
const STEADY_PING_INTERVAL_MS = 15000;
const INITIAL_PING_SAMPLES = 5;
const PONG_TIMEOUT_MS = 45000;
const MAX_RECONNECT_ATTEMPTS = 12;

function toTrackPayload(song) {
  if (!song) return null;
  const videoId = String(song.videoId || song.id || '').trim();
  if (!videoId) return null;
  return {
    videoId,
    title: String(song.title || 'Unknown').slice(0, 200),
    artist: String(song.artist || song.channel || 'YouTube Music').slice(0, 160),
    channel: String(song.artist || song.channel || 'YouTube Music').slice(0, 160),
    duration: Number.isFinite(Number(song.duration)) ? Number(song.duration) : 0,
    thumbnail:
      song.thumbnailLarge ||
      song.albumArtLarge ||
      song.thumbnail ||
      song.albumArt ||
      `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  };
}

/**
 * Stateful Metrolist-style Listen Together client.
 * - Opens a WebSocket relay connection only when creating/joining/restoring a room
 * - Runs ping/pong ServerClock calibration & 45s pong watchdog
 * - Coordinates Buffer Ready barrier sync before unpausing track switches
 * - Handles Host Approval, Kick, Host Transfer, Guest Track Suggestions, and Reconnect
 */
export class ListenTogetherManager {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.ws = null;
    this.disposed = false;
    this.serverUrl = '';
    this.reqCounter = 1;
    this.hostSeq = 0;

    this.connectionState = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error'
    this.connectionError = '';
    this.capabilities = [];

    this.userId = null;
    this.username = '';
    this.sessionToken = null;
    this.roomState = null; // { roomCode, hostId, hostName, users, currentTrack, isPlaying, positionMs, revision, queue, settings }
    this.pendingRequest = null; // Guest side: { roomCode, hostName, userId }
    this.pendingJoins = []; // Host side: [{ userId, username }]
    this.suggestions = []; // Host side: [{ suggestionId, fromUserId, fromUsername, track, ts }]

    // ServerClock calibration
    this.clockOffsetMs = 0;
    this.rttMs = 0;
    this.clockSampleCount = 0;
    this.pendingPings = new Map();
    this.lastPongAt = 0;

    this.pingTimer = null;
    this.watchdogTimer = null;
    this.reconnectTimer = null;
    this.barrierStartTimer = null;
    this.reconnectAttempts = 0;
    this.activeAction = null; // 'create' | 'join' | 'reconnect' | null
    this.pendingActionPayload = null;
    this.reconnectedCount = 0;
  }

  get isHost() {
    return Boolean(this.roomState && this.userId && this.roomState.hostId === this.userId);
  }

  get canControl() {
    return Boolean(this.roomState && (this.isHost || this.roomState.settings?.allowGuestControls));
  }

  serverNowMs() {
    return Date.now() + this.clockOffsetMs;
  }

  projectedPositionSec(state = this.roomState) {
    if (!state) return 0;
    const baseMs = Math.max(0, Number(state.positionMs) || 0);
    if (!state.isPlaying || !state.serverTime) {
      return baseMs / 1000;
    }
    const deltaMs = Math.max(0, this.serverNowMs() - state.serverTime);
    const totalMs = baseMs + deltaMs;
    const maxSec = state.currentTrack?.duration > 0 ? state.currentTrack.duration : Infinity;
    return Math.min(maxSec, totalMs / 1000);
  }

  getSnapshot() {
    return {
      connectionState: this.connectionState,
      connectionError: this.connectionError,
      serverUrl: this.serverUrl,
      userId: this.userId,
      username: this.username,
      isHost: this.isHost,
      canControl: this.canControl,
      roomState: this.roomState,
      pendingRequest: this.pendingRequest,
      pendingJoins: this.pendingJoins,
      suggestions: this.suggestions,
      rttMs: this.rttMs,
      clockOffsetMs: Math.round(this.clockOffsetMs),
      capabilities: this.capabilities,
      reconnectedCount: this.reconnectedCount,
    };
  }

  emitSnapshot() {
    this.callbacks.onStateChange?.(this.getSnapshot());
  }

  log(text, kind = 'info') {
    this.callbacks.onLog?.(text, kind);
  }

  nextReqId() {
    return `r_${this.reqCounter++}`;
  }

  send(msg) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  connectAndRun(serverUrl, action, payload) {
    const check = validateRelayServerUrl(serverUrl);
    if (!check.valid) {
      this.connectionState = 'error';
      this.connectionError = check.reason;
      this.emitSnapshot();
      return false;
    }

    this.closeSocketOnly();
    this.clearReconnectTimer();
    this.serverUrl = check.url;
    this.activeAction = action;
    this.pendingActionPayload = payload;
    this.connectionState = 'connecting';
    this.connectionError = '';
    this.reconnectAttempts = 0;
    this.emitSnapshot();

    this.openSocket();
    return true;
  }

  openSocket() {
    if (this.disposed || !this.serverUrl) return;
    try {
      const ws = new WebSocket(this.serverUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.connectionState = 'connected';
        this.connectionError = '';
        this.lastPongAt = Date.now();
        this.clockSampleCount = 0;
        this.reconnectAttempts = 0;

        this.send({
          type: 'hello',
          protocolVersion: 1,
          capabilities: ['request_id', 'host_sequence', 'drift_report', 'suggestion_ack', 'replace_queue', 'track_revision'],
        });
        this.startPings();

        if (this.activeAction === 'create' && this.pendingActionPayload) {
          this.send({ type: 'create_room', reqId: this.nextReqId(), ...this.pendingActionPayload });
        } else if (this.activeAction === 'join' && this.pendingActionPayload) {
          this.send({ type: 'join_room', reqId: this.nextReqId(), ...this.pendingActionPayload });
        } else if (this.activeAction === 'reconnect' && this.roomState && this.userId && this.sessionToken) {
          this.send({
            type: 'reconnect_room',
            reqId: this.nextReqId(),
            roomCode: this.roomState.roomCode,
            userId: this.userId,
            sessionToken: this.sessionToken,
          });
        }
        this.emitSnapshot();
      };

      ws.onmessage = (evt) => {
        if (this.ws !== ws || typeof evt.data !== 'string') return;
        this.handleMessage(evt.data);
      };

      ws.onerror = () => {
        if (this.ws !== ws) return;
        this.connectionError = `Could not reach relay server at ${this.serverUrl}`;
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.stopPings();
        const shouldReconnect = !this.disposed && Boolean(this.roomState && this.sessionToken);
        if (shouldReconnect && this.reconnectAttempts < MAX_RECONNECT_ATTEMPTS) {
          this.reconnectAttempts += 1;
          this.activeAction = 'reconnect';
          this.connectionState = 'reconnecting';
          const delayMs = Math.min(12000, 1000 * Math.min(8, this.reconnectAttempts));
          this.emitSnapshot();
          this.reconnectTimer = setTimeout(() => this.openSocket(), delayMs);
        } else {
          this.connectionState = this.connectionError ? 'error' : 'disconnected';
          this.emitSnapshot();
        }
      };
    } catch (err) {
      this.connectionState = 'error';
      this.connectionError = err?.message || 'Failed to open WebSocket relay connection.';
      this.emitSnapshot();
    }
  }

  startPings() {
    this.stopPings();
    const firePing = () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const reqId = this.nextReqId();
      const t0 = Date.now();
      this.pendingPings.set(reqId, t0);
      this.send({ type: 'ping', reqId, t0 });
    };
    firePing();

    let fastCount = 0;
    const scheduleNext = () => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const delay = fastCount < INITIAL_PING_SAMPLES ? INITIAL_PING_INTERVAL_MS : STEADY_PING_INTERVAL_MS;
      this.pingTimer = setTimeout(() => {
        fastCount += 1;
        firePing();
        scheduleNext();
      }, delay);
    };
    scheduleNext();

    this.watchdogTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastPongAt > PONG_TIMEOUT_MS) {
        this.log('Relay ping timed out after 45s; reconnecting...', 'info');
        try { this.ws.close(); } catch { /* ignore */ }
      }
    }, 5000);
  }

  stopPings() {
    if (this.pingTimer) { clearTimeout(this.pingTimer); this.pingTimer = null; }
    if (this.watchdogTimer) { clearInterval(this.watchdogTimer); this.watchdogTimer = null; }
    this.pendingPings.clear();
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  clearBarrierTimer() {
    if (this.barrierStartTimer) {
      clearTimeout(this.barrierStartTimer);
      this.barrierStartTimer = null;
    }
  }

  closeSocketOnly() {
    this.stopPings();
    this.clearBarrierTimer();
    const prev = this.ws;
    this.ws = null;
    if (prev) {
      try { prev.onclose = null; prev.close(); } catch { /* ignore */ }
    }
  }

  handleMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg?.type) return;

    if (msg.type === 'server_hello') {
      this.capabilities = Array.isArray(msg.capabilities) ? msg.capabilities : [];
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'pong') {
      const t1 = Date.now();
      this.lastPongAt = t1;
      const sentAt = (msg.reqId && this.pendingPings.get(msg.reqId)) || msg.t0 || t1;
      if (msg.reqId) this.pendingPings.delete(msg.reqId);
      const rtt = Math.max(0, t1 - sentAt);
      this.rttMs = rtt;
      if (typeof msg.serverTime === 'number') {
        const offsetSample = msg.serverTime - (sentAt + rtt / 2);
        this.clockSampleCount += 1;
        this.clockOffsetMs = this.clockSampleCount <= 1
          ? offsetSample
          : this.clockOffsetMs * 0.72 + offsetSample * 0.28;
      }
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'error') {
      this.connectionError = msg.message || 'Relay returned an error.';
      this.log(this.connectionError, 'info');
      if (msg.code === 'room_not_found' || msg.code === 'session_invalid' || msg.code === 'username_required') {
        this.pendingRequest = null;
        this.roomState = null;
        this.sessionToken = null;
        this.closeSocketOnly();
        this.connectionState = 'error';
      }
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'room_created') {
      this.activeAction = null;
      this.userId = msg.userId;
      this.sessionToken = msg.sessionToken;
      this.roomState = msg.roomState;
      this.pendingJoins = [];
      this.suggestions = [];
      this.log(`Created Listen Together room ${msg.roomState.roomCode}`, 'connect');
      this.emitSnapshot();
      this.callbacks.onRoomEntered?.(this.roomState, true);
      return;
    }

    if (msg.type === 'join_pending') {
      this.activeAction = null;
      this.pendingRequest = {
        roomCode: msg.roomCode,
        hostName: msg.hostName || 'Host',
        userId: msg.userId,
      };
      this.log(`Waiting for ${msg.hostName || 'Host'} to approve join...`, 'info');
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'join_rejected') {
      this.pendingRequest = null;
      this.roomState = null;
      this.sessionToken = null;
      this.connectionError = msg.reason || 'Join request declined.';
      this.log(this.connectionError, 'disconnect');
      this.closeSocketOnly();
      this.connectionState = 'disconnected';
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'join_approved' || msg.type === 'reconnected') {
      this.activeAction = null;
      this.pendingRequest = null;
      if (msg.type === 'reconnected') this.reconnectedCount += 1;
      if (msg.userId) this.userId = msg.userId;
      if (msg.sessionToken) this.sessionToken = msg.sessionToken;
      this.roomState = msg.roomState;
      this.log(
        msg.type === 'reconnected'
          ? `Restored room ${this.roomState.roomCode}`
          : `Joined room ${this.roomState.roomCode} hosted by ${this.roomState.hostName}`,
        'connect'
      );
      this.emitSnapshot();
      this.callbacks.onRoomEntered?.(this.roomState, this.isHost);
      return;
    }

    if (msg.type === 'join_request' && msg.user) {
      if (!this.pendingJoins.some((p) => p.userId === msg.user.userId)) {
        this.pendingJoins = [...this.pendingJoins, msg.user];
        this.log(`${msg.user.username} asked to join`, 'info');
        this.emitSnapshot();
      }
      return;
    }

    if (msg.type === 'join_request_cancelled' && msg.userId) {
      this.pendingJoins = this.pendingJoins.filter((p) => p.userId !== msg.userId);
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'user_joined' && this.roomState) {
      this.roomState = { ...this.roomState, users: msg.users || this.roomState.users };
      this.log(`${msg.user?.username || 'Someone'} joined the room`, 'connect');
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'user_left' && this.roomState) {
      this.roomState = { ...this.roomState, users: msg.users || this.roomState.users };
      this.log(`${msg.username || 'Guest'} ${msg.reason === 'kicked' ? 'was removed' : 'left the room'}`, 'disconnect');
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'user_connection_changed' && this.roomState) {
      this.roomState = { ...this.roomState, users: msg.users || this.roomState.users };
      this.log(`${msg.username || 'Peer'} ${msg.connected ? 'reconnected' : 'connection interrupted...'}`, msg.connected ? 'connect' : 'info');
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'kicked' || msg.type === 'room_closed') {
      const reason = msg.reason || 'Room ended.';
      this.roomState = null;
      this.pendingRequest = null;
      this.pendingJoins = [];
      this.suggestions = [];
      this.sessionToken = null;
      this.connectionError = reason;
      this.log(reason, 'disconnect');
      this.closeSocketOnly();
      this.connectionState = 'disconnected';
      this.emitSnapshot();
      this.callbacks.onRoomExited?.(reason);
      return;
    }

    if (msg.type === 'host_changed' && this.roomState) {
      const wasHost = this.isHost;
      this.roomState = {
        ...this.roomState,
        hostId: msg.newHostId,
        hostName: msg.hostName || this.roomState.hostName,
        users: msg.users || this.roomState.users,
      };
      this.pendingJoins = [];
      this.suggestions = [];
      this.log(`Host transferred to ${msg.hostName}`, 'info');
      this.emitSnapshot();
      this.callbacks.onHostTransferred?.(this.isHost, wasHost, this.roomState);
      return;
    }

    if (msg.type === 'settings_updated' && this.roomState) {
      const prevAllow = this.roomState.settings?.allowGuestControls;
      this.roomState = { ...this.roomState, settings: { ...this.roomState.settings, ...msg.settings } };
      if (!this.isHost && typeof msg.settings?.allowGuestControls === 'boolean' && msg.settings.allowGuestControls !== prevAllow) {
        this.log(
          msg.settings.allowGuestControls
            ? 'Host enabled Shared Controls (guests can control playback & playlists)'
            : 'Host switched to Host-Only Controls',
          'info'
        );
      }
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'playlists_updated' && this.roomState) {
      this.roomState = {
        ...this.roomState,
        revision: msg.revision ?? this.roomState.revision,
        playlists: Array.isArray(msg.playlists) ? msg.playlists : this.roomState.playlists,
      };
      if (msg.actorUserId && msg.actorUserId !== this.userId) {
        const label = msg.playlistName ? `"${msg.playlistName}"` : 'shared playlist';
        const verb = msg.action === 'delete'
          ? 'deleted'
          : msg.action === 'add_song'
            ? 'added a song to'
            : msg.action === 'remove_song'
              ? 'removed a song from'
              : msg.action === 'rename'
                ? 'renamed'
                : 'synced';
        this.log(`${msg.actorName || 'Peer'} ${verb} ${label}`, 'queue');
      }
      this.emitSnapshot();
      this.callbacks.onPlaylistsUpdated?.({
        action: msg.action,
        playlistId: msg.playlistId,
        playlistName: msg.playlistName,
        playlists: this.roomState.playlists || [],
        actorUserId: msg.actorUserId || null,
        clientToken: msg.clientToken || null,
      });
      return;
    }

    if (msg.type === 'suggestion_received' && msg.suggestion) {
      this.suggestions = [msg.suggestion, ...this.suggestions].slice(0, 30);
      this.log(`${msg.suggestion.fromUsername} suggested "${msg.suggestion.track?.title}"`, 'queue');
      this.emitSnapshot();
      return;
    }

    if (msg.type === 'suggestion_ack') {
      if (msg.status === 'accepted') {
        this.log(`Host ${msg.action === 'play_now' ? 'played' : 'queued'} your suggestion`, 'queue');
      } else if (msg.status === 'dismissed') {
        this.log('Host dismissed your suggestion', 'info');
      } else if (msg.status === 'pending') {
        this.log(`Suggested "${msg.track?.title || 'track'}" to Host`, 'queue');
      }
      return;
    }

    if (msg.type === 'track_changed' && this.roomState) {
      this.clearBarrierTimer();
      this.roomState = {
        ...this.roomState,
        currentTrack: msg.track,
        queue: Array.isArray(msg.queue) ? msg.queue : this.roomState.queue,
        revision: msg.revision ?? this.roomState.revision,
        isPlaying: Boolean(msg.isPlaying),
        positionMs: Number(msg.positionMs) || 0,
        serverTime: msg.serverTime || this.serverNowMs(),
      };
      this.emitSnapshot();
      this.callbacks.onTrackChanged?.({
        track: msg.track,
        queue: this.roomState.queue,
        revision: this.roomState.revision,
        barrier: Boolean(msg.barrier),
        isPlaying: Boolean(msg.isPlaying),
        positionSec: (Number(msg.positionMs) || 0) / 1000,
        actorUserId: msg.actorUserId || null,
        actorName: msg.actorName || null,
        clientToken: msg.clientToken || null,
      });
      return;
    }

    if (msg.type === 'buffer_complete' && this.roomState) {
      this.clearBarrierTimer();
      if (Number(msg.revision) !== this.roomState.revision) return;
      const delayMs = Math.max(0, Math.min(2500, (msg.startAtServerMs || this.serverNowMs()) - this.serverNowMs()));
      this.roomState = {
        ...this.roomState,
        isPlaying: true,
        positionMs: msg.startPositionMs || 0,
        serverTime: msg.startAtServerMs || this.serverNowMs(),
      };
      this.emitSnapshot();
      this.barrierStartTimer = setTimeout(() => {
        this.barrierStartTimer = null;
        this.callbacks.onBarrierComplete?.(this.roomState.revision, (msg.startPositionMs || 0) / 1000);
      }, delayMs);
      return;
    }

    if (msg.type === 'playback_sync' && this.roomState) {
      if (msg.action === 'pause') this.clearBarrierTimer();
      this.roomState = {
        ...this.roomState,
        revision: msg.revision ?? this.roomState.revision,
        isPlaying: typeof msg.isPlaying === 'boolean' ? msg.isPlaying : this.roomState.isPlaying,
        positionMs: Number.isFinite(Number(msg.positionMs)) ? Number(msg.positionMs) : this.roomState.positionMs,
        volume: typeof msg.volume === 'number' ? msg.volume : this.roomState.volume,
        queue: Array.isArray(msg.queue) ? msg.queue : this.roomState.queue,
        serverTime: msg.serverTime || this.serverNowMs(),
      };
      this.emitSnapshot();
      this.callbacks.onPlaybackSync?.({
        action: msg.action,
        isPlaying: this.roomState.isPlaying,
        positionSec: this.projectedPositionSec(this.roomState),
        queue: msg.queue,
        volume: this.roomState.volume,
        actorUserId: msg.actorUserId || null,
        actorName: msg.actorName || null,
        clientToken: msg.clientToken || null,
      });
    }
  }

  // ── Public Room Actions ─────────────────────────────────────────────────────
  createRoom({ serverUrl, username, autoApprove = false, allowGuestControls = true }) {
    this.username = String(username || '').trim();
    this.activeAction = null;
    this.roomState = null;
    this.sessionToken = null;
    return this.connectAndRun(serverUrl, 'create', {
      username: this.username,
      settings: {
        autoApprove: Boolean(autoApprove),
        allowGuestControls: Boolean(allowGuestControls),
      },
    });
  }

  joinRoom({ serverUrl, roomCode, username }) {
    const cleanCode = normalizeRoomCode(roomCode);
    if (!cleanCode) {
      this.connectionError = 'Enter a valid Room Code.';
      this.emitSnapshot();
      return false;
    }
    this.username = String(username || '').trim();
    this.activeAction = null;
    this.roomState = null;
    this.sessionToken = null;
    return this.connectAndRun(serverUrl, 'join', {
      roomCode: cleanCode,
      username: this.username,
    });
  }

  cancelJoin() {
    if (this.pendingRequest) {
      this.send({ type: 'cancel_join', reqId: this.nextReqId(), roomCode: this.pendingRequest.roomCode });
      this.pendingRequest = null;
    }
    this.clearReconnectTimer();
    this.closeSocketOnly();
    this.connectionState = 'disconnected';
    this.emitSnapshot();
  }

  leaveRoom() {
    if (this.roomState) {
      this.send({ type: 'leave_room', reqId: this.nextReqId() });
    }
    this.roomState = null;
    this.pendingRequest = null;
    this.pendingJoins = [];
    this.suggestions = [];
    this.sessionToken = null;
    this.activeAction = null;
    this.connectionError = '';
    this.clearReconnectTimer();
    this.closeSocketOnly();
    this.connectionState = 'disconnected';
    this.emitSnapshot();
    this.callbacks.onRoomExited?.('Left room.');
  }

  approveJoin(userId, approved = true, reason = '') {
    this.pendingJoins = this.pendingJoins.filter((p) => p.userId !== userId);
    this.send({ type: 'approve_join', reqId: this.nextReqId(), userId, approved: Boolean(approved), reason });
    this.emitSnapshot();
  }

  kickUser(userId, reason = '') {
    this.send({ type: 'kick_user', reqId: this.nextReqId(), userId, reason });
  }

  transferHost(newHostId) {
    this.send({ type: 'transfer_host', reqId: this.nextReqId(), newHostId });
  }

  updateRoomSettings(settings) {
    if (!this.isHost) return;
    this.send({ type: 'update_settings', reqId: this.nextReqId(), settings });
  }

  publishTrack(song, upcomingList = [], { positionSec = 0, useBarrier = true, clientToken = null } = {}) {
    if (!this.canControl) return;
    const track = toTrackPayload(song);
    if (!track) return;
    const queue = (upcomingList || []).map(toTrackPayload).filter((q) => q && q.videoId !== track.videoId);
    this.hostSeq += 1;
    this.send({
      type: 'playback_action',
      reqId: this.nextReqId(),
      action: 'change_track',
      track,
      queue,
      positionMs: Math.max(0, Math.round((positionSec || 0) * 1000)),
      useBarrier: Boolean(useBarrier),
      isPlaying: !useBarrier,
      hostSeq: this.hostSeq,
      clientToken,
    });
  }

  signalBufferReady(revision) {
    this.send({ type: 'buffer_ready', revision: revision ?? this.roomState?.revision });
  }

  publishPlayPause(isPlaying, positionSec = 0, clientToken = null) {
    if (!this.canControl || !this.roomState?.currentTrack) return;
    this.hostSeq += 1;
    this.send({
      type: 'playback_action',
      reqId: this.nextReqId(),
      action: isPlaying ? 'play' : 'pause',
      positionMs: Math.max(0, Math.round((positionSec || 0) * 1000)),
      hostSeq: this.hostSeq,
      clientToken,
    });
  }

  publishSeek(positionSec = 0, clientToken = null) {
    if (!this.canControl || !this.roomState?.currentTrack) return;
    this.hostSeq += 1;
    this.send({
      type: 'playback_action',
      reqId: this.nextReqId(),
      action: 'seek',
      positionMs: Math.max(0, Math.round((positionSec || 0) * 1000)),
      hostSeq: this.hostSeq,
      clientToken,
    });
  }

  publishQueue(upcomingList = [], clientToken = null) {
    if (!this.canControl) return;
    const queue = (upcomingList || []).map(toTrackPayload).filter(Boolean);
    this.hostSeq += 1;
    this.send({
      type: 'playback_action',
      reqId: this.nextReqId(),
      action: 'sync_queue',
      queue,
      hostSeq: this.hostSeq,
      clientToken,
    });
  }

  publishVolume(volume, clientToken = null) {
    if (!this.canControl) return;
    this.send({
      type: 'playback_action',
      reqId: this.nextReqId(),
      action: 'sync_volume',
      volume,
      clientToken,
    });
  }

  publishPlaylistUpsert(playlist, clientToken = null) {
    if (!this.canControl || !playlist?.id) return;
    const items = (playlist.items || []).map(toTrackPayload).filter(Boolean);
    this.send({
      type: 'playlist_action',
      reqId: this.nextReqId(),
      action: 'upsert',
      playlist: {
        id: String(playlist.id),
        name: String(playlist.name || 'Shared Playlist'),
        description: String(playlist.description || ''),
        updatedAt: playlist.updatedAt || Date.now(),
        items,
      },
      clientToken,
    });
  }

  publishPlaylistDelete(playlistId, clientToken = null) {
    if (!this.canControl || !playlistId) return;
    this.send({
      type: 'playlist_action',
      reqId: this.nextReqId(),
      action: 'delete',
      playlistId: String(playlistId),
      clientToken,
    });
  }

  publishPlaylistRename(playlistId, name, description, clientToken = null) {
    if (!this.canControl || !playlistId) return;
    this.send({
      type: 'playlist_action',
      reqId: this.nextReqId(),
      action: 'rename',
      playlistId: String(playlistId),
      name,
      description,
      clientToken,
    });
  }

  publishPlaylistAddSong(playlistId, song, playlistName = '', clientToken = null) {
    if (!this.canControl || !playlistId) return;
    const track = toTrackPayload(song);
    if (!track) return;
    this.send({
      type: 'playlist_action',
      reqId: this.nextReqId(),
      action: 'add_song',
      playlistId: String(playlistId),
      playlistName,
      track,
      clientToken,
    });
  }

  publishPlaylistRemoveSong(playlistId, songId, clientToken = null) {
    if (!this.canControl || !playlistId || !songId) return;
    this.send({
      type: 'playlist_action',
      reqId: this.nextReqId(),
      action: 'remove_song',
      playlistId: String(playlistId),
      videoId: String(songId),
      clientToken,
    });
  }

  publishPlaylistReorder(playlistId, orderedSongIds = [], clientToken = null) {
    if (!this.canControl || !playlistId || !Array.isArray(orderedSongIds)) return;
    this.send({
      type: 'playlist_action',
      reqId: this.nextReqId(),
      action: 'reorder',
      playlistId: String(playlistId),
      orderedSongIds,
      clientToken,
    });
  }

  suggestTrack(song) {
    const track = toTrackPayload(song);
    if (!track || !this.roomState) return;
    this.send({ type: 'suggest_track', reqId: this.nextReqId(), track });
  }

  respondSuggestion(suggestionId, action = 'queue') {
    const target = this.suggestions.find((s) => s.suggestionId === suggestionId);
    this.suggestions = this.suggestions.filter((s) => s.suggestionId !== suggestionId);
    this.send({ type: 'respond_suggestion', reqId: this.nextReqId(), suggestionId, action });
    this.emitSnapshot();
    return target;
  }

  dispose() {
    this.disposed = true;
    this.leaveRoom();
  }
}
