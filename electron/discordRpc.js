const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const crypto = require('crypto');

const GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json';
const DISCORD_API = 'https://discord.com/api/v10';
const DISCORD_OAUTH_AUTHORIZE = 'https://discord.com/oauth2/authorize';
const DISCORD_OAUTH_TOKEN = `${DISCORD_API}/oauth2/token`;
const DISCORD_REDIRECT_PORT = 42919;
const DISCORD_REDIRECT_URI = `http://127.0.0.1:${DISCORD_REDIRECT_PORT}/discord/callback`;
const DISCORD_OAUTH_SCOPES = 'openid sdk.social_layer_presence';
const DEFAULT_DISCORD_CLIENT_ID = '1587869353624338566';
const MAX_ASSET_CACHE = 128;
const PRESENCE_MIN_INTERVAL_MS = 4000;
const AUTO_RECONNECT_COOLDOWN_MS = 15000;

const DEFAULT_CONFIG = {
  discordEnabled: true,
  discordClientId: '',
  discordToken: '',
  discordRefreshToken: '',
  discordTokenExpiresAt: 0,
  discordAuthType: 'oauth', // 'oauth' | 'manual'
  discordMode: 'auto', // 'auto' | 'ipc' | 'gateway'
  discordShowButtons: true,
  listenBrainzEnabled: false,
  listenBrainzToken: '',
};

