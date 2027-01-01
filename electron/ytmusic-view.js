const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync, execSync } = require('child_process');

const DEFAULT_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';
const PAIRING_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PAIRING_TTL_MS = 5 * 60 * 1000;
const PAIRING_MAX_ATTEMPTS = 5;

function isYouTubeOrGoogleDomain(domain = '') {
  const d = String(domain || '').trim().toLowerCase().replace(/^\./, '');
  return (
    d === 'youtube.com' ||
    d.endsWith('.youtube.com') ||
    d === 'google.com' ||
    d.endsWith('.google.com')
  );
}

function unquoteShellArg(str = '') {
  const s = String(str || '').trim();
  if (s.length >= 2 && ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"')))) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
  return s;
}

function parseRawCookieHeaderString(headerStr = '') {
  let clean = String(headerStr || '').trim();
  clean = clean.replace(/^cookie\s*:\s*/i, '');
  const list = [];
  const seen = new Set();
  for (const part of clean.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    list.push({
      domain: '.youtube.com',
      path: '/',
      secure: name.startsWith('__Secure-') || name.startsWith('__Host-'),
      expirationDate: Math.floor(Date.now() / 1000) + 180 * 86400,
      name,
      value,
    });
  }
  return list;
}

function normalizeCookieList(rawList = []) {
  const filtered = [];
  const seen = new Map();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || '').trim();
    const value = String(item.value ?? '').trim();
    if (!name) continue;
    const domain = String(item.domain || item.host || '.youtube.com').trim() || '.youtube.com';
    if (!isYouTubeOrGoogleDomain(domain)) continue;
    const key = `${domain.toLowerCase()}|${name}`;
    const entry = {
      domain: domain.startsWith('.') ? domain : `.${domain}`,
      path: String(item.path || '/') || '/',
      secure: Boolean(item.secure ?? item.isSecure ?? (name.startsWith('__Secure-') || name.startsWith('__Host-'))),
      expirationDate: Number(item.expirationDate ?? item.expiry ?? 0) || 0,
      name,
      value,
    };
    seen.set(key, entry);
  }
  for (const entry of seen.values()) filtered.push(entry);
  return filtered;
}

function parseNetscapeText(text = '') {
  const rows = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    const domain = parts[0].trim();
    if (!isYouTubeOrGoogleDomain(domain)) continue;
    rows.push({
      domain,
      path: parts[2].trim() || '/',
      secure: parts[3].trim().toUpperCase() === 'TRUE',
      expirationDate: Number(parts[4].trim()) || 0,
      name: parts[5].trim(),
      value: parts.slice(6).join('\t').trim(),
    });
  }
  return normalizeCookieList(rows);
}

