import {useCallback, useEffect, useRef, useState} from 'react';
import {useLocation} from 'react-router-dom';
import type {BotQuickModule} from '../bot-types.ts';
import {useSession} from './Accounts.tsx';
import {
  EMPTY_PENDING_DECISIONS_SNAPSHOT,
  mountPendingDecisionsController,
  type PendingDecisionsController,
  type PendingDecisionsSnapshot,
} from './bot-pending-decisions.ts';

export function usePendingBotDecisions(
  module: BotQuickModule,
  objectId?: string,
  enabled = true,
): PendingDecisionsSnapshot & {refresh: () => Promise<void>; allowed: boolean} {
  const {openAccess} = useSession();
  const location = useLocation();
  const allowed = enabled && !openAccess && !location.pathname.startsWith('/share/');

  const [snapshot, setSnapshot] = useState<PendingDecisionsSnapshot>(EMPTY_PENDING_DECISIONS_SNAPSHOT);
  const controllerRef = useRef<PendingDecisionsController | null>(null);

  useEffect(() => {
    const mounted = mountPendingDecisionsController(
      {
        module,
        objectId,
        enabled: allowed,
        openAccess,
        pathname: location.pathname,
      },
      setSnapshot,
    );
    controllerRef.current = mounted.controller;
    return () => {
      mounted.cleanup();
      if (controllerRef.current === mounted.controller) {
        controllerRef.current = null;
      }
    };
  }, [module, objectId, allowed, openAccess, location.pathname]);

  const refresh = useCallback(async () => {
    await controllerRef.current?.refresh();
  }, []);

  return {
    ...snapshot,
    refresh,
    allowed,
  };
}