function sanitizeStr(s, max = 128) {
  const clean = String(s || '').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

function getIpcPipePaths() {
  const paths = [];
  if (process.platform === 'win32') {
    for (let i = 0; i < 10; i++) paths.push(`\\\\?\\pipe\\discord-ipc-${i}`);
  } else {
    const base = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || '/tmp';
    for (let i = 0; i < 10; i++) {
      paths.push(path.join(base, `discord-ipc-${i}`));
      paths.push(path.join(base, `app/com.discordapp.Discord/discord-ipc-${i}`));
    }
  }
  return paths;
}

function encodeIpcFrame(op, payload) {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const buf = Buffer.alloc(8 + json.length);
  buf.writeInt32LE(op, 0);
  buf.writeInt32LE(json.length, 4);
  json.copy(buf, 8);
  return buf;
}

function createDiscordRpcManager({ userDataPath }) {
  const configPath = path.join(userDataPath, 'integrations.json');
  let config = loadConfig();

  let status = {
    connected: false,
    transport: 'none', // 'ipc' | 'gateway' | 'none'
    user: null,
    error: null,
  };

  let lastActivityPayload = null;
  let flushTimer = null;
  let lastSentAt = 0;
  let lastReconnectAttemptAt = 0;
  let pendingLoginCleanup = null;

  function getEffectiveClientId() {
    return String(config.discordClientId || DEFAULT_DISCORD_CLIENT_ID).trim() || DEFAULT_DISCORD_CLIENT_ID;
  }

  function formatRestAuthHeader(token) {
    const clean = String(token || '').trim();
    if (!clean) return '';
    if (config.discordAuthType === 'manual' && clean.split('.').length === 3) return clean;
    return clean.startsWith('Bearer ') ? clean : `Bearer ${clean}`;
  }

  // Local IPC socket state
  let ipcSocket = null;
  let ipcReady = false;
  let ipcBuffer = Buffer.alloc(0);

  // Gateway WebSocket state
  let gwSocket = null;
  let gwReady = false;
  let gwSeq = null;
  let gwSessionId = null;
  let gwResumeUrl = GATEWAY_URL;
  let gwHeartbeatTimer = null;
  let gwReconnectTimer = null;

  // Discord external asset cache (URL -> 'mp:...')
  const assetCache = new Map();

  function loadConfig() {
    try {
      if (fs.existsSync(configPath)) {
        const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        return { ...DEFAULT_CONFIG, ...(parsed || {}) };
      }
    } catch (_) {}
    return { ...DEFAULT_CONFIG };
  }

  function saveConfig(nextPartial = {}) {
    const prev = config;
    config = { ...config, ...(nextPartial || {}) };
    try {
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
    } catch (_) {}

    const discordChanged = ['discordEnabled', 'discordClientId', 'discordToken', 'discordRefreshToken', 'discordAuthType', 'discordMode', 'discordShowButtons']
      .some((k) => prev[k] !== config[k]);
    if (discordChanged) {
      if (!config.discordEnabled) {
        clearPresence();
        disconnect();
      } else {
        reconnect().catch(() => {});
      }
    }
    return getPublicState();
  }

  function getConfig() {
    return { ...config };
  }

  function getPublicState() {
    return {
      config: { ...config },
      defaultClientId: DEFAULT_DISCORD_CLIENT_ID,
      effectiveClientId: getEffectiveClientId(),
      redirectUri: DISCORD_REDIRECT_URI,
      status: { ...status },
    };
  }

  function disconnectIpc() {
    ipcReady = false;
    ipcBuffer = Buffer.alloc(0);
    if (ipcSocket) {
      try { ipcSocket.destroy(); } catch (_) {}
      ipcSocket = null;
    }
  }

  function disconnectGateway() {
    gwReady = false;
    if (gwHeartbeatTimer) { clearInterval(gwHeartbeatTimer); gwHeartbeatTimer = null; }
    if (gwReconnectTimer) { clearTimeout(gwReconnectTimer); gwReconnectTimer = null; }
    if (gwSocket) {
      try { gwSocket.close(1000, 'client shutdown'); } catch (_) {}
      gwSocket = null;
    }
  }

  function disconnect() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    disconnectIpc();
    disconnectGateway();
    status = { connected: false, transport: 'none', user: null, error: null };
  }

  function connectIpc(clientId) {
    return new Promise((resolve) => {
      if (!clientId) return resolve(false);
      disconnectIpc();
      const candidates = getIpcPipePaths();
      let idx = 0;

      const tryNext = () => {
        if (idx >= candidates.length) return resolve(false);
        const pipePath = candidates[idx++];
        const sock = net.createConnection(pipePath);
        let settled = false;

        const fail = () => {
          if (!settled) {
            settled = true;
            try { sock.destroy(); } catch (_) {}
            tryNext();
          }
        };

        sock.setTimeout(1500);
        sock.once('timeout', fail);
        sock.once('error', fail);
        sock.once('connect', () => {
          sock.setTimeout(0);
          sock.write(encodeIpcFrame(0, { v: 1, client_id: String(clientId).trim() }));
        });

        sock.on('data', (chunk) => {
          ipcBuffer = Buffer.concat([ipcBuffer, chunk]);
          while (ipcBuffer.length >= 8) {
            const op = ipcBuffer.readInt32LE(0);
            const len = ipcBuffer.readInt32LE(4);
            if (len < 0 || len > 1024 * 1024) { fail(); return; }
            if (ipcBuffer.length < 8 + len) break;
            const jsonStr = ipcBuffer.subarray(8, 8 + len).toString('utf8');
            ipcBuffer = ipcBuffer.subarray(8 + len);
            try {
              const msg = JSON.parse(jsonStr);
              if (op === 1 && msg?.evt === 'READY') {
                settled = true;
                ipcSocket = sock;
                ipcReady = true;
                const u = msg?.data?.user;
                status = {
                  connected: true,
                  transport: 'ipc',
                  user: u ? `${u.global_name || u.username}` : 'Discord Desktop',
                  error: null,
                };
                sock.removeAllListeners('close');
                sock.on('close', () => {
                  if (ipcSocket === sock) {
                    ipcReady = false;
                    ipcSocket = null;
                    if (status.transport === 'ipc') {
                      status = { connected: false, transport: 'none', user: null, error: 'Discord Desktop closed' };
                    }
                  }
                });
                resolve(true);
                return;
              }
              if (op === 2 || msg?.evt === 'ERROR') {
                fail();
                return;
              }
            } catch (_) {
              fail();
              return;
            }
          }
        });
      };

      tryNext();
    });
  }

  async function resolveGatewayAsset(imageUrl, clientId, token) {
    if (!imageUrl || !/^https?:\/\//i.test(imageUrl)) return null;
    if (assetCache.has(imageUrl)) return assetCache.get(imageUrl);
    if (!clientId || !token) return null;
    try {
      const resp = await fetch(`${DISCORD_API}/applications/${encodeURIComponent(clientId)}/external-assets`, {
        method: 'POST',
        headers: {
          Authorization: formatRestAuthHeader(token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ urls: [imageUrl] }),
      });
      if (!resp.ok) return null;
      const arr = await resp.json();
      const assetPath = arr?.[0]?.external_asset_path;
      if (!assetPath) return null;
      const formatted = `mp:${assetPath}`;
      if (assetCache.size >= MAX_ASSET_CACHE) assetCache.delete(assetCache.keys().next().value);
      assetCache.set(imageUrl, formatted);
      return formatted;
    } catch (_) {
      return null;
    }
  }

  function connectGateway(token) {
    return new Promise((resolve) => {
      if (!token || typeof WebSocket === 'undefined') return resolve(false);
      disconnectGateway();
      let settled = false;
      const url = gwResumeUrl || GATEWAY_URL;
      let ws;
      try {
        ws = new WebSocket(url);
      } catch (err) {
        status = { connected: false, transport: 'none', user: null, error: err.message };
        return resolve(false);
      }
      gwSocket = ws;

      const finish = (ok, errMsg = null) => {
        if (!settled) {
          settled = true;
          if (!ok && errMsg) status = { connected: false, transport: 'none', user: null, error: errMsg };
          resolve(ok);
        }
      };

      const timeout = setTimeout(() => finish(false, 'Gateway timeout'), 10000);
      if (typeof timeout.unref === 'function') timeout.unref();

      ws.onmessage = (ev) => {
        let packet;
        try { packet = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString()); } catch (_) { return; }
        if (packet.s) gwSeq = packet.s;

        if (packet.op === 10) {
          const intervalMs = packet.d?.heartbeat_interval || 41250;
          if (gwHeartbeatTimer) clearInterval(gwHeartbeatTimer);
          gwHeartbeatTimer = setInterval(() => {
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ op: 1, d: gwSeq }));
            }
          }, intervalMs);
          if (typeof gwHeartbeatTimer.unref === 'function') gwHeartbeatTimer.unref();

          if (gwSessionId && gwSeq) {
            ws.send(JSON.stringify({ op: 6, d: { token, session_id: gwSessionId, seq: gwSeq } }));
          } else {
            ws.send(JSON.stringify({
              op: 2,
              d: {
                token,
                intents: 0,
                properties: { os: process.platform, browser: 'NatureSide', device: 'NatureSide' },
                compress: false,
                presence: { since: 0, activities: [], status: 'online', afk: true },
              },
            }));
          }
        } else if (packet.op === 0 && (packet.t === 'READY' || packet.t === 'RESUMED')) {
          clearTimeout(timeout);
          gwReady = true;
          if (packet.d?.session_id) gwSessionId = packet.d.session_id;
          if (packet.d?.resume_gateway_url && /^wss:\/\/gateway[a-z0-9-]*\.discord\.gg/i.test(packet.d.resume_gateway_url)) {
            gwResumeUrl = `${packet.d.resume_gateway_url}/?v=10&encoding=json`;
          }
          const u = packet.d?.user;
          status = {
            connected: true,
            transport: 'gateway',
            user: u ? `${u.global_name || u.username}` : status.user || 'Discord Gateway',
            error: null,
          };
          finish(true);
        } else if (packet.op === 9) {
          gwSessionId = null;
          gwSeq = null;
        }
      };

      ws.onclose = (ev) => {
        clearTimeout(timeout);
        if (gwHeartbeatTimer) { clearInterval(gwHeartbeatTimer); gwHeartbeatTimer = null; }
        gwReady = false;
        if (ev.code === 4004) {
          if (config.discordRefreshToken) {
            refreshOAuthToken().then((refreshed) => {
              if (refreshed) {
                reconnect().catch(() => {});
              } else {
                status = { connected: false, transport: 'none', user: null, error: 'Discord session expired — please Sign in with Discord again' };
                finish(false, 'Discord session expired');
              }
            });
            return;
          }
          status = { connected: false, transport: 'none', user: null, error: 'Invalid or expired Discord session — sign in again' };
          finish(false, 'Invalid Discord token');
        } else if (config.discordEnabled && ev.code !== 1000) {
          finish(false, `Disconnected (${ev.code})`);
          gwReconnectTimer = setTimeout(() => { reconnect().catch(() => {}); }, 5000);
          if (typeof gwReconnectTimer.unref === 'function') gwReconnectTimer.unref();
        } else {
          finish(false);
        }
      };

      ws.onerror = () => {
        clearTimeout(timeout);
        finish(false, 'Gateway connection error');
      };
    });
  }

  async function postOAuthToken(params) {
    const body = new URLSearchParams({
      client_id: getEffectiveClientId(),
      ...params,
    });
    const resp = await fetch(DISCORD_OAUTH_TOKEN, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'NatureSide (https://github.com/ssireae/NatureSide, 1.0.0)',
      },
      body: body.toString(),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok || !json?.access_token) {
      const msg = json?.error_description || json?.error || `HTTP ${resp.status}`;
      throw new Error(msg);
    }
    const expiresSec = Number(json.expires_in) || 604800;
    const patch = {
      discordToken: json.access_token,
      discordRefreshToken: json.refresh_token || config.discordRefreshToken || '',
      discordTokenExpiresAt: Date.now() + expiresSec * 1000,
      discordAuthType: 'oauth',
      discordEnabled: true,
    };
    config = { ...config, ...patch };
    try {
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8');
    } catch (_) {}
    return patch;
  }

  async function refreshOAuthToken() {
    if (!config.discordRefreshToken) return false;
    try {
      await postOAuthToken({
        grant_type: 'refresh_token',
        refresh_token: config.discordRefreshToken,
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  function cancelLogin() {
    if (typeof pendingLoginCleanup === 'function') {
      pendingLoginCleanup({ success: false, canceled: true });
      pendingLoginCleanup = null;
    }
  }

  function loginWithExternalBrowser(openExternalFn, onFocusApp) {
    cancelLogin();
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(16).toString('hex');
    const clientId = getEffectiveClientId();

    const authUrl = `${DISCORD_OAUTH_AUTHORIZE}?` + new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: DISCORD_REDIRECT_URI,
      scope: DISCORD_OAUTH_SCOPES,
      state,
      code_challenge_method: 'S256',
      code_challenge: challenge,
    }).toString();

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;

      const htmlPage = (title, msg, ok = true) => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#111118;color:#f4f4f8;font-family:system-ui,-apple-system,sans-serif}.card{max-width:440px;padding:32px;border-radius:20px;background:#1b1b26;border:1px solid ${ok ? 'rgba(52,211,153,.35)' : 'rgba(248,113,113,.35)'};text-align:center}h1{margin:0 0 10px;font-size:20px}p{margin:0;color:#b8b8c8;font-size:14px;line-height:1.5}</style></head><body><div class="card"><h1>${title}</h1><p>${msg}</p></div></body></html>`;

      const cleanup = (payload) => {
        if (settled) return;
        settled = true;
        if (pendingLoginCleanup === cleanup) pendingLoginCleanup = null;
        if (timer) { clearTimeout(timer); timer = null; }
        try { server.close(); } catch (_) {}
        resolve(payload);
      };

      const server = http.createServer(async (req, res) => {
        try {
          const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${DISCORD_REDIRECT_PORT}`);
          if (reqUrl.pathname !== '/discord/callback') {
            res.writeHead(404);
            res.end();
            return;
          }
          const errParam = reqUrl.searchParams.get('error');
          const code = reqUrl.searchParams.get('code');
          const gotState = reqUrl.searchParams.get('state');

          if (errParam) {
            const desc = reqUrl.searchParams.get('error_description') || errParam;
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(htmlPage('Discord Sign-In Denied', desc, false));
            onFocusApp?.();
            cleanup({ success: false, error: desc });
            return;
          }
          if (!code || gotState !== state) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(htmlPage('Invalid OAuth Callback', 'State mismatch or missing code. Please retry from NatureSide.', false));
            cleanup({ success: false, error: 'State mismatch or missing code' });
            return;
          }

          await postOAuthToken({
            grant_type: 'authorization_code',
            code,
            redirect_uri: DISCORD_REDIRECT_URI,
            code_verifier: verifier,
          });
          const nextState = await reconnect();
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(htmlPage('Connected to NatureSide!', 'Discord Rich Presence is authorized. You can close this browser tab and return to NatureSide.', true));
          onFocusApp?.();
          cleanup({ success: true, user: nextState?.status?.user || null, state: nextState });
        } catch (err) {
          const msg = err?.message || 'OAuth token exchange failed';
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(htmlPage('Authorization Failed', `${msg} — Check OAuth2 Public Client & Redirect (${DISCORD_REDIRECT_URI}) in Discord Developer Portal.`, false));
          onFocusApp?.();
          cleanup({ success: false, error: msg });
        }
      });

      pendingLoginCleanup = cleanup;

      server.once('error', (err) => {
        cleanup({ success: false, error: `Could not bind local callback port ${DISCORD_REDIRECT_PORT}: ${err.message}` });
      });

      server.listen(DISCORD_REDIRECT_PORT, '127.0.0.1', () => {
        timer = setTimeout(() => cleanup({ success: false, canceled: true, error: 'Sign-in timed out in browser' }), 180000);
        if (typeof timer.unref === 'function') timer.unref();
        try {
          openExternalFn(authUrl);
        } catch (err) {
          cleanup({ success: false, error: err?.message || 'Failed to open browser' });
        }
      });
    });
  }

  async function reconnect() {
    if (!config.discordEnabled) {
      disconnect();
      return getPublicState();
    }
    lastReconnectAttemptAt = Date.now();
    const clientId = getEffectiveClientId();
    let token = String(config.discordToken || '').trim();

    if (config.discordMode !== 'gateway' && clientId) {
      const okIpc = await connectIpc(clientId);
      if (okIpc) {
        if (lastActivityPayload) flushPresenceNow();
        return getPublicState();
      }
    }

    if (config.discordMode !== 'ipc') {
      if (config.discordRefreshToken && (!token || (config.discordTokenExpiresAt > 0 && Date.now() >= config.discordTokenExpiresAt - 60000))) {
        await refreshOAuthToken();
        token = String(config.discordToken || '').trim();
      }
      if (token) {
        const okGw = await connectGateway(token);
        if (okGw) {
          if (lastActivityPayload) flushPresenceNow();
          return getPublicState();
        }
      }
    }

    status = {
      connected: false,
      transport: 'none',
      user: null,
      error: config.discordMode === 'gateway'
        ? 'Could not connect to Discord Gateway'
        : 'Open Discord Desktop or click Sign in with Discord (Chrome)',
    };
    return getPublicState();
  }

  async function sendActivityFrame(payload) {
    if (!config.discordEnabled) return;

    if (ipcReady && ipcSocket && !ipcSocket.destroyed) {
      const activity = payload ? {
        type: 2,
        status_display_type: 2,
        details: sanitizeStr(payload.title || 'Unknown Title'),
        state: sanitizeStr(payload.artist || 'NatureSide'),
        ...(payload.isPlaying && payload.duration > 0 ? {
          timestamps: {
            start: Math.max(0, Math.round(Date.now() - (payload.position || 0) * 1000)),
            end: Math.round(Date.now() + Math.max(0, (payload.duration - (payload.position || 0)) * 1000)),
          },
        } : {}),
        assets: {
          ...(payload.artworkUrl ? { large_image: payload.artworkUrl } : {}),
          large_text: sanitizeStr(payload.album || 'NatureSide'),
        },
        ...(config.discordShowButtons && payload.videoId ? {
          buttons: [{ label: 'Listen on YouTube Music', url: `https://music.youtube.com/watch?v=${payload.videoId}` }],
        } : {}),
        instance: false,
      } : null;

      ipcSocket.write(encodeIpcFrame(1, {
        cmd: 'SET_ACTIVITY',
        args: { pid: process.pid, activity },
        nonce: crypto.randomUUID(),
      }));
      return;
    }

    if (gwReady && gwSocket && gwSocket.readyState === 1) {
      const clientId = getEffectiveClientId();
      const token = String(config.discordToken || '').trim();
      let activities = [];
      if (payload) {
        let largeImg = null;
        if (payload.artworkUrl && clientId && token) {
          largeImg = await resolveGatewayAsset(payload.artworkUrl, clientId, token);
        }
        const now = Date.now();
        const songName = sanitizeStr(payload.title || 'Unknown Title');
        const act = {
          name: songName,
          type: 2,
          status_display_type: 2,
          ...(clientId ? { application_id: clientId } : {}),
          details: songName,
          state: sanitizeStr(payload.artist || 'NatureSide'),
          ...(payload.isPlaying && payload.duration > 0 ? {
            timestamps: {
              start: Math.max(0, Math.round(now - (payload.position || 0) * 1000)),
              end: Math.round(now + Math.max(0, (payload.duration - (payload.position || 0)) * 1000)),
            },
          } : {}),
          ...(largeImg || payload.album ? {
            assets: {
              ...(largeImg ? { large_image: largeImg } : {}),
              large_text: sanitizeStr(payload.album || 'NatureSide'),
            },
          } : {}),
          ...(config.discordShowButtons && payload.videoId ? {
            buttons: ['Listen on YouTube Music'],
            metadata: { button_urls: [`https://music.youtube.com/watch?v=${payload.videoId}`] },
          } : {}),
        };
        activities = [act];
      }

      gwSocket.send(JSON.stringify({
        op: 3,
        d: { since: 0, activities, status: 'online', afk: true },
      }));
    }
  }

  function flushPresenceNow() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    lastSentAt = Date.now();
    sendActivityFrame(lastActivityPayload).catch(() => {});
  }

  function updatePresence(payload) {
    lastActivityPayload = payload || null;
    if (!config.discordEnabled) return;
    if (!ipcReady && !gwReady) {
      if (Date.now() - lastReconnectAttemptAt >= AUTO_RECONNECT_COOLDOWN_MS) {
        reconnect().catch(() => {});
      }
      return;
    }
    const elapsed = Date.now() - lastSentAt;
    if (elapsed >= PRESENCE_MIN_INTERVAL_MS) {
      flushPresenceNow();
    } else if (!flushTimer) {
      flushTimer = setTimeout(flushPresenceNow, PRESENCE_MIN_INTERVAL_MS - elapsed);
      if (typeof flushTimer.unref === 'function') flushTimer.unref();
    }
  }

  function clearPresence() {
    lastActivityPayload = null;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    sendActivityFrame(null).catch(() => {});
  }

  return {
    getConfig,
    saveConfig,
    getPublicState,
    loginWithExternalBrowser,
    cancelLogin,
    reconnect,
    updatePresence,
    clearPresence,
    disconnect,
  };
}

module.exports = { createDiscordRpcManager };