function parseCurlCommand(text = '') {
  // Collapse line continuations (`\` for bash, `^` for cmd)
  const normalized = String(text || '')
    .replace(/\^\r?\n/g, ' ')
    .replace(/\\\r?\n/g, ' ')
    .replace(/\^([&|^<>%"])/g, '$1');

  let authUser = null;
  let cookieRaw = null;

  const authMatch = normalized.match(/(?:-H|--header)\s+(?:'([^']*x-goog-authuser\s*:[^']*)'|"([^"]*x-goog-authuser\s*:[^"]*)")/i);
  if (authMatch) {
    const h = unquoteShellArg(authMatch[1] || authMatch[2] || '');
    const m = h.match(/x-goog-authuser\s*:\s*(\d+)/i);
    if (m) authUser = m[1];
  }

  const cookieHeaderMatch = normalized.match(/(?:-H|--header)\s+(?:'(cookie\s*:[^']*)'|"(cookie\s*:[^"]*)")/i);
  if (cookieHeaderMatch) {
    cookieRaw = unquoteShellArg(cookieHeaderMatch[1] || cookieHeaderMatch[2] || '');
  } else {
    const dashBMatch = normalized.match(/(?:-b|--cookie)\s+(?:'([^']*)'|"([^"]*)")/);
    if (dashBMatch) cookieRaw = dashBMatch[1] || dashBMatch[2] || '';
  }

  if (!cookieRaw) return null;
  return {
    cookiesList: parseRawCookieHeaderString(cookieRaw),
    authUser,
  };
}

/**
 * Parses Netscape cookies.txt, DevTools Copy-as-cURL, JSON cookie arrays/objects,
 * or raw HTTP Cookie header strings into a clean normalized session payload.
 */
function parseCookieInput({ rawInput = '', cookies = null, authUser = null } = {}) {
  let detectedAuthUser = authUser !== null && authUser !== undefined && String(authUser).trim() !== ''
    ? String(authUser).trim()
    : null;
  let cookiesList = [];

  if (Array.isArray(cookies)) {
    cookiesList = normalizeCookieList(cookies);
  } else {
    const raw = String(rawInput || '').trim();
    if (!raw) {
      throw new Error('Paste your YouTube Music cookie/cURL text or select a cookies.txt file first.');
    }

    // 1. JSON format (cookie array, { cookies: [...] }, or browser.json)
    if (raw.startsWith('[') || raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          cookiesList = normalizeCookieList(parsed);
        } else if (parsed && Array.isArray(parsed.cookies)) {
          cookiesList = normalizeCookieList(parsed.cookies);
          if (!detectedAuthUser && parsed.authUser !== undefined) detectedAuthUser = String(parsed.authUser);
        } else if (parsed && typeof parsed.cookie === 'string') {
          cookiesList = parseRawCookieHeaderString(parsed.cookie);
          if (!detectedAuthUser && parsed['x-goog-authuser'] !== undefined) {
            detectedAuthUser = String(parsed['x-goog-authuser']);
          }
        }
      } catch (_) {
        // Fall through to non-JSON parsers
      }
    }

    // 2. Chrome/Edge Copy as cURL
    if (cookiesList.length === 0 && /^\s*curl(?:\.exe)?\b/i.test(raw)) {
      const curlParsed = parseCurlCommand(raw);
      if (curlParsed) {
        cookiesList = curlParsed.cookiesList;
        if (!detectedAuthUser && curlParsed.authUser) detectedAuthUser = curlParsed.authUser;
      }
    }

    // 3. Netscape cookies.txt
    if (cookiesList.length === 0 && (raw.includes('\t') || /^#\s*Netscape HTTP Cookie File/i.test(raw))) {
      cookiesList = parseNetscapeText(raw);
    }

    // 4. Raw HTTP Cookie header or multi-line request headers
    if (cookiesList.length === 0) {
      const cookieLine = raw
        .split(/\r?\n/)
        .find((line) => /^\s*cookie\s*:/i.test(line));
      if (cookieLine) {
        cookiesList = parseRawCookieHeaderString(cookieLine);
      } else if (raw.includes('=')) {
        cookiesList = parseRawCookieHeaderString(raw);
      }
      if (!detectedAuthUser) {
        const authLine = raw.split(/\r?\n/).find((line) => /^\s*x-goog-authuser\s*:/i.test(line));
        if (authLine) {
          const m = authLine.match(/:\s*(\d+)/);
          if (m) detectedAuthUser = m[1];
        }
      }
    }
  }

  // Prefer youtube.com cookies over duplicate google.com entries when assembling Cookie header
  const headerMap = new Map();
  for (const c of cookiesList) {
    const existing = headerMap.get(c.name);
    if (!existing || c.domain.includes('youtube.com')) {
      headerMap.set(c.name, c.value);
    }
  }

  const cookieHeader = Array.from(headerMap.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

  const sapisid = headerMap.get('__Secure-3PAPISID') || headerMap.get('SAPISID') || '';
  return {
    cookiesList,
    cookieHeader,
    sapisid,
    hasAuth: Boolean(sapisid && cookieHeader),
    authUser: detectedAuthUser || '0',
  };
}

function writeSessionFiles(userDataPath, parsed, computeSapisidHashFn) {
  if (!fs.existsSync(userDataPath)) {
    fs.mkdirSync(userDataPath, { recursive: true });
  }
  const authHeader = typeof computeSapisidHashFn === 'function' && parsed.sapisid
    ? computeSapisidHashFn(parsed.sapisid)
    : '';

  const browserPayload = {
    cookie: parsed.cookieHeader,
    ...(authHeader ? { authorization: authHeader } : {}),
    'user-agent': DEFAULT_BROWSER_UA,
    accept: '*/*',
    origin: 'https://music.youtube.com',
    'x-origin': 'https://music.youtube.com',
    'x-goog-authuser': parsed.authUser || '0',
    'content-type': 'application/json',
  };

  const netscapeLines = ['# Netscape HTTP Cookie File'];
  for (const c of parsed.cookiesList) {
    const dom = c.domain.startsWith('.') ? c.domain : `.${c.domain}`;
    const secure = c.secure ? 'TRUE' : 'FALSE';
    const expires = Number.isFinite(c.expirationDate) && c.expirationDate > 0 ? Math.floor(c.expirationDate) : 0;
    netscapeLines.push(`${dom}\tTRUE\t${c.path || '/'}\t${secure}\t${expires}\t${c.name}\t${c.value}`);
  }

  fs.writeFileSync(path.join(userDataPath, 'browser.json'), JSON.stringify(browserPayload, null, 2), 'utf8');
  fs.writeFileSync(path.join(userDataPath, 'cookies.txt'), netscapeLines.join('\n') + '\n', 'utf8');
}

async function validateAndSaveYTMusicSession({
  userDataPath,
  rawInput = '',
  cookies = null,
  authUser = null,
  verifyFn,
  computeSapisidHashFn,
}) {
  const parsed = parseCookieInput({ rawInput, cookies, authUser });
  if (!parsed.hasAuth) {
    return {
      success: false,
      error: 'No active YouTube Music login cookie (__Secure-3PAPISID / SAPISID) found. Sign in at music.youtube.com in your browser first.',
    };
  }

  if (typeof verifyFn === 'function') {
    const verification = await verifyFn({
      hasAuth: true,
      cookieHeader: parsed.cookieHeader,
      sapisid: parsed.sapisid,
      authUser: parsed.authUser,
    });
    if (!verification?.ok) {
      return {
        success: false,
        error: verification?.error || 'Could not verify YouTube Music session.',
      };
    }
    writeSessionFiles(userDataPath, parsed, computeSapisidHashFn);
    return {
      success: true,
      accountName: verification.accountName || 'YouTube Music',
      channelHandle: verification.channelHandle || '',
      authUser: parsed.authUser,
    };
  }

  writeSessionFiles(userDataPath, parsed, computeSapisidHashFn);
  return {
    success: true,
    accountName: 'YouTube Music',
    channelHandle: '',
    authUser: parsed.authUser,
  };
}

function findFirefoxProfileDirs() {
  const roots = [];
  if (process.platform === 'win32' && process.env.APPDATA) {
    roots.push(path.join(process.env.APPDATA, 'Mozilla', 'Firefox', 'Profiles'));
  } else if (process.platform === 'darwin') {
    roots.push(path.join(os.homedir(), 'Library', 'Application Support', 'Firefox', 'Profiles'));
  } else {
    roots.push(path.join(os.homedir(), '.mozilla', 'firefox'));
  }

  const candidates = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const dbFile = path.join(root, entry.name, 'cookies.sqlite');
        if (fs.existsSync(dbFile)) {
          const stat = fs.statSync(dbFile);
          candidates.push({
            dir: path.join(root, entry.name),
            dbFile,
            isDefault: /default-release|default/i.test(entry.name),
            mtimeMs: stat.mtimeMs,
          });
        }
      }
    } catch (_) {}
  }

  return candidates.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.mtimeMs - a.mtimeMs);
}

