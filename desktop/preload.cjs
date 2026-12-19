const {contextBridge, ipcRenderer} = require('electron');

function listen(channel, callback) {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

if (process.isMainFrame) {
  if (typeof window !== 'undefined') {
    const reset = () => { void ipcRenderer.invoke('tk:resetSession').catch(() => {}); };
    window.addEventListener('trade-kit-session-expired', reset);
    window.addEventListener('trade-kit-session-changed', reset);
  }
  contextBridge.exposeInMainWorld('tradeKitDesktop', {
    setWhatsAppLayout: layout => ipcRenderer.invoke('tk:setWhatsAppLayout', layout),
    getStatus: () => ipcRenderer.invoke('tk:getStatus'),
    refreshSync: () => ipcRenderer.invoke('tk:refreshSync'),
    switchPlatform: platform => ipcRenderer.invoke('tk:switchPlatform', platform),
    switchSlot: slot => ipcRenderer.invoke('tk:switchSlot', slot),
    addSlot: () => ipcRenderer.invoke('tk:addSlot'),
    fillComposer: input => ipcRenderer.invoke('tk:fillComposer', input),
    setAutoTranslate: enabled => ipcRenderer.invoke('tk:setAutoTranslate', enabled),
    setWhatsAppZoom: zoom => ipcRenderer.invoke('tk:setWhatsAppZoom', zoom),
    setSendTranslateConfig: config => ipcRenderer.invoke('tk:setSendTranslateConfig', config),
    navigateHistory: direction => ipcRenderer.invoke('tk:navigateHistory', direction),
    onStatus: callback => listen('tk:status', callback),
    onActiveChat: callback => listen('tk:activeChat', callback),
    onSyncNotice: callback => listen('tk:syncNotice', callback),
  });
}
