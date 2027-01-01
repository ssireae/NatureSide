const fs = require('fs');
const path = require('path');

let pendingAuthCallback = null;
let lastAutoCaptureAt = 0;

function setAuthCaptureCallback(cb) {
  pendingAuthCallback = cb;
}

async function exportSessionCookiesTxt(ses, userDataPath) {
  try {
    const allCookies = await ses.cookies.get({});
    const ytCookies = allCookies.filter(
      (c) => c.domain && (c.domain.includes('youtube.com') || c.domain.includes('google.com'))
    );
    const hasAuthCookie = ytCookies.some((c) => c.name === '__Secure-3PAPISID' || c.name === 'SAPISID');
    if (!hasAuthCookie) return;

    const lines = ['# Netscape HTTP Cookie File'];
    for (const c of ytCookies) {
      const includeSubdomains = c.domain.startsWith('.') ? 'TRUE' : 'FALSE';
      const secure = c.secure ? 'TRUE' : 'FALSE';
      const expires = c.expirationDate ? Math.floor(c.expirationDate) : 0;
      lines.push(`${c.domain}\t${includeSubdomains}\t${c.path || '/'}\t${secure}\t${expires}\t${c.name}\t${c.value}`);
    }
    fs.writeFileSync(path.join(userDataPath, 'cookies.txt'), lines.join('\n') + '\n', 'utf8');
  } catch (e) {
    console.error('[Cookies] Failed to export session cookies.txt:', e.message);
  }
}

function attachYTMusicAuthCapture(ses, userDataPath) {
  if (ses._authCaptureAttached) return;
  ses._authCaptureAttached = true;

  ses.webRequest.onBeforeSendHeaders(
    { urls: ['*://music.youtube.com/youtubei/v1/*'] },
    (details, callback) => {
      const lowerHeaders = {};
      for (const key in details.requestHeaders) {
        lowerHeaders[key.toLowerCase()] = details.requestHeaders[key];
      }

      const authHeader = lowerHeaders['authorization'];
      const cookieHeader = lowerHeaders['cookie'];
      const hasValidAuth =
        authHeader &&
        cookieHeader &&
        (cookieHeader.includes('__Secure-3PAPISID=') || cookieHeader.includes('SAPISID='));

      if (hasValidAuth) {
        const now = Date.now();
        const needsPending = typeof pendingAuthCallback === 'function';
        if (needsPending || now - lastAutoCaptureAt > 60000) {
          lastAutoCaptureAt = now;
          const headers = {
            cookie: cookieHeader,
            authorization: authHeader,
            'user-agent':
              lowerHeaders['user-agent'] ||
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36',
            accept: '*/*',
            origin: 'https://music.youtube.com',
            'x-origin': 'https://music.youtube.com',
            'x-goog-authuser': lowerHeaders['x-goog-authuser'] || '0',
            'content-type': 'application/json',
          };

          try {
            const browserJsonPath = path.join(userDataPath, 'browser.json');
            fs.writeFileSync(browserJsonPath, JSON.stringify(headers, null, 2));
            console.log('[Auth] Captured valid YT Music credentials to:', browserJsonPath);
            exportSessionCookiesTxt(ses, userDataPath);
          } catch (err) {
            console.error('[Auth] Failed to write browser.json:', err.message);
          }

          if (needsPending) {
            const cb = pendingAuthCallback;
            pendingAuthCallback = null;
            cb();
          }
        }
      }

      callback({ cancel: false, requestHeaders: details.requestHeaders });
    }
  );
}

module.exports = {
  attachYTMusicAuthCapture,
  setAuthCaptureCallback,
};
