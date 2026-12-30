import {useCallback, useEffect, useState} from 'react';
import type {TradeKitDesktopBridge} from '../chat-desktop-bridge.ts';
import {
  loadOrbitRailPrefs,
  removeSlotMetadata,
  reorderOrbitSlotKeys,
  saveOrbitRailPrefs,
  setSlotAlias,
  type OrbitRailPrefs,
} from './chat-orbit-rail.ts';

export function useOrbitRailState(bridge: TradeKitDesktopBridge | null) {
  const [orbitPrefs, setOrbitPrefs] = useState<OrbitRailPrefs>(() => loadOrbitRailPrefs());

  const commit = useCallback((updater: (prev: OrbitRailPrefs) => OrbitRailPrefs) => {
    setOrbitPrefs(prev => {
      const next = updater(prev);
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
    (key: string, alias: string) => {
      commit(prev => ({...prev, aliases: setSlotAlias(prev.aliases, key, alias)}));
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
      .syncSlotMetadata({aliases: orbitPrefs.aliases, order: orbitPrefs.slotOrder})
      .catch(() => {});
  }, [bridge, orbitPrefs.aliases, orbitPrefs.slotOrder]);

  return {
    orbitPrefs,
    toggleCompact,
    setUnreadOnly,
    toggleUnreadOnly,
    reorderSlots,
    renameSlot,
    cleanupSlot,
  };
}
