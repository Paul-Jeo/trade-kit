import {useCallback, useEffect, useState} from 'react';
import type {DesktopLiveViewSummary, DesktopSyncStatus, TradeKitDesktopBridge} from '../chat-desktop-bridge.ts';
import type {ChatPlatform, WaAccount} from '../chat-types.ts';
import {
  loadOrbitRailPrefs,
  reconcileOrbitPrefsFromAccounts,
  removeSlotMetadata,
  reorderOrbitSlotKeys,
  saveOrbitRailPrefs,
  setSlotAlias,
  setSlotCompanyId,
  setSlotPendingSync,
  type OrbitRailPrefs,
} from './chat-orbit-rail.ts';

export function useOrbitRailState(bridge: TradeKitDesktopBridge | null) {
  const [orbitPrefs, setOrbitPrefs] = useState<OrbitRailPrefs>(() => loadOrbitRailPrefs());

  const commit = useCallback((updater: (prev: OrbitRailPrefs) => OrbitRailPrefs) => {
    setOrbitPrefs(prev => {
      const next = updater(prev);
      if (next === prev) return prev;
      saveOrbitRailPrefs(next);
      return next;
    });
  }, []);

  const toggleCompact = useCallback(() => {
    commit(prev => ({...prev, compact: !prev.compact}));
  }, [commit]);

  const setUnreadOnly = useCallback((unreadOnly: boolean) => {
    commit(prev => ({...prev, unreadOnly}));
  }, [commit]);

  const toggleUnreadOnly = useCallback(() => {
    commit(prev => ({...prev, unreadOnly: !prev.unreadOnly}));
  }, [commit]);

  const reorderSlots = useCallback(
    (visibleOrAllKeys: readonly string[], fromKey: string, toKey: string) => {
      commit(prev => {
        const merged = [
          ...prev.slotOrder,
          ...visibleOrAllKeys.filter(key => !prev.slotOrder.includes(key)),
        ];
        return {...prev, slotOrder: reorderOrbitSlotKeys(merged, fromKey, toKey)};
      });
    },
    [commit],
  );

  const renameSlot = useCallback(
    (key: string, alias: string, companyId?: string | null, options?: {pending?: boolean}) => {
      commit(prev => {
        const aliases = setSlotAlias(prev.aliases, key, alias);
        const companyIds = companyId === undefined ? prev.companyIds : setSlotCompanyId(prev.companyIds, key, companyId);
        let pendingSync = prev.pendingSync;
        if (options?.pending === true) {
          pendingSync = setSlotPendingSync(pendingSync, key, {
            alias: true,
            ...(companyId !== undefined ? {companyId: true} : {}),
          });
        } else if (options?.pending === false) {
          pendingSync = setSlotPendingSync(pendingSync, key, null);
        }
        return {
          ...prev,
          aliases,
          ...(companyIds ? {companyIds} : {companyIds: undefined}),
          ...(pendingSync ? {pendingSync} : {pendingSync: undefined}),
        };
      });
    },
    [commit],
  );

  const reconcileWithAccounts = useCallback(
    (input: {
      accounts: readonly WaAccount[];
      liveViews?: readonly DesktopLiveViewSummary[];
      activePlatform?: ChatPlatform;
      desktopStatus?: DesktopSyncStatus | null;
    }) => {
      commit(prev => reconcileOrbitPrefsFromAccounts({prefs: prev, ...input}));
    },
    [commit],
  );

  const cleanupSlot = useCallback(
    (key: string) => {
      commit(prev => removeSlotMetadata(prev, key));
    },
    [commit],
  );

  useEffect(() => {
    if (!bridge || typeof bridge.syncSlotMetadata !== 'function') return;
    void bridge
      .syncSlotMetadata({
        aliases: orbitPrefs.aliases,
        ...(orbitPrefs.companyIds ? {companyIds: orbitPrefs.companyIds} : {}),
        order: orbitPrefs.slotOrder,
      })
      .catch(() => {});
  }, [bridge, orbitPrefs.aliases, orbitPrefs.companyIds, orbitPrefs.slotOrder]);

  return {
    orbitPrefs,
    toggleCompact,
    setUnreadOnly,
    toggleUnreadOnly,
    reorderSlots,
    renameSlot,
    reconcileWithAccounts,
    cleanupSlot,
  };
}
