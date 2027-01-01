const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miniApi', {
  onState: (callback) => {
    const handler = (_, payload) => callback(payload);
    ipcRenderer.on('mini-player:state', handler);
    return () => ipcRenderer.removeListener('mini-player:state', handler);
  },
  onAnimate: (callback) => {
    const handler = (_, payload) => callback(payload);
    ipcRenderer.on('mini-player:animate', handler);
    return () => ipcRenderer.removeListener('mini-player:animate', handler);
  },
  sendAction: (action, payload = {}) => {
    ipcRenderer.send('mini-player:action', { action, ...payload });
  },
  notifyReady: () => {
    ipcRenderer.send('mini-player:ready');
  },
});
