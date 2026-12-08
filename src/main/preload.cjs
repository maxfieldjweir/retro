// CommonJS on purpose: preload scripts run sandboxed, outside the ESM loader.
// This is the entire surface the host window has on the main process — and the
// only route to host commands anywhere in the app.

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('retro', {
  getState: invoke('host:getState'),
  applyNetwork: invoke('host:applyNetwork'),
  retry: invoke('host:retry'),
  openJoinPage: invoke('host:openJoinPage'),
  copyJoinUrl: invoke('host:copyJoinUrl'),

  session: {
    addColumn: invoke('session:addColumn'),
    renameColumn: invoke('session:renameColumn'),
    removeColumn: invoke('session:removeColumn'),
    moveColumn: invoke('session:moveColumn'),
    advance: invoke('session:advance'),
    setCardsVisible: invoke('session:setCardsVisible'),
    setNote: invoke('session:setNote'),
    discussNext: invoke('session:discussNext'),
    discussPrev: invoke('session:discussPrev'),
    startTimer: invoke('session:startTimer'),
    clearTimer: invoke('session:clearTimer'),
    clearNotice: invoke('session:clearNotice'),
    exportCsv: invoke('session:exportCsv'),
    end: invoke('session:end'),
    reset: invoke('session:reset'),
  },

  onState(callback) {
    const handler = (_event, state) => callback(state);
    ipcRenderer.on('host:state', handler);
    return () => ipcRenderer.off('host:state', handler);
  },
});