async function importFromFirefoxProfile({ userDataPath, DatabaseCtor, verifyFn, computeSapisidHashFn }) {
  if (typeof DatabaseCtor !== 'function') {
    return { success: false, error: 'SQLite reader unavailable.' };
  }
  const profiles = findFirefoxProfileDirs();
  if (profiles.length === 0) {
    return { success: false, error: 'No Firefox browser profile with cookies found on this PC.' };
  }

  for (const prof of profiles) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-ff-'));
    const tmpDb = path.join(tmpDir, 'cookies.sqlite');
    let db = null;
    try {
      fs.copyFileSync(prof.dbFile, tmpDb);
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(prof.dbFile + suffix)) {
          try { fs.copyFileSync(prof.dbFile + suffix, tmpDb + suffix); } catch (_) {}
        }
      }
      db = new DatabaseCtor(tmpDb, { readonly: true, fileMustExist: true });
      const rows = db
        .prepare(
          "SELECT host AS domain, path, isSecure, expiry AS expirationDate, name, value FROM moz_cookies WHERE host LIKE '%youtube.com' OR host LIKE '%google.com'"
        )
        .all();
      db.close();
      db = null;

      if (!rows || rows.length === 0) continue;
      const result = await validateAndSaveYTMusicSession({
        userDataPath,
        cookies: rows,
        verifyFn,
        computeSapisidHashFn,
      });
      if (result.success) return result;
    } catch (_) {
      // Try next Firefox profile
    } finally {
      try { if (db) db.close(); } catch (_) {}
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  return {
    success: false,
    error: 'No signed-in YouTube Music session found inside Firefox. Sign in at music.youtube.com in Firefox or use the Extension / Copy as cURL method.',
  };
}

