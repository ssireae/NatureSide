export const isElectron = !!(window && window.process && window.process.type) || !!(window.api);

(() => {
  if (typeof window === 'undefined') return;
  const hostname = window.location.hostname;
  if (hostname && hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '') {
    const detectedUrl = window.location.origin;
    localStorage.setItem('pc_server_url', detectedUrl);
  }
})();

let cachedElectronServerUrl = null;
let serverUrlPromise = null;

export const getServerUrl = () => {
  if (isElectron) return cachedElectronServerUrl || 'http://127.0.0.1:3000';
  if (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) {
    return localStorage.getItem('pc_server_url') || window.location.origin;
  }
  return localStorage.getItem('pc_server_url') || 'http://localhost:3000';
};

export const getCachedElectronServerUrl = () => cachedElectronServerUrl;

export const resolveElectronServerUrl = () => {
  if (!isElectron) return Promise.resolve(getServerUrl());
  if (cachedElectronServerUrl) return Promise.resolve(cachedElectronServerUrl);
  if (serverUrlPromise) return serverUrlPromise;
  if (typeof window === 'undefined' || !window.api?.getServerStatus) {
    return Promise.resolve('http://127.0.0.1:3000');
  }
  serverUrlPromise = window.api
    .getServerStatus()
    .then((status) => {
      const port = Number(status?.port);
      const url = status?.localUrl || (Number.isFinite(port) && port > 0 ? `http://127.0.0.1:${port}` : 'http://127.0.0.1:3000');
      cachedElectronServerUrl = url;
      return url;
    })
    .catch(() => 'http://127.0.0.1:3000')
    .finally(() => {
      serverUrlPromise = null;
    });
  return serverUrlPromise;
};

export const setServerUrl = (url) => {
  localStorage.setItem('pc_server_url', url);
};
