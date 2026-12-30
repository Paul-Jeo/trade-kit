const {contextBridge, ipcRenderer, webUtils} = require('electron');

function listen(channel, callback) {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

if (process.isMainFrame) {
  const droppedPaths = new Set();
  if (typeof window !== 'undefined') {
    const reset = () => { droppedPaths.clear(); void ipcRenderer.invoke('tk:resetSession').catch(() => {}); };
    window.addEventListener('trade-kit-session-expired', reset);
    window.addEventListener('trade-kit-session-changed', reset);
  }
  contextBridge.exposeInMainWorld('tradeKitDesktop', {
    platform: process.platform,
    setWindowTheme: theme => ipcRenderer.invoke('tk:setWindowTheme', theme),
    getAppInfo: () => ipcRenderer.invoke('tk:getAppInfo'),
    getDesktopPrefs: () => ipcRenderer.invoke('tk:getDesktopPrefs'),
    saveDesktopPrefs: patch => ipcRenderer.invoke('tk:saveDesktopPrefs', patch),
    syncSlotMetadata: input => ipcRenderer.invoke('tk:syncSlotMetadata', input),
    setWhatsAppLayout: layout => ipcRenderer.invoke('tk:setWhatsAppLayout', layout),
    getStatus: () => ipcRenderer.invoke('tk:getStatus'),
    refreshSync: () => ipcRenderer.invoke('tk:refreshSync'),
    switchPlatform: platform => ipcRenderer.invoke('tk:switchPlatform', platform),
    switchSlot: slot => ipcRenderer.invoke('tk:switchSlot', slot),
    addSlot: () => ipcRenderer.invoke('tk:addSlot'),
    removeSlot: input => ipcRenderer.invoke('tk:removeSlot', input),
    resetSlot: input => ipcRenderer.invoke('tk:resetSlot', input),
    reloadSlot: input => ipcRenderer.invoke('tk:reloadSlot', input),
    fillComposer: input => ipcRenderer.invoke('tk:fillComposer', input),
    setAutoTranslate: enabled => ipcRenderer.invoke('tk:setAutoTranslate', enabled),
    setWhatsAppZoom: zoom => ipcRenderer.invoke('tk:setWhatsAppZoom', zoom),
    setSendTranslateConfig: config => ipcRenderer.invoke('tk:setSendTranslateConfig', config),
    navigateHistory: direction => ipcRenderer.invoke('tk:navigateHistory', direction),
    getMetaLayoutPrefs: () => ipcRenderer.invoke('tk:getMetaLayoutPrefs'),
    setMetaLayoutPrefs: patch => ipcRenderer.invoke('tk:setMetaLayoutPrefs', patch),
    onStatus: callback => listen('tk:status', callback),
    onActiveChat: callback => listen('tk:activeChat', callback),
    onSyncNotice: callback => listen('tk:syncNotice', callback),
    onTrayNavigateSlot: callback => listen('tk:trayNavigateSlot', callback),
    onMetaLayoutPrefs: callback => listen('tk:metaLayoutPrefs', callback),
    bot: {
      getStatus: () => ipcRenderer.invoke('tk:botGetStatus'),
      checkCli: () => ipcRenderer.invoke('tk:botCheckCli'),
      setDefaultEffort: effort => ipcRenderer.invoke('tk:botSetDefaultEffort', effort),
      startSmokeTest: input => ipcRenderer.invoke('tk:botStartSmokeTest', input),
      cancelRun: runId => ipcRenderer.invoke('tk:botCancelRun', runId),
      revokeDevice: () => ipcRenderer.invoke('tk:botRevokeDevice'),
      bindServerDevice: () => ipcRenderer.invoke('tk:botBindServerDevice'),
      savePolicyWithDevice: patch => ipcRenderer.invoke('tk:botSavePolicyWithDevice', patch),
      saveGrantsWithDevice: input => ipcRenderer.invoke('tk:botSaveGrantsWithDevice', input),
      saveTakeoverWithDevice: input => ipcRenderer.invoke('tk:botSaveTakeoverWithDevice', input),
      triggerOwnRun: input => ipcRenderer.invoke('tk:botTriggerOwnRun', input),
      getSchedulerStatus: () => ipcRenderer.invoke('tk:botGetSchedulerStatus'),
      setSchedulerPaused: paused => ipcRenderer.invoke('tk:botSetSchedulerPaused', paused),
      getProviderAccounts: () => ipcRenderer.invoke('tk:botGetProviderAccounts'),
      refreshProviderAccounts: input => ipcRenderer.invoke('tk:botRefreshProviderAccounts', input),
      setAutoSwitchEnabled: input => ipcRenderer.invoke('tk:botSetAutoSwitchEnabled', input),
      selectProviderAccount: input => ipcRenderer.invoke('tk:botSelectProviderAccount', input),
      reorderProviderAccounts: input => ipcRenderer.invoke('tk:botReorderProviderAccounts', input),
      togglePauseProviderAccount: input => ipcRenderer.invoke('tk:botTogglePauseProviderAccount', input),
      startProviderCliLogin: input => ipcRenderer.invoke('tk:botStartProviderCliLogin', input),
      cancelProviderCliLogin: input => ipcRenderer.invoke('tk:botCancelProviderCliLogin', input),
      installProviderCli: input => ipcRenderer.invoke('tk:botInstallProviderCli', input),
      saveProviderApiAccount: input => ipcRenderer.invoke('tk:botSaveProviderApiAccount', input),
      removeProviderAccount: input => ipcRenderer.invoke('tk:botRemoveProviderAccount', input),
      renameProviderAccount: input => ipcRenderer.invoke('tk:botRenameProviderAccount', input),
      updateProviderConfig: input => ipcRenderer.invoke('tk:botUpdateProviderConfig', input),
      pickChatAttachments: () => ipcRenderer.invoke('tk:botPickChatAttachments'),
      readChatAttachments: async paths => {
        if (!Array.isArray(paths) || !paths.length || paths.length > 6 || !paths.every(path => droppedPaths.has(path))) {
          return {ok: false, attachments: [], error: '请重新拖入最多 6 个本机文件'};
        }
        for (const path of paths) droppedPaths.delete(path);
        return ipcRenderer.invoke('tk:botReadChatAttachments', paths);
      },
      getPathForFile: file => {
        const path = webUtils?.getPathForFile?.(file) || '';
        if (path) {
          droppedPaths.delete(path);
          droppedPaths.add(path);
          if (droppedPaths.size > 6) droppedPaths.delete(droppedPaths.values().next().value);
        }
        return path;
      },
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
      reconnectCore: input => ipcRenderer.invoke('tk:botReconnectCore', input),
      startBotChatTurn: input => ipcRenderer.invoke('tk:botStartBotChatTurn', input),
      cancelBotChatTurn: runId => ipcRenderer.invoke('tk:botCancelBotChatTurn', runId),
      runChatSuggest: input => ipcRenderer.invoke('tk:botRunChatSuggest', input),
      cancelChatSuggest: runId => ipcRenderer.invoke('tk:botCancelChatSuggest', runId),
      listBotSkills: () => ipcRenderer.invoke('tk:botListBotSkills'),
      scanHostSkills: () => ipcRenderer.invoke('tk:botScanHostSkills'),
      getBotHome: input => ipcRenderer.invoke('tk:botGetBotHome', input),
      syncBotHome: input => ipcRenderer.invoke('tk:botSyncBotHome', input),
      openBotWorkspace: input => ipcRenderer.invoke('tk:botOpenBotWorkspace', input),
      pickBotWorkspace: () => ipcRenderer.invoke('tk:botPickBotWorkspace'),
      importBotHomeDocument: input => ipcRenderer.invoke('tk:botImportBotHomeDocument', input),
      getBotCapabilities: input => ipcRenderer.invoke('tk:botGetBotCapabilities', input),
      runBotTidyUpNow: input => ipcRenderer.invoke('tk:botRunBotTidyUpNow', input),
      sendReplyDraftNow: input => ipcRenderer.invoke('tk:botSendReplyDraftNow', input),
      getAutoSendStatus: () => ipcRenderer.invoke('tk:botGetAutoSendStatus'),
      setAutoSendPaused: paused => ipcRenderer.invoke('tk:botSetAutoSendPaused', paused),
      onStatus: callback => listen('tk:botStatus', callback),
      onSchedulerStatus: callback => listen('tk:botSchedulerStatus', callback),
      onProgress: callback => listen('tk:botProgress', callback),
      onProviderAccounts: callback => listen('tk:providerAccounts', callback),
      onProviderCliInstallProgress: callback => listen('tk:providerCliInstallProgress', callback),
      onCodexAccounts: callback => listen('tk:codexAccounts', callback),
      onBotChatEvent: callback => listen('tk:botChatEvent', callback),
      onWorkspaceMutated: callback => listen('tk:botWorkspaceMutated', callback),
      onBotNotificationClick: callback => listen('tk:botNotificationClick', callback),
    },
  });
}
