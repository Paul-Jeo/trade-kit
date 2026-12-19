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
    bot: {
      getStatus: () => ipcRenderer.invoke('tk:botGetStatus'),
      checkCli: () => ipcRenderer.invoke('tk:botCheckCli'),
      setDefaultEffort: effort => ipcRenderer.invoke('tk:botSetDefaultEffort', effort),
      startSmokeTest: input => ipcRenderer.invoke('tk:botStartSmokeTest', input),
      cancelRun: runId => ipcRenderer.invoke('tk:botCancelRun', runId),
      revokeDevice: () => ipcRenderer.invoke('tk:botRevokeDevice'),
      bindServerDevice: () => ipcRenderer.invoke('tk:botBindServerDevice'),
      savePolicyWithDevice: patch => ipcRenderer.invoke('tk:botSavePolicyWithDevice', patch),
      triggerOwnRun: input => ipcRenderer.invoke('tk:botTriggerOwnRun', input),
      getSchedulerStatus: () => ipcRenderer.invoke('tk:botGetSchedulerStatus'),
      setSchedulerPaused: paused => ipcRenderer.invoke('tk:botSetSchedulerPaused', paused),
      getCodexAccounts: () => ipcRenderer.invoke('tk:botGetCodexAccounts'),
      refreshCodexAccounts: () => ipcRenderer.invoke('tk:botRefreshCodexAccounts'),
      startCodexLogin: input => ipcRenderer.invoke('tk:botStartCodexLogin', input),
      cancelCodexLogin: () => ipcRenderer.invoke('tk:botCancelCodexLogin'),
      logoutCodexAccount: input => ipcRenderer.invoke('tk:botLogoutCodexAccount', input),
      selectCodexAccountMode: mode => ipcRenderer.invoke('tk:botSelectCodexAccountMode', mode),
      openExternalUrl: url => ipcRenderer.invoke('tk:botOpenExternalUrl', url),
      listMcpServers: () => ipcRenderer.invoke('tk:botListMcpServers'),
      scanHostMcpServers: () => ipcRenderer.invoke('tk:botScanHostMcpServers'),
      saveMcpServer: input => ipcRenderer.invoke('tk:botSaveMcpServer', input),
      deleteMcpServer: id => ipcRenderer.invoke('tk:botDeleteMcpServer', id),
      toggleMcpServer: input => ipcRenderer.invoke('tk:botToggleMcpServer', input),
      importHostMcpServer: name => ipcRenderer.invoke('tk:botImportHostMcpServer', name),
      startBotChatTurn: input => ipcRenderer.invoke('tk:botStartBotChatTurn', input),
      cancelBotChatTurn: runId => ipcRenderer.invoke('tk:botCancelBotChatTurn', runId),
      onStatus: callback => listen('tk:botStatus', callback),
      onSchedulerStatus: callback => listen('tk:botSchedulerStatus', callback),
      onProgress: callback => listen('tk:botProgress', callback),
      onCodexAccounts: callback => listen('tk:codexAccounts', callback),
      onBotChatEvent: callback => listen('tk:botChatEvent', callback),
    },
  });
}
