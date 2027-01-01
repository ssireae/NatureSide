import { io } from 'socket.io-client';
import { isElectron } from './platform';

export function createSyncSocket(url, options) {
  // Electron opens a file URL without the guest's invitation query.
  const socket = io(url, { ...options, autoConnect: false, forceNew: true });
  let disposed = false;
  if (isElectron && window.api?.getTogetherConfig) {
    window.api.getTogetherConfig().then(config => {
      if (disposed) return;
      socket.io.opts.query = { code: config?.accessCode || '' };
      socket.connect();
    }).catch(error => console.error('Cannot read local sync configuration', error));
  } else {
    socket.connect();
  }
  return {
    socket,
    dispose() {
      disposed = true;
      socket.removeAllListeners();
      socket.disconnect();
    }
  };
}
