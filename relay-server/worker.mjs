// Standalone Cloudflare Workers + Durable Objects Listen Together Relay Server
// Deploy free with: cd relay-server && npx wrangler deploy

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BARRIER_TIMEOUT_MS = 15000;
const HOST_GRACE_MS = 30000;
const GUEST_GRACE_MS = 30000;
const MAX_QUEUE_LEN = 250;
const MAX_PLAYLISTS = 40;
const MAX_PLAYLIST_ITEMS = 150;

function randomId(prefix = 'id') {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

function generateRoomCode(len = 8) {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return out;
}

function normalizeRoomCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

function sanitizeTrack(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const videoId = String(raw.videoId || raw.id || '').trim();
  if (!videoId || videoId.length > 255 || /[\\/:*?"<>|\r\n\t\0]|\.\./.test(videoId)) return null;
  const title = String(raw.title || 'Unknown').trim().slice(0, 200) || 'Unknown';
  const artist = String(raw.artist || raw.channel || 'YouTube Music').trim().slice(0, 160);
  const duration = Number.isFinite(Number(raw.duration)) && Number(raw.duration) >= 0 ? Number(raw.duration) : 0;
  const thumbnail = typeof raw.thumbnail === 'string' && /^https?:\/\//i.test(raw.thumbnail)
    ? raw.thumbnail.slice(0, 500)
    : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  return { videoId, title, artist, channel: artist, duration, thumbnail };
}

function sanitizePlaylistId(raw) {
  return String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
}

function sanitizePlaylist(raw, fallbackAuthor = '') {
  if (!raw || typeof raw !== 'object') return null;
  const id = sanitizePlaylistId(raw.id) || randomId('pl');
  const name = String(raw.name || 'Shared Playlist').trim().slice(0, 80) || 'Shared Playlist';
  const description = String(raw.description || '').trim().slice(0, 240);
  const items = Array.isArray(raw.items)
    ? raw.items.map(sanitizeTrack).filter(Boolean).slice(0, MAX_PLAYLIST_ITEMS)
    : [];
  return {
    id,
    name,
    description,
    createdBy: String(raw.createdBy || fallbackAuthor || '').trim().slice(0, 32),
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : Date.now(),
    items,
  };
}

export class ListenTogetherRelayDO {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.rooms = new Map();
    this.clients = new Map();
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response(
        JSON.stringify({
          service: 'NatureSide Listen Together Relay',
          protocol: 'ns-lt-v1',
          rooms: this.rooms.size,
          connections: this.clients.size,
        }),
        { status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } }
      );
    }

    if (url.pathname !== '/ws' && url.pathname !== '/') {
      return new Response('WebSocket endpoint is /ws', { status: 404 });
    }

    const pair = new WebSocketPair();
    const [clientSock, serverSock] = Object.values(pair);
    serverSock.accept();

    const client = {
      id: randomId('c'),
      ws: serverSock,
      userId: null,
      username: null,
      roomCode: null,
      sessionToken: null,
      pendingRoomCode: null,
      pendingUserId: null,
    };
    this.clients.set(client.id, client);

    serverSock.addEventListener('message', (evt) => {
      if (typeof evt.data === 'string' && evt.data.length <= 512 * 1024) {
        this.handleMessage(client, evt.data);
      }
    });
    serverSock.addEventListener('close', () => this.handleDisconnect(client));
    serverSock.addEventListener('error', () => this.handleDisconnect(client));

    return new Response(null, { status: 101, webSocket: clientSock });
  }

  send(client, obj) {
    if (!client?.ws || client.ws.readyState !== 1) return false;
    try {
      client.ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  broadcast(room, obj, excludeUserId = null) {
    const raw = JSON.stringify(obj);
    for (const member of room.users.values()) {
      if (excludeUserId && member.userId === excludeUserId) continue;
      if (member.ws && member.ws.readyState === 1) {
        try { member.ws.send(raw); } catch {}
      }
    }
  }

  serializeUsers(room) {
    return Array.from(room.users.values()).map((u) => ({
      userId: u.userId,
      username: u.username,
      isHost: u.userId === room.hostId,
      connected: Boolean(u.ws && u.ws.readyState === 1),
    }));
  }

  projectedPos(room) {
    const base = Math.max(0, Number(room.positionMs) || 0);
    if (!room.isPlaying || !room.lastUpdateMs) return base;
    const next = base + Math.max(0, Date.now() - room.lastUpdateMs);
    const maxMs = room.currentTrack?.duration ? room.currentTrack.duration * 1000 : Infinity;
    return Math.min(maxMs, next);
  }

  serializeRoom(room) {
    return {
      roomCode: room.roomCode,
      hostId: room.hostId,
      hostName: room.users.get(room.hostId)?.username || room.hostName || 'Host',
      users: this.serializeUsers(room),
      currentTrack: room.currentTrack,
      isPlaying: room.isPlaying,
      positionMs: this.projectedPos(room),
      volume: room.volume,
      revision: room.revision,
      queue: room.queue,
      playlists: room.playlists,
      settings: room.settings,
      serverTime: Date.now(),
    };
  }

  closeRoom(room, reason = 'Host closed the room.') {
    if (room.barrierTimer) clearTimeout(room.barrierTimer);
    if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
    if (room.guestGraceTimers) {
      for (const timer of room.guestGraceTimers.values()) clearTimeout(timer);
      room.guestGraceTimers.clear();
    }
    this.broadcast(room, { type: 'room_closed', roomCode: room.roomCode, reason });
    for (const req of room.pendingJoins.values()) {
      this.send(req.client, { type: 'join_rejected', roomCode: room.roomCode, reason });
      req.client.pendingRoomCode = null;
    }
    room.pendingJoins.clear();
    for (const member of room.users.values()) {
      member.roomCode = null;
      member.userId = null;
      member.sessionToken = null;
    }
    room.users.clear();
    this.rooms.delete(room.roomCode);
  }

  completeBarrier(room, reason = 'all_ready') {
    if (!room.pendingBarrier) return;
    const { revision, trackId } = room.pendingBarrier;
    if (room.barrierTimer) clearTimeout(room.barrierTimer);
    room.barrierTimer = null;
    room.pendingBarrier = null;
    room.isPlaying = true;
    room.positionMs = 0;
    const startAtServerMs = Date.now() + 260;
    room.lastUpdateMs = startAtServerMs;
    this.broadcast(room, {
      type: 'buffer_complete',
      revision,
      trackId,
      startPositionMs: 0,
      startAtServerMs,
      serverTime: Date.now(),
      reason,
    });
  }

  removeMember(room, userId, reason = 'left') {
    const member = room.users.get(userId);
    if (!member) return;
    if (room.guestGraceTimers?.has(userId)) {
      clearTimeout(room.guestGraceTimers.get(userId));
      room.guestGraceTimers.delete(userId);
    }
    member.roomCode = null;
    member.userId = null;
    member.sessionToken = null;
    room.users.delete(userId);
    room.actorSeqs?.delete(userId);
    if (userId === room.hostId) {
      this.closeRoom(room, 'Host left the room.');
      return;
    }
    this.broadcast(room, {
      type: 'user_left',
      userId,
      username: member.username,
      reason,
      users: this.serializeUsers(room),
    });
    if (room.pendingBarrier) {
      const ready = Array.from(room.users.values()).every((u) => !u.ws || room.pendingBarrier.readySet.has(u.userId));
      if (ready) this.completeBarrier(room, 'member_left');
    }
  }

  approvePending(room, req, approved, reason = '') {
    room.pendingJoins.delete(req.userId);
    req.client.pendingRoomCode = null;
    req.client.pendingUserId = null;
    if (!approved || !req.client.ws || req.client.ws.readyState !== 1) {
      this.send(req.client, { type: 'join_rejected', roomCode: room.roomCode, reason: reason || 'Host declined.' });
      return;
    }
    const sessionToken = randomId('tok');
    req.client.userId = req.userId;
    req.client.username = req.username;
    req.client.roomCode = room.roomCode;
    req.client.sessionToken = sessionToken;
    room.users.set(req.userId, req.client);
    this.send(req.client, {
      type: 'join_approved',
      reqId: req.reqId,
      userId: req.userId,
      sessionToken,
      roomState: this.serializeRoom(room),
    });
    this.broadcast(
      room,
      { type: 'user_joined', user: { userId: req.userId, username: req.username, isHost: false, connected: true }, users: this.serializeUsers(room) },
      req.userId
    );
  }

  handleDisconnect(client) {
    this.clients.delete(client.id);
    if (client.pendingRoomCode) {
      const pr = this.rooms.get(client.pendingRoomCode);
      if (pr && pr.pendingJoins.delete(client.pendingUserId)) {
        this.send(pr.users.get(pr.hostId), { type: 'join_request_cancelled', userId: client.pendingUserId });
      }
      client.pendingRoomCode = null;
    }
    if (!client.roomCode || !client.userId) return;
    const room = this.rooms.get(client.roomCode);
    if (!room) return;
    const member = room.users.get(client.userId);
    if (member !== client) return;
    member.ws = null;
    if (client.userId === room.hostId) {
      this.broadcast(room, { type: 'host_disconnected_grace', graceMs: HOST_GRACE_MS }, client.userId);
      if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
      room.hostGraceTimer = setTimeout(() => {
        const cur = room.users.get(room.hostId);
        if (!cur || !cur.ws) this.closeRoom(room, 'Host lost connection.');
      }, HOST_GRACE_MS);
    } else {
      this.broadcast(room, {
        type: 'user_connection_changed',
        userId: client.userId,
        username: member.username,
        connected: false,
        users: this.serializeUsers(room),
      }, client.userId);
      if (room.pendingBarrier) {
        const connected = Array.from(room.users.values()).filter((u) => u.ws && u.ws.readyState === 1);
        if (connected.length > 0 && connected.every((u) => room.pendingBarrier.readySet.has(u.userId))) {
          this.completeBarrier(room, 'member_reconnecting');
        }
      }
      if (room.guestGraceTimers.has(client.userId)) clearTimeout(room.guestGraceTimers.get(client.userId));
      const disconnectedId = client.userId;
      const timer = setTimeout(() => {
        room.guestGraceTimers.delete(disconnectedId);
        const curMember = room.users.get(disconnectedId);
        if (!curMember || !curMember.ws) this.removeMember(room, disconnectedId, 'disconnected');
      }, GUEST_GRACE_MS);
      room.guestGraceTimers.set(disconnectedId, timer);
    }
  }

  handleMessage(client, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg?.type) return;
    const reqId = msg.reqId || null;

    if (msg.type === 'hello') {
      this.send(client, {
        type: 'server_hello',
        protocolVersion: 1,
        capabilities: ['request_id', 'host_sequence', 'drift_report', 'suggestion_ack', 'replace_queue', 'track_revision'],
        serverTime: Date.now(),
      });
      return;
    }

    if (msg.type === 'ping') {
      this.send(client, { type: 'pong', t0: msg.t0, serverTime: Date.now(), reqId });
      return;
    }

    if (msg.type === 'create_room') {
      if (client.roomCode && this.rooms.has(client.roomCode)) {
        this.removeMember(this.rooms.get(client.roomCode), client.userId, 'new_room');
      }
      const username = String(msg.username || '').trim().slice(0, 32);
      if (!username) {
        this.send(client, { type: 'error', reqId, code: 'username_required', message: 'Enter a username first.' });
        return;
      }
      let code = generateRoomCode(8);
      while (this.rooms.has(code)) code = generateRoomCode(8);
      const userId = randomId('u');
      const sessionToken = randomId('tok');
      const room = {
        roomCode: code,
        hostId: userId,
        hostName: username,
        users: new Map([[userId, client]]),
        pendingJoins: new Map(),
        suggestions: new Map(),
        currentTrack: null,
        queue: [],
        playlists: [],
        isPlaying: false,
        positionMs: 0,
        lastUpdateMs: Date.now(),
        volume: 1,
        revision: 1,
        hostSeq: 0,
        actorSeqs: new Map(),
        pendingBarrier: null,
        barrierTimer: null,
        hostGraceTimer: null,
        guestGraceTimers: new Map(),
        settings: {
          autoApprove: Boolean(msg.settings?.autoApprove),
          allowGuestControls: msg.settings?.allowGuestControls !== false,
        },
      };
      this.rooms.set(code, room);
      client.userId = userId;
      client.username = username;
      client.roomCode = code;
      client.sessionToken = sessionToken;
      this.send(client, { type: 'room_created', reqId, userId, sessionToken, roomState: this.serializeRoom(room) });
      return;
    }

    if (msg.type === 'join_room') {
      const code = normalizeRoomCode(msg.roomCode);
      const username = String(msg.username || '').trim().slice(0, 32);
      if (!username) return this.send(client, { type: 'error', reqId, code: 'username_required', message: 'Enter a username first.' });
      const room = this.rooms.get(code);
      if (!room) return this.send(client, { type: 'error', reqId, code: 'room_not_found', message: `Room ${code} was not found.` });
      const pendingUserId = randomId('u');
      const reqEntry = { userId: pendingUserId, username, client, reqId, requestedAt: Date.now() };
      room.pendingJoins.set(pendingUserId, reqEntry);
      client.pendingRoomCode = code;
      client.pendingUserId = pendingUserId;
      if (room.settings.autoApprove) return this.approvePending(room, reqEntry, true);
      this.send(client, { type: 'join_pending', reqId, roomCode: code, userId: pendingUserId, hostName: room.users.get(room.hostId)?.username || room.hostName });
      this.send(room.users.get(room.hostId), { type: 'join_request', user: { userId: pendingUserId, username } });
      return;
    }

    if (msg.type === 'cancel_join') {
      if (client.pendingRoomCode) {
        const room = this.rooms.get(client.pendingRoomCode);
        if (room && room.pendingJoins.delete(client.pendingUserId)) {
          this.send(room.users.get(room.hostId), { type: 'join_request_cancelled', userId: client.pendingUserId });
        }
        client.pendingRoomCode = null;
        client.pendingUserId = null;
      }
      return;
    }

    if (msg.type === 'reconnect_room') {
      const room = this.rooms.get(normalizeRoomCode(msg.roomCode));
      const existing = room?.users.get(msg.userId);
      if (!room || !existing || existing.sessionToken !== msg.sessionToken) {
        return this.send(client, { type: 'error', reqId, code: 'session_invalid', message: 'Session expired. Rejoin room.' });
      }
      if (room.hostGraceTimer && msg.userId === room.hostId) {
        clearTimeout(room.hostGraceTimer);
        room.hostGraceTimer = null;
      }
      if (room.guestGraceTimers?.has(msg.userId)) {
        clearTimeout(room.guestGraceTimers.get(msg.userId));
        room.guestGraceTimers.delete(msg.userId);
      }
      client.userId = existing.userId;
      client.username = existing.username;
      client.roomCode = room.roomCode;
      client.sessionToken = existing.sessionToken;
      room.users.set(client.userId, client);
      this.send(client, { type: 'reconnected', reqId, roomState: this.serializeRoom(room) });
      if (client.userId !== room.hostId) {
        this.broadcast(room, {
          type: 'user_connection_changed',
          userId: client.userId,
          username: client.username,
          connected: true,
          users: this.serializeUsers(room),
        }, client.userId);
      }
      return;
    }

    const room = client.roomCode ? this.rooms.get(client.roomCode) : null;
    if (!room) return this.send(client, { type: 'error', reqId, code: 'not_in_room', message: 'Not connected to any room.' });

    if (msg.type === 'leave_room') {
      this.removeMember(room, client.userId, 'left');
      this.send(client, { type: 'left_room', reqId });
      return;
    }
    if (msg.type === 'approve_join' && client.userId === room.hostId) {
      const pending = room.pendingJoins.get(msg.userId);
      if (pending) this.approvePending(room, pending, Boolean(msg.approved), msg.reason);
      return;
    }
    if (msg.type === 'kick_user' && client.userId === room.hostId) {
      const target = room.users.get(msg.userId);
      if (target && target.userId !== room.hostId) {
        this.send(target, { type: 'kicked', reason: msg.reason || 'Removed by Host.' });
        this.removeMember(room, target.userId, 'kicked');
      }
      return;
    }
    if (msg.type === 'transfer_host' && client.userId === room.hostId) {
      const target = room.users.get(msg.newHostId);
      if (target?.ws) {
        room.hostId = target.userId;
        room.hostName = target.username;
        this.broadcast(room, { type: 'host_changed', reqId, newHostId: target.userId, hostName: target.username, users: this.serializeUsers(room) });
      }
      return;
    }
    if (msg.type === 'update_settings' && client.userId === room.hostId) {
      if (typeof msg.settings?.autoApprove === 'boolean') room.settings.autoApprove = msg.settings.autoApprove;
      if (typeof msg.settings?.allowGuestControls === 'boolean') room.settings.allowGuestControls = msg.settings.allowGuestControls;
      this.broadcast(room, { type: 'settings_updated', settings: room.settings });
      return;
    }
    if (msg.type === 'buffer_ready' && room.pendingBarrier && Number(msg.revision) === room.pendingBarrier.revision) {
      room.pendingBarrier.readySet.add(client.userId);
      const ready = Array.from(room.users.values()).every((u) => !u.ws || room.pendingBarrier.readySet.has(u.userId));
      if (ready) this.completeBarrier(room, 'all_ready');
      return;
    }
    if (msg.type === 'suggest_track') {
      const track = sanitizeTrack(msg.track);
      if (!track) return;
      const suggestionId = randomId('sug');
      const suggestion = { suggestionId, fromUserId: client.userId, fromUsername: client.username, track, ts: Date.now() };
      room.suggestions.set(suggestionId, suggestion);
      if (room.suggestions.size > 50) room.suggestions.delete(room.suggestions.keys().next().value);
      this.send(room.users.get(room.hostId), { type: 'suggestion_received', suggestion });
      this.send(client, { type: 'suggestion_ack', reqId, suggestionId, status: 'pending', track });
      return;
    }
    if (msg.type === 'respond_suggestion' && client.userId === room.hostId) {
      const sug = room.suggestions.get(msg.suggestionId);
      if (!sug) return;
      room.suggestions.delete(msg.suggestionId);
      this.send(room.users.get(sug.fromUserId), {
        type: 'suggestion_ack',
        suggestionId: sug.suggestionId,
        status: msg.action === 'dismiss' ? 'dismissed' : 'accepted',
        action: msg.action,
      });
      return;
    }
    if (msg.type === 'playlist_action') {
      const canControl = client.userId === room.hostId || Boolean(room.settings?.allowGuestControls);
      if (!canControl) {
        return this.send(client, { type: 'error', reqId, code: 'host_only', message: 'Only the Host can modify shared playlists right now.' });
      }
      const action = String(msg.action || '');
      let touchedName = '';
      let touchedId = sanitizePlaylistId(msg.playlistId || msg.playlist?.id);
      if (action === 'upsert') {
        const pl = sanitizePlaylist(msg.playlist, client.username);
        if (!pl) return;
        touchedId = pl.id;
        touchedName = pl.name;
        const idx = room.playlists.findIndex((p) => p.id === pl.id);
        if (idx >= 0) room.playlists.splice(idx, 1);
        room.playlists.unshift(pl);
        if (room.playlists.length > MAX_PLAYLISTS) room.playlists.length = MAX_PLAYLISTS;
      } else if (action === 'delete') {
        if (!touchedId) return;
        const existing = room.playlists.find((p) => p.id === touchedId);
        touchedName = existing?.name || '';
        room.playlists = room.playlists.filter((p) => p.id !== touchedId);
      } else if (action === 'rename') {
        if (!touchedId) return;
        const pl = room.playlists.find((p) => p.id === touchedId);
        if (!pl) return;
        const nextName = String(msg.name || '').trim().slice(0, 80);
        if (nextName) pl.name = nextName;
        if (typeof msg.description === 'string') pl.description = msg.description.trim().slice(0, 240);
        pl.updatedAt = Date.now();
        touchedName = pl.name;
      } else if (action === 'add_song') {
        if (!touchedId) return;
        const track = sanitizeTrack(msg.track);
        if (!track) return;
        let pl = room.playlists.find((p) => p.id === touchedId);
        if (!pl && msg.playlistName) {
          pl = sanitizePlaylist({ id: touchedId, name: msg.playlistName, items: [] }, client.username);
          if (pl) {
            room.playlists.unshift(pl);
            if (room.playlists.length > MAX_PLAYLISTS) room.playlists.length = MAX_PLAYLISTS;
          }
        }
        if (!pl) return;
        if (!pl.items.some((i) => i.videoId === track.videoId) && pl.items.length < MAX_PLAYLIST_ITEMS) pl.items.push(track);
        pl.updatedAt = Date.now();
        touchedName = pl.name;
      } else if (action === 'remove_song') {
        if (!touchedId) return;
        const pl = room.playlists.find((p) => p.id === touchedId);
        const targetVid = String(msg.videoId || '').trim();
        if (!pl || !targetVid) return;
        pl.items = pl.items.filter((i) => i.videoId !== targetVid);
        pl.updatedAt = Date.now();
        touchedName = pl.name;
      } else if (action === 'reorder') {
        if (!touchedId || !Array.isArray(msg.orderedSongIds)) return;
        const pl = room.playlists.find((p) => p.id === touchedId);
        if (!pl) return;
        const byId = new Map(pl.items.map((i) => [i.videoId, i]));
        const nextItems = [];
        for (const id of msg.orderedSongIds) {
          const item = byId.get(String(id));
          if (item) {
            nextItems.push(item);
            byId.delete(String(id));
          }
        }
        for (const rest of byId.values()) nextItems.push(rest);
        pl.items = nextItems;
        pl.updatedAt = Date.now();
        touchedName = pl.name;
      } else {
        return;
      }
      room.revision += 1;
      this.broadcast(room, {
        type: 'playlists_updated',
        reqId,
        action,
        playlistId: touchedId,
        playlistName: touchedName,
        playlists: room.playlists,
        revision: room.revision,
        actorUserId: client.userId,
        actorName: client.username,
        clientToken: msg.clientToken || null,
        serverTime: Date.now(),
      });
      return;
    }

    if (msg.type === 'playback_action') {
      const canControl = client.userId === room.hostId || Boolean(room.settings?.allowGuestControls);
      if (!canControl) {
        return this.send(client, { type: 'error', reqId, code: 'host_only', message: 'Host locked controls to Host-only mode.' });
      }
      if (typeof msg.hostSeq === 'number') {
        const prevActorSeq = room.actorSeqs.get(client.userId) ?? -1;
        if (msg.hostSeq < prevActorSeq) return;
        room.actorSeqs.set(client.userId, msg.hostSeq);
      }
      if (msg.action === 'change_track') {
        const track = sanitizeTrack(msg.track);
        if (!track) return;
        room.currentTrack = track;
        room.queue = Array.isArray(msg.queue) ? msg.queue.map(sanitizeTrack).filter(Boolean).slice(0, MAX_QUEUE_LEN) : room.queue;
        room.revision += 1;
        room.positionMs = Math.max(0, Number(msg.positionMs) || 0);
        room.lastUpdateMs = Date.now();
        if (room.barrierTimer) { clearTimeout(room.barrierTimer); room.barrierTimer = null; }
        const connectedCount = Array.from(room.users.values()).filter((u) => u.ws && u.ws.readyState === 1).length;
        const useBarrier = msg.useBarrier !== false && connectedCount > 1;
        room.isPlaying = !useBarrier && msg.isPlaying !== false;
        room.pendingBarrier = useBarrier ? { revision: room.revision, trackId: track.videoId, readySet: new Set() } : null;
        if (useBarrier) room.barrierTimer = setTimeout(() => this.completeBarrier(room, 'timeout'), BARRIER_TIMEOUT_MS);
        this.broadcast(room, {
          type: 'track_changed',
          reqId,
          revision: room.revision,
          track: room.currentTrack,
          queue: room.queue,
          barrier: useBarrier,
          barrierTimeoutMs: BARRIER_TIMEOUT_MS,
          isPlaying: room.isPlaying,
          positionMs: room.positionMs,
          actorUserId: client.userId,
          actorName: client.username,
          clientToken: msg.clientToken || null,
          serverTime: Date.now(),
        });
      } else {
        if (msg.action === 'pause' && room.pendingBarrier) {
          if (room.barrierTimer) { clearTimeout(room.barrierTimer); room.barrierTimer = null; }
          room.pendingBarrier = null;
        }
        if (msg.action === 'play') room.isPlaying = true;
        if (msg.action === 'pause') room.isPlaying = false;
        if (Number.isFinite(Number(msg.positionMs)) && Number(msg.positionMs) >= 0) {
          room.positionMs = Number(msg.positionMs);
          room.lastUpdateMs = Date.now();
        }
        if (msg.action === 'sync_queue' && Array.isArray(msg.queue)) {
          room.queue = msg.queue.map(sanitizeTrack).filter(Boolean).slice(0, MAX_QUEUE_LEN);
        }
        if (msg.action === 'sync_volume' && Number.isFinite(Number(msg.volume))) {
          room.volume = Math.max(0, Math.min(1, Number(msg.volume)));
        }
        room.revision += 1;
        this.broadcast(room, {
          type: 'playback_sync',
          reqId,
          action: msg.action,
          revision: room.revision,
          isPlaying: room.isPlaying,
          positionMs: this.projectedPos(room),
          queue: msg.action === 'sync_queue' ? room.queue : undefined,
          volume: room.volume,
          actorUserId: client.userId,
          actorName: client.username,
          clientToken: msg.clientToken || null,
          serverTime: Date.now(),
        });
      }
    }
  }
}

export default {
  async fetch(request, env) {
    const id = env.LISTEN_TOGETHER_RELAY.idFromName('natureside-relay-v1');
    const stub = env.LISTEN_TOGETHER_RELAY.get(id);
    return stub.fetch(request);
  },
};