async function clearYTMusicSession({ userDataPath, projectRoot = null, isPackaged = true, clearEmbeddedPartitionFn = null }) {
  const targets = [
    path.join(userDataPath, 'browser.json'),
    path.join(userDataPath, 'cookies.txt'),
  ];
  if (!isPackaged && projectRoot && path.resolve(projectRoot) !== path.resolve(userDataPath)) {
    targets.push(path.join(projectRoot, 'browser.json'));
    targets.push(path.join(projectRoot, 'cookies.txt'));
  }

  for (const filePath of targets) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (_) {}
  }

  if (typeof clearEmbeddedPartitionFn === 'function') {
    try { await clearEmbeddedPartitionFn(); } catch (_) {}
  }

  return { success: true };
}

function createPairingManager() {
  let active = null; // { code, createdAt, expiresAt, attempts }

  function generateCode() {
    const bytes = crypto.randomBytes(8);
    let out = '';
    for (let i = 0; i < 8; i++) {
      out += PAIRING_ALPHABET[bytes[i] % PAIRING_ALPHABET.length];
    }
    return out;
  }

  function createSession() {
    const now = Date.now();
    active = {
      code: generateCode(),
      createdAt: now,
      expiresAt: now + PAIRING_TTL_MS,
      attempts: 0,
    };
    return { code: active.code, expiresAt: active.expiresAt };
  }

  function clearSession() {
    active = null;
  }

  function hasActiveSession() {
    return Boolean(active && Date.now() <= active.expiresAt);
  }

  function verifyAndConsume(candidateCode = '') {
    if (!active || Date.now() > active.expiresAt) {
      active = null;
      return { ok: false, error: 'Pairing code expired. Open Connect YouTube Music in NatureSide for a fresh code.' };
    }
    const cleanCandidate = String(candidateCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!cleanCandidate || cleanCandidate !== active.code) {
      active.attempts += 1;
      if (active.attempts >= PAIRING_MAX_ATTEMPTS) {
        active = null;
        return { ok: false, error: 'Too many invalid pairing attempts. Generate a new pairing code in NatureSide.' };
      }
      return { ok: false, error: 'Invalid pairing code. Check the 8-character code shown in NatureSide.' };
    }
    active = null;
    return { ok: true };
  }

  return {
    createSession,
    clearSession,
    hasActiveSession,
    verifyAndConsume,
  };
}

