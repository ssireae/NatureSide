// Port of Metrolist ListenTogetherServerUrlPolicy.kt
// Enforces wss:// for public relay servers and permits ws:// only for loopback / LAN hosts.

const WS_URL_RE = /^(wss?):\/\/(?:\[([^\]]+)\]|([^/:?#]+))(?::(\d+))?(?:[/?#].*)?$/i;

export function isLocalOrLanHost(host) {
  const clean = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return false;
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1') return true;
  if (/^192\.168\.\d+\.\d+$/.test(clean)) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(clean)) return true;
  const m172 = clean.match(/^172\.(\d+)\.\d+\.\d+$/);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (clean.endsWith('.local')) return true;
  return false;
}

export function validateRelayServerUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  const match = trimmed.match(WS_URL_RE);
  if (!match) {
    return { valid: false, reason: 'Enter a valid WebSocket URL starting with wss:// (or ws:// on your local LAN).' };
  }
  const scheme = match[1].toLowerCase();
  const host = (match[2] || match[3] || '').trim();
  const portStr = match[4];
  if (portStr) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { valid: false, reason: 'Server port must be between 1 and 65535.' };
    }
  }
  const isLan = isLocalOrLanHost(host);
  if (scheme !== 'wss' && !isLan) {
    return {
      valid: false,
      reason: 'Public servers must use encrypted wss://. Unencrypted ws:// is only permitted on localhost or your local LAN.',
    };
  }
  return {
    valid: true,
    url: trimmed,
    scheme,
    host,
    isLan,
    requiresUnencryptedWarning: scheme === 'ws' && isLan,
  };
}

export function normalizeRoomCode(raw) {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

export function parseInviteLink(rawInput) {
  const text = String(rawInput || '').trim();
  if (!text) return null;
  if (/^[A-Za-z0-9]{4,12}$/.test(text)) {
    return { roomCode: normalizeRoomCode(text), serverUrl: null };
  }
  try {
    const normalized = text.startsWith('natureside://') ? text.replace('natureside://', 'https://natureside.app/') : text;
    const u = new URL(normalized);
    let code = u.searchParams.get('lt_room') || u.searchParams.get('code') || u.searchParams.get('r');
    if (!code) {
      const pathMatch = u.pathname.match(/\/listen-together\/([A-Za-z0-9]{4,12})/i);
      if (pathMatch) code = pathMatch[1];
    }
    const server = u.searchParams.get('lt_server') || u.searchParams.get('server');
    if (code) {
      return {
        roomCode: normalizeRoomCode(code),
        serverUrl: server ? String(server).trim() : null,
      };
    }
  } catch { /* ignore */ }
  return null;
}
