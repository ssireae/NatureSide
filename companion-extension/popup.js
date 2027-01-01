const ytBadge = document.getElementById('yt-badge');
const ytHint = document.getElementById('yt-hint');
const codeInput = document.getElementById('pair-code');
const portInput = document.getElementById('port-input');
const connectBtn = document.getElementById('connect-btn');
const openYtmBtn = document.getElementById('open-ytm-btn');
const statusMsg = document.getElementById('status-msg');

let ytCookies = [];
let hasAuthCookie = false;

function setStatus(text, kind = '') {
  statusMsg.textContent = text;
  statusMsg.className = `status ${kind}`.trim();
}

async function checkYouTubeSession() {
  try {
    const all = await chrome.cookies.getAll({ domain: 'youtube.com' });
    ytCookies = (all || []).map((c) => ({
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      expirationDate: c.expirationDate || 0,
      name: c.name,
      value: c.value,
    }));
    hasAuthCookie = ytCookies.some(
      (c) => (c.name === '__Secure-3PAPISID' || c.name === 'SAPISID') && Boolean(c.value)
    );

    if (hasAuthCookie) {
      ytBadge.textContent = 'Signed in';
      ytBadge.className = 'badge ok';
      connectBtn.disabled = false;
    } else {
      ytBadge.textContent = 'Signed out';
      ytBadge.className = 'badge warn';
      ytHint.innerHTML = 'Sign in at <strong>music.youtube.com</strong> in this browser first, then come back here and enter your Pairing Code.';
      connectBtn.disabled = true;
    }
  } catch (err) {
    ytBadge.textContent = 'Error';
    ytBadge.className = 'badge warn';
    setStatus(`Could not inspect browser cookies: ${err.message}`, 'err');
  }
}

async function checkLocalApp() {
  const port = Number(portInput.value) || 3000;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/pairing-info`);
    if (!res.ok) return;
    const data = await res.json();
    if (data?.ready && !data.pairingActive) {
      setStatus('Open "Connect YouTube Music" inside NatureSide to generate a pairing code.', '');
    } else if (data?.pairingActive) {
      setStatus('NatureSide is ready for your pairing code.', 'ok');
    }
  } catch {
    setStatus('NatureSide desktop app was not detected on localhost. Launch NatureSide first.', '');
  }
}

connectBtn.addEventListener('click', async () => {
  const code = codeInput.value.trim().toUpperCase();
  const port = Number(portInput.value) || 3000;
  if (code.length < 6) {
    setStatus('Enter the 8-character pairing code shown in NatureSide.', 'err');
    return;
  }
  if (!hasAuthCookie) {
    setStatus('Please sign in to music.youtube.com in this browser first.', 'err');
    return;
  }

  connectBtn.disabled = true;
  connectBtn.textContent = 'Verifying...';
  setStatus('Sending YouTube session to NatureSide on 127.0.0.1...', '');

  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, cookies: ytCookies }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      setStatus(data?.error || `Pairing failed (HTTP ${res.status}).`, 'err');
    } else {
      const label = data.accountName ? ` as ${data.accountName}` : '';
      setStatus(`Connected${label}! You can close this extension popup.`, 'ok');
    }
  } catch (err) {
    setStatus(`Could not reach NatureSide on port ${port}: ${err.message}`, 'err');
  } finally {
    connectBtn.disabled = !hasAuthCookie;
    connectBtn.textContent = 'Connect to NatureSide';
  }
});

openYtmBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://music.youtube.com' });
});

portInput.addEventListener('change', checkLocalApp);

checkYouTubeSession().then(checkLocalApp);