function getBrowserCandidates() {
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const pfx86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localApp = process.env.LOCALAPPDATA || '';
    const map = {
      chrome: {
        name: 'Google Chrome',
        paths: [
          path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          path.join(pfx86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          localApp ? path.join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
        ].filter(Boolean),
      },
      edge: {
        name: 'Microsoft Edge',
        paths: [
          path.join(pfx86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
          path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        ],
      },
      brave: {
        name: 'Brave',
        paths: [
          path.join(pf, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          path.join(pfx86, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
          localApp ? path.join(localApp, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') : '',
        ].filter(Boolean),
      },
    };
    let order = ['chrome', 'edge', 'brave'];
    try {
      const regOut = execFileSync(
        'reg',
        ['query', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice', '/v', 'ProgId'],
        { encoding: 'utf8', timeout: 800, windowsHide: true }
      );
      if (/MSEdgeHTM/i.test(regOut)) order = ['edge', 'chrome', 'brave'];
      else if (/BraveHTML/i.test(regOut)) order = ['brave', 'chrome', 'edge'];
      else if (/ChromeHTML/i.test(regOut)) order = ['chrome', 'edge', 'brave'];
    } catch (_) {}

    const list = [];
    for (const key of order) {
      for (const exePath of map[key].paths) {
        list.push({ name: map[key].name, exePath });
      }
    }
    return list;
  }

  if (process.platform === 'darwin') {
    return [
      { name: 'Google Chrome', exePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { name: 'Microsoft Edge', exePath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { name: 'Brave', exePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
    ];
  }

  return [
    { name: 'Google Chrome', exePath: '/usr/bin/google-chrome' },
    { name: 'Chromium', exePath: '/usr/bin/chromium' },
    { name: 'Chromium', exePath: '/usr/bin/chromium-browser' },
    { name: 'Microsoft Edge', exePath: '/usr/bin/microsoft-edge' },
    { name: 'Brave', exePath: '/usr/bin/brave-browser' },
  ];
}

function findInstalledExternalBrowser() {
  for (const item of getBrowserCandidates()) {
    try {
      if (item.exePath && fs.existsSync(item.exePath)) return item;
    } catch (_) {}
  }
  return null;
}

function getFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr.port === 'number' ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('Could not allocate local debugging port.'));
      });
    });
  });
}

function fetchCdpCookies(wsUrl) {
  const WS = globalThis.WebSocket || require('ws');
  return new Promise((resolve, reject) => {
    let settled = false;
    const ws = new WS(wsUrl);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch (_) {}
      reject(new Error('CDP cookie request timed out.'));
    }, 4000);

    const finish = (err, cookies) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch (_) {}
      if (err) reject(err);
      else resolve(cookies);
    };

    const onOpen = () => {
      try {
        ws.send(JSON.stringify({ id: 1, method: 'Storage.getCookies' }));
      } catch (err) {
        finish(err);
      }
    };

    const onMessage = (rawData) => {
      try {
        const text = typeof rawData === 'string'
          ? rawData
          : rawData?.data !== undefined
            ? String(rawData.data)
            : rawData.toString();
        const msg = JSON.parse(text);
        if (msg.id === 1) {
          if (msg.error) finish(new Error(msg.error.message));
          else finish(null, Array.isArray(msg.result?.cookies) ? msg.result.cookies : []);
        }
      } catch (_) {}
    };

    if (typeof ws.addEventListener === 'function') {
      ws.addEventListener('open', onOpen);
      ws.addEventListener('message', onMessage);
      ws.addEventListener('error', () => finish(new Error('CDP socket error')));
    } else {
      ws.on('open', onOpen);
      ws.on('message', onMessage);
      ws.on('error', (err) => finish(err));
    }
  });
}

