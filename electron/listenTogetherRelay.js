const crypto = require('crypto');

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_FRAME_BYTES = 512 * 1024;
const BARRIER_TIMEOUT_MS = 15000;
const HOST_GRACE_MS = 30000;
const GUEST_GRACE_MS = 30000;
const MAX_QUEUE_LEN = 250;
const MAX_PLAYLISTS = 40;
const MAX_PLAYLIST_ITEMS = 150;

function generateRoomCode(len = 8) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
  }
  return out;
}

function normalizeRoomCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

function makeId(prefix = 'u') {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

function sanitizeTrack(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const videoId = String(raw.videoId || raw.id || '').trim();
  if (!videoId || videoId.length > 255 || /[\\/:*?"<>|\r\n\t\0]|\.\./.test(videoId)) {
    return null;
  }
  const title = String(raw.title || 'Unknown').trim().slice(0, 200) || 'Unknown';
  const artist = String(raw.artist || raw.channel || 'YouTube Music').trim().slice(0, 160);
  const duration = Number.isFinite(Number(raw.duration)) && Number(raw.duration) >= 0 ? Number(raw.duration) : 0;
  const thumbnail = typeof raw.thumbnail === 'string' && /^https?:\/\//i.test(raw.thumbnail)
    ? raw.thumbnail.slice(0, 500)
    : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  return {
    videoId,
    title,
    artist,
    channel: artist,
    duration,
    thumbnail,
  };
}

function sanitizePlaylistId(raw) {
  return String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
}

function sanitizePlaylist(raw, fallbackAuthor = '') {
  if (!raw || typeof raw !== 'object') return null;
  const id = sanitizePlaylistId(raw.id) || makeId('pl');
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

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function attachWebSocketConnection(socket, onMessage, onClose) {
  let rx = Buffer.alloc(0);
  let fragOpcode = null;
  let fragChunks = [];
  let fragLen = 0;
  let closed = false;

  const sendRaw = (opcode, buf) => {
    if (closed || socket.destroyed) return false;
    try {
      socket.write(encodeWsFrame(opcode, buf));
      return true;
    } catch {
      return false;
    }
  };

  const close = (code = 1000) => {
    if (closed) return;
    closed = true;
    try {
      const b = Buffer.allocUnsafe(2);
      b.writeUInt16BE(code, 0);
      socket.write(encodeWsFrame(0x8, b));
    } catch { /* ignore */ }
    try { socket.end(); } catch { /* ignore */ }
    onClose?.();
  };

  socket.on('data', (chunk) => {
    if (closed) return;
    rx = rx.length === 0 ? chunk : Buffer.concat([rx, chunk]);
    if (rx.length > MAX_FRAME_BYTES * 2) {
      close(1009);
      return;
    }

    while (rx.length >= 2) {
      const b0 = rx[0];
      const b1 = rx[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (rx.length < 4) return;
        payloadLen = rx.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (rx.length < 10) return;
        const bigLen = Number(rx.readBigUInt64BE(2));
        if (!Number.isSafeInteger(bigLen) || bigLen > MAX_FRAME_BYTES) {
          close(1009);
          return;
        }
        payloadLen = bigLen;
        offset = 10;
      }

      if (payloadLen > MAX_FRAME_BYTES) {
        close(1009);
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (rx.length < offset + maskLen + payloadLen) return;

      const maskKey = masked ? rx.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(rx.subarray(offset, offset + payloadLen));
      rx = rx.subarray(offset + payloadLen);

      if (masked && maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x8) {
        close(1000);
        return;
      }
      if (opcode === 0x9) {
        sendRaw(0xA, payload);
        continue;
      }
      if (opcode === 0xA) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          onMessage?.(payload.toString('utf8'));
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
          fragLen = payload.length;
        }
      } else if (opcode === 0x0 && fragOpcode !== null) {
        fragLen += payload.length;
        if (fragLen > MAX_FRAME_BYTES) {
          close(1009);
          return;
        }
        fragChunks.push(payload);
        if (fin) {
          const joined = Buffer.concat(fragChunks, fragLen);
          fragOpcode = null;
          fragChunks = [];
          fragLen = 0;
          onMessage?.(joined.toString('utf8'));
        }
      }
    }
  });

  socket.on('error', () => close(1006));
  socket.on('close', () => {
    if (!closed) {
      closed = true;
      onClose?.();
    }
  });

  return {
    sendJson(obj) {
      return sendRaw(0x1, Buffer.from(JSON.stringify(obj), 'utf8'));
    },
    close,
  };
}

/**
 * Creates a Metrolist-compatible Listen Together WebSocket Relay engine.
 * Can be attached to Node's HTTP server upgrade event (path /ws) both inside
 * Electron for LAN rooms and in standalone Node cloud relay deployments.
 */
function createListenTogetherRelay({ wsPath = '/ws' } = {}) {
  // Map<roomCode, Room>
  const rooms = new Map();
  // Map<clientId, Client>
  const clients = new Map();

  const sendToClient = (client, msg) => {
    if (!client?.conn) return false;
    return client.conn.sendJson(msg);
  };

  const broadcastRoom = (room, msg, excludeUserId = null) => {
    for (const member of room.users.values()) {
      if (excludeUserId && member.userId === excludeUserId) continue;
      if (member.conn) sendToClient(member, msg);
    }
  };

  const serializeUsers = (room) =>
    Array.from(room.users.values()).map((u) => ({
      userId: u.userId,
      username: u.username,
      isHost: u.userId === room.hostId,
      connected: Boolean(u.conn),
    }));

  const currentProjectedPositionMs = (room) => {
    const base = Math.max(0, Number(room.positionMs) || 0);
    if (!room.isPlaying || !room.lastUpdateMs) return base;
    const next = base + Math.max(0, Date.now() - room.lastUpdateMs);
    const maxMs = room.currentTrack?.duration ? room.currentTrack.duration * 1000 : Infinity;
    return Math.min(maxMs, next);
  };

  const serializeRoomState = (room) => ({
    roomCode: room.roomCode,
    hostId: room.hostId,
    hostName: room.users.get(room.hostId)?.username || room.hostName || 'Host',
    users: serializeUsers(room),
    currentTrack: room.currentTrack,
    isPlaying: room.isPlaying,
    positionMs: currentProjectedPositionMs(room),
    volume: room.volume,
    revision: room.revision,
    queue: room.queue,
    playlists: room.playlists,
    settings: room.settings,
    serverTime: Date.now(),
  });

  const clearRoomTimers = (room) => {
    if (room.barrierTimer) {
      clearTimeout(room.barrierTimer);
      room.barrierTimer = null;
    }
    if (room.hostGraceTimer) {
      clearTimeout(room.hostGraceTimer);
      room.hostGraceTimer = null;
    }
    if (room.guestGraceTimers) {
      for (const timer of room.guestGraceTimers.values()) {
        clearTimeout(timer);
      }
      room.guestGraceTimers.clear();
    }
  };

  const closeRoom = (room, reason = 'Host closed the room.') => {
    clearRoomTimers(room);
    broadcastRoom(room, { type: 'room_closed', roomCode: room.roomCode, reason });
    for (const req of room.pendingJoins.values()) {
      if (req.client?.conn) {
        sendToClient(req.client, { type: 'join_rejected', roomCode: room.roomCode, reason });
      }
      if (req.client) req.client.pendingRoomCode = null;
    }
    room.pendingJoins.clear();
    for (const member of room.users.values()) {
      member.roomCode = null;
      member.userId = null;
      member.sessionToken = null;
    }
    room.users.clear();
    rooms.delete(room.roomCode);
  };

  const completeBarrier = (room, reason = 'all_ready') => {
    if (!room.pendingBarrier) return;
    const { revision, trackId } = room.pendingBarrier;
    if (room.barrierTimer) {
      clearTimeout(room.barrierTimer);
      room.barrierTimer = null;
    }
    room.pendingBarrier = null;
    room.isPlaying = true;
    room.positionMs = 0;
    const startAtServerMs = Date.now() + 260;
    room.lastUpdateMs = startAtServerMs;
    broadcastRoom(room, {
      type: 'buffer_complete',
      revision,
      trackId,
      startPositionMs: 0,
      startAtServerMs,
      serverTime: Date.now(),
      reason,
    });
  };

  const removeMemberFromRoom = (room, userId, reason = 'left') => {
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
      closeRoom(room, 'Host left the room.');
      return;
    }

    broadcastRoom(room, {
      type: 'user_left',
      userId,
      username: member.username,
      reason,
      users: serializeUsers(room),
    });

    if (room.pendingBarrier) {
      const connectedIds = Array.from(room.users.values()).filter((u) => u.conn).map((u) => u.userId);
      const allReady = connectedIds.every((id) => room.pendingBarrier.readySet.has(id));
      if (allReady) completeBarrier(room, 'member_left');
    }
  };

  const handleDisconnect = (client) => {
    clients.delete(client.id);
    if (client.pendingRoomCode) {
      const pendingRoom = rooms.get(client.pendingRoomCode);
      if (pendingRoom && pendingRoom.pendingJoins.has(client.pendingUserId)) {
        pendingRoom.pendingJoins.delete(client.pendingUserId);
        const host = pendingRoom.users.get(pendingRoom.hostId);
        if (host?.conn) {
          sendToClient(host, {
            type: 'join_request_cancelled',
            userId: client.pendingUserId,
          });
        }
      }
      client.pendingRoomCode = null;
    }

    if (!client.roomCode || !client.userId) return;
    const room = rooms.get(client.roomCode);
    if (!room) return;
    const member = room.users.get(client.userId);
    if (!member || member !== client) return;

    member.conn = null;
    if (client.userId === room.hostId) {
      broadcastRoom(room, { type: 'host_disconnected_grace', graceMs: HOST_GRACE_MS }, client.userId);
      if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
      room.hostGraceTimer = setTimeout(() => {
        const curHost = room.users.get(room.hostId);
        if (!curHost || !curHost.conn) {
          closeRoom(room, 'Host lost connection.');
        }
      }, HOST_GRACE_MS);
    } else {
      broadcastRoom(room, {
        type: 'user_connection_changed',
        userId: client.userId,
        username: member.username,
        connected: false,
        users: serializeUsers(room),
      }, client.userId);
      if (room.pendingBarrier) {
        const connectedIds = Array.from(room.users.values()).filter((u) => u.conn).map((u) => u.userId);
        if (connectedIds.length > 0 && connectedIds.every((id) => room.pendingBarrier.readySet.has(id))) {
          completeBarrier(room, 'member_reconnecting');
        }
      }
      if (room.guestGraceTimers.has(client.userId)) {
        clearTimeout(room.guestGraceTimers.get(client.userId));
      }
      const disconnectedId = client.userId;
      const timer = setTimeout(() => {
        room.guestGraceTimers.delete(disconnectedId);
        const curMember = room.users.get(disconnectedId);
        if (!curMember || !curMember.conn) {
          removeMemberFromRoom(room, disconnectedId, 'disconnected');
        }
      }, GUEST_GRACE_MS);
      room.guestGraceTimers.set(disconnectedId, timer);
    }
  };

  const approvePendingUser = (room, req, approved, reason = '') => {
    room.pendingJoins.delete(req.userId);
    req.client.pendingRoomCode = null;
    req.client.pendingUserId = null;

    if (!approved || !req.client.conn) {
      if (req.client.conn) {
        sendToClient(req.client, {
          type: 'join_rejected',
          roomCode: room.roomCode,
          reason: reason || 'Host declined your join request.',
        });
      }
      return;
    }

    const userId = req.userId;
    const sessionToken = makeId('tok');
    req.client.userId = userId;
    req.client.username = req.username;
    req.client.roomCode = room.roomCode;
    req.client.sessionToken = sessionToken;
    room.users.set(userId, req.client);

    sendToClient(req.client, {
      type: 'join_approved',
      reqId: req.reqId,
      userId,
      sessionToken,
      roomState: serializeRoomState(room),
    });

    broadcastRoom(
      room,
      {
        type: 'user_joined',
        user: { userId, username: req.username, isHost: false, connected: true },
        users: serializeUsers(room),
      },
      userId
    );
  };

  const handleClientMessage = (client, raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;
    const reqId = msg.reqId || null;

    if (msg.type === 'hello') {
      sendToClient(client, {
        type: 'server_hello',
        protocolVersion: 1,
        capabilities: ['request_id', 'host_sequence', 'drift_report', 'suggestion_ack', 'replace_queue', 'track_revision'],
        serverTime: Date.now(),
      });
      return;
    }

    if (msg.type === 'ping') {
      sendToClient(client, {
        type: 'pong',
        t0: msg.t0,
        serverTime: Date.now(),
        reqId,
      });
      return;
    }

    if (msg.type === 'create_room') {
      if (client.roomCode && rooms.has(client.roomCode)) {
        removeMemberFromRoom(rooms.get(client.roomCode), client.userId, 'new_room');
      }
      const username = String(msg.username || '').trim().slice(0, 32);
      if (!username) {
        sendToClient(client, { type: 'error', reqId, code: 'username_required', message: 'Enter a username first.' });
        return;
      }
      let code = generateRoomCode(8);
      while (rooms.has(code)) code = generateRoomCode(8);

      const userId = makeId('u');
      const sessionToken = makeId('tok');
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
      rooms.set(code, room);

      client.userId = userId;
      client.username = username;
      client.roomCode = code;
      client.sessionToken = sessionToken;

      sendToClient(client, {
        type: 'room_created',
        reqId,
        userId,
        sessionToken,
        roomState: serializeRoomState(room),
      });
      return;
    }

    if (msg.type === 'join_room') {
      const code = normalizeRoomCode(msg.roomCode);
      const username = String(msg.username || '').trim().slice(0, 32);
      if (!username) {
        sendToClient(client, { type: 'error', reqId, code: 'username_required', message: 'Enter a username first.' });
        return;
      }
      const room = rooms.get(code);
      if (!room) {
        sendToClient(client, { type: 'error', reqId, code: 'room_not_found', message: `Room ${code || ''} was not found.` });
        return;
      }
      if (room.users.size >= 32) {
        sendToClient(client, { type: 'error', reqId, code: 'room_full', message: 'Room is full.' });
        return;
      }

      const pendingUserId = makeId('u');
      const reqEntry = {
        userId: pendingUserId,
        username,
        client,
        reqId,
        requestedAt: Date.now(),
      };
      room.pendingJoins.set(pendingUserId, reqEntry);
      client.pendingRoomCode = code;
      client.pendingUserId = pendingUserId;

      if (room.settings.autoApprove) {
        approvePendingUser(room, reqEntry, true);
        return;
      }

      sendToClient(client, {
        type: 'join_pending',
        reqId,
        roomCode: code,
        userId: pendingUserId,
        hostName: room.users.get(room.hostId)?.username || room.hostName,
      });
      const host = room.users.get(room.hostId);
      if (host?.conn) {
        sendToClient(host, {
          type: 'join_request',
          user: { userId: pendingUserId, username },
        });
      }
      return;
    }

    if (msg.type === 'cancel_join') {
      if (client.pendingRoomCode) {
        const room = rooms.get(client.pendingRoomCode);
        if (room && room.pendingJoins.has(client.pendingUserId)) {
          room.pendingJoins.delete(client.pendingUserId);
          const host = room.users.get(room.hostId);
          if (host?.conn) {
            sendToClient(host, { type: 'join_request_cancelled', userId: client.pendingUserId });
          }
        }
        client.pendingRoomCode = null;
        client.pendingUserId = null;
      }
      return;
    }

    if (msg.type === 'reconnect_room') {
      const code = normalizeRoomCode(msg.roomCode);
      const room = rooms.get(code);
      if (!room) {
        sendToClient(client, { type: 'error', reqId, code: 'room_not_found', message: 'Room expired.' });
        return;
      }
      const existing = room.users.get(msg.userId);
      if (!existing || existing.sessionToken !== msg.sessionToken) {
        sendToClient(client, { type: 'error', reqId, code: 'session_invalid', message: 'Session expired. Rejoin room.' });
        return;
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
      client.roomCode = code;
      client.sessionToken = existing.sessionToken;
      room.users.set(client.userId, client);

      sendToClient(client, {
        type: 'reconnected',
        reqId,
        roomState: serializeRoomState(room),
      });
      if (client.userId === room.hostId) {
        broadcastRoom(room, { type: 'host_reconnected' }, client.userId);
      } else {
        broadcastRoom(room, {
          type: 'user_connection_changed',
          userId: client.userId,
          username: client.username,
          connected: true,
          users: serializeUsers(room),
        }, client.userId);
      }
      return;
    }

    const room = client.roomCode ? rooms.get(client.roomCode) : null;
    if (!room) {
      sendToClient(client, { type: 'error', reqId, code: 'not_in_room', message: 'Not connected to any room.' });
      return;
    }

    if (msg.type === 'leave_room') {
      removeMemberFromRoom(room, client.userId, 'left');
      sendToClient(client, { type: 'left_room', reqId });
      return;
    }

    if (msg.type === 'approve_join') {
      if (client.userId !== room.hostId) return;
      const pending = room.pendingJoins.get(msg.userId);
      if (!pending) return;
      approvePendingUser(room, pending, Boolean(msg.approved), msg.reason);
      return;
    }

    if (msg.type === 'kick_user') {
      if (client.userId !== room.hostId) return;
      const target = room.users.get(msg.userId);
      if (!target || target.userId === room.hostId) return;
      sendToClient(target, { type: 'kicked', reason: msg.reason || 'Removed by Host.' });
      removeMemberFromRoom(room, target.userId, 'kicked');
      return;
    }

    if (msg.type === 'transfer_host') {
      if (client.userId !== room.hostId) return;
      const target = room.users.get(msg.newHostId);
      if (!target || !target.conn) {
        sendToClient(client, { type: 'error', reqId, code: 'user_not_connected', message: 'User is no longer connected.' });
        return;
      }
      room.hostId = target.userId;
      room.hostName = target.username;
      broadcastRoom(room, {
        type: 'host_changed',
        reqId,
        newHostId: target.userId,
        hostName: target.username,
        users: serializeUsers(room),
      });
      return;
    }

    if (msg.type === 'update_settings') {
      if (client.userId !== room.hostId) return;
      if (typeof msg.settings?.autoApprove === 'boolean') {
        room.settings.autoApprove = msg.settings.autoApprove;
      }
      if (typeof msg.settings?.allowGuestControls === 'boolean') {
        room.settings.allowGuestControls = msg.settings.allowGuestControls;
      }
      broadcastRoom(room, { type: 'settings_updated', settings: room.settings });
      return;
    }

    if (msg.type === 'buffer_ready') {
      const bar = room.pendingBarrier;
      if (!bar || Number(msg.revision) !== bar.revision) return;
      bar.readySet.add(client.userId);
      const connectedIds = Array.from(room.users.values()).filter((u) => u.conn).map((u) => u.userId);
      const allReady = connectedIds.every((id) => bar.readySet.has(id));
      if (allReady) completeBarrier(room, 'all_ready');
      return;
    }

    if (msg.type === 'suggest_track') {
      const cleanTrack = sanitizeTrack(msg.track);
      if (!cleanTrack) return;
      const suggestionId = makeId('sug');
      const suggestion = {
        suggestionId,
        fromUserId: client.userId,
        fromUsername: client.username,
        track: cleanTrack,
        ts: Date.now(),
      };
      room.suggestions.set(suggestionId, suggestion);
      if (room.suggestions.size > 50) {
        room.suggestions.delete(room.suggestions.keys().next().value);
      }
      const host = room.users.get(room.hostId);
      if (host?.conn) sendToClient(host, { type: 'suggestion_received', suggestion });
      sendToClient(client, { type: 'suggestion_ack', reqId, suggestionId, status: 'pending', track: cleanTrack });
      return;
    }

    if (msg.type === 'respond_suggestion') {
      if (client.userId !== room.hostId) return;
      const sug = room.suggestions.get(msg.suggestionId);
      if (!sug) return;
      room.suggestions.delete(msg.suggestionId);
      const requester = room.users.get(sug.fromUserId);
      if (requester?.conn) {
        sendToClient(requester, {
          type: 'suggestion_ack',
          suggestionId: sug.suggestionId,
          status: msg.action === 'dismiss' ? 'dismissed' : 'accepted',
          action: msg.action,
        });
      }
      return;
    }

    if (msg.type === 'playlist_action') {
      const canControl = client.userId === room.hostId || Boolean(room.settings?.allowGuestControls);
      if (!canControl) {
        sendToClient(client, { type: 'error', reqId, code: 'host_only', message: 'Only the Host can modify shared playlists right now.' });
        return;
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
        if (!pl.items.some((i) => i.videoId === track.videoId) && pl.items.length < MAX_PLAYLIST_ITEMS) {
          pl.items.push(track);
        }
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
      broadcastRoom(room, {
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
        sendToClient(client, { type: 'error', reqId, code: 'host_only', message: 'Host locked controls to Host-only mode.' });
        return;
      }
      const action = msg.action;
      if (typeof msg.hostSeq === 'number') {
        const prevActorSeq = room.actorSeqs.get(client.userId) ?? -1;
        if (msg.hostSeq < prevActorSeq) return;
        room.actorSeqs.set(client.userId, msg.hostSeq);
      }
      if (action === 'change_track') {
        const track = sanitizeTrack(msg.track);
        if (!track) return;
        const cleanQueue = Array.isArray(msg.queue)
          ? msg.queue.map(sanitizeTrack).filter(Boolean).slice(0, MAX_QUEUE_LEN)
          : room.queue;
        room.currentTrack = track;
        room.queue = cleanQueue;
        room.revision += 1;
        room.positionMs = Math.max(0, Number(msg.positionMs) || 0);
        room.lastUpdateMs = Date.now();

        if (room.barrierTimer) {
          clearTimeout(room.barrierTimer);
          room.barrierTimer = null;
        }
        const connectedCount = Array.from(room.users.values()).filter((u) => u.conn).length;
        const useBarrier = msg.useBarrier !== false && connectedCount > 1;
        room.isPlaying = !useBarrier && msg.isPlaying !== false;

        if (useBarrier) {
          room.pendingBarrier = {
            revision: room.revision,
            trackId: track.videoId,
            readySet: new Set(),
          };
          room.barrierTimer = setTimeout(() => completeBarrier(room, 'timeout'), BARRIER_TIMEOUT_MS);
        } else {
          room.pendingBarrier = null;
        }

        broadcastRoom(room, {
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
        return;
      }

      if (action === 'play' || action === 'pause' || action === 'seek' || action === 'sync_queue' || action === 'sync_volume') {
        if (action === 'pause' && room.pendingBarrier) {
          if (room.barrierTimer) {
            clearTimeout(room.barrierTimer);
            room.barrierTimer = null;
          }
          room.pendingBarrier = null;
        }
        if (action === 'play') room.isPlaying = true;
        if (action === 'pause') room.isPlaying = false;
        if (Number.isFinite(Number(msg.positionMs)) && Number(msg.positionMs) >= 0) {
          room.positionMs = Number(msg.positionMs);
          room.lastUpdateMs = Date.now();
        }
        if (action === 'sync_queue' && Array.isArray(msg.queue)) {
          room.queue = msg.queue.map(sanitizeTrack).filter(Boolean).slice(0, MAX_QUEUE_LEN);
        }
        if (action === 'sync_volume' && Number.isFinite(Number(msg.volume))) {
          room.volume = Math.max(0, Math.min(1, Number(msg.volume)));
        }
        room.revision += 1;

        broadcastRoom(room, {
          type: 'playback_sync',
          reqId,
          action,
          revision: room.revision,
          isPlaying: room.isPlaying,
          positionMs: currentProjectedPositionMs(room),
          queue: action === 'sync_queue' ? room.queue : undefined,
          volume: room.volume,
          actorUserId: client.userId,
          actorName: client.username,
          clientToken: msg.clientToken || null,
          serverTime: Date.now(),
        });
      }
    }
  };

  const handleUpgrade = (req, socket, head) => {
    const reqPath = String(req.url || '').split('?')[0];
    if (reqPath !== wsPath) return false;
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return true;
    }
    const accept = crypto.createHash('sha1').update(String(key).trim() + WS_MAGIC).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    if (head && head.length) socket.unshift(head);

    const client = {
      id: makeId('c'),
      conn: null,
      userId: null,
      username: null,
      roomCode: null,
      sessionToken: null,
      pendingRoomCode: null,
      pendingUserId: null,
    };
    clients.set(client.id, client);
    client.conn = attachWebSocketConnection(
      socket,
      (text) => handleClientMessage(client, text),
      () => handleDisconnect(client)
    );
    return true;
  };

  return {
    handleUpgrade,
    getStats: () => ({ rooms: rooms.size, connections: clients.size }),
    dispose() {
      for (const r of Array.from(rooms.values())) {
        closeRoom(r, 'Server shutting down.');
      }
      for (const c of Array.from(clients.values())) {
        c.conn?.close(1001);
      }
      clients.clear();
    },
  };
}

module.exports = { createListenTogetherRelay };