function createExternalBrowserAuth({ userDataPath, verifyFn, computeSapisidHashFn, onFocusApp }) {
  let active = null; // { cleanup, cancel, promise }

  function killProcessTree(proc) {
    if (!proc || !proc.pid) return;
    try {
      if (process.platform === 'win32') {
        execSync(`taskkill /F /T /PID ${proc.pid}`, { stdio: 'ignore', windowsHide: true });
      } else {
        proc.kill('SIGTERM');
      }
    } catch (_) {
      try { proc.kill(); } catch (__) {}
    }
  }

  function cancel() {
    if (active && typeof active.cancel === 'function') {
      active.cancel();
    }
  }

  function getBrowserInfo() {
    const found = findInstalledExternalBrowser();
    return found ? { available: true, name: found.name } : { available: false, name: null };
  }

  async function start() {
    cancel();

    const browser = findInstalledExternalBrowser();
    if (!browser) {
      return {
        success: false,
        error: 'No supported external browser (Chrome, Edge, or Brave) was found. Use cookies.txt / Copy as cURL below instead.',
      };
    }

    const cdpPort = await getFreeLoopbackPort();
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-ytm-auth-'));
    const loginUrl = 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fmusic.youtube.com%2F';

    let proc = null;
    try {
      proc = spawn(
        browser.exePath,
        [
          `--user-data-dir=${tempDir}`,
          `--remote-debugging-port=${cdpPort}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--window-size=1020,760',
          loginUrl,
        ],
        { stdio: 'ignore', detached: false }
      );
    } catch (err) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
      return { success: false, error: `Could not launch ${browser.name}: ${err.message}` };
    }

    return new Promise((resolve) => {
      let settled = false;
      let pollTimer = null;
      let timeoutTimer = null;
      let checking = false;

      const finish = (result, closeBrowser = true) => {
        if (settled) return;
        settled = true;
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = null; }
        if (closeBrowser) killProcessTree(proc);
        setTimeout(() => {
          try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (_) {}
        }, 400);
        if (active && active.ref === token) active = null;
        resolve(result);
      };

      const token = {
        cancel: () => finish({
          success: false,
          canceled: true,
          error: 'Browser sign-in canceled.',
        }, true),
      };
      token.ref = token;
      active = token;

      proc.once('exit', () => {
        finish({
          success: false,
          canceled: true,
          error: `${browser.name} was closed before sign-in completed.`,
        }, false);
      });

      timeoutTimer = setTimeout(() => {
        finish({
          success: false,
          error: 'Browser sign-in timed out after 10 minutes. Please try again.',
        }, true);
      }, 10 * 60 * 1000);

      pollTimer = setInterval(async () => {
        if (settled || checking) return;
        checking = true;
        try {
          const listRes = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
          if (!listRes.ok) return;
          const targets = await listRes.json();
          const ytmTarget = Array.isArray(targets)
            ? targets.find(
                (t) =>
                  t.type === 'page' &&
                  t.webSocketDebuggerUrl &&
                  typeof t.url === 'string' &&
                  t.url.startsWith('https://music.youtube.com')
              )
            : null;
          if (!ytmTarget) return;

          let detectedAuthUser = '0';
          try {
            const parsedUrl = new URL(ytmTarget.url);
            const au = parsedUrl.searchParams.get('authuser');
            if (au && /^\d+$/.test(au)) detectedAuthUser = au;
          } catch (_) {}

          const rawCookies = await fetchCdpCookies(ytmTarget.webSocketDebuggerUrl);
          const parsed = parseCookieInput({ cookies: rawCookies, authUser: detectedAuthUser });
          const hasYtCookie = parsed.cookiesList.some(
            (c) =>
              c.domain.includes('youtube.com') &&
              (c.name === '__Secure-3PAPISID' || c.name === 'SAPISID') &&
              Boolean(c.value)
          );
          if (!parsed.hasAuth || !hasYtCookie) return;

          // Brief settle so any final YTM cookies commit cleanly, then validate live
          await new Promise((r) => setTimeout(r, 700));
          if (settled) return;

          const latestCookies = await fetchCdpCookies(ytmTarget.webSocketDebuggerUrl).catch(() => rawCookies);
          const saved = await validateAndSaveYTMusicSession({
            userDataPath,
            cookies: latestCookies,
            authUser: detectedAuthUser,
            verifyFn,
            computeSapisidHashFn,
          });
          if (saved.success) {
            onFocusApp?.();
            finish({ ...saved, browserName: browser.name }, true);
          }
        } catch (_) {
          // Keep polling cleanly while user finishes sign-in
        } finally {
          checking = false;
        }
      }, 850);
    });
  }

  return {
    getBrowserInfo,
    start,
    cancel,
  };
}

module.exports = {
  parseCookieInput,
  validateAndSaveYTMusicSession,
  importFromFirefoxProfile,
  clearYTMusicSession,
  createPairingManager,
  createExternalBrowserAuth,
};
