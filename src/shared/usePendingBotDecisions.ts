import {useEffect, useRef, useSyncExternalStore} from 'react';
import {useLocation} from 'react-router-dom';
import type {BotQuickModule} from '../bot-types.ts';
import {useSession} from './Accounts.tsx';
import {
  createPendingDecisionsController,
  type PendingDecisionsController,
  type PendingDecisionsSnapshot,
} from './bot-pending-decisions.ts';
import {usePresentationMode} from './presentation-mode.tsx';

export function usePendingBotDecisions(
  module: BotQuickModule,
  objectId?: string,
  enabled = true,
): PendingDecisionsSnapshot & {refresh: () => Promise<void>; allowed: boolean} {
  const {clientMode} = usePresentationMode();
  const {openAccess} = useSession();
  const location = useLocation();
  const allowed = enabled && !clientMode && !openAccess && !location.pathname.startsWith('/share/');

  const controllerRef = useRef<PendingDecisionsController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createPendingDecisionsController({
      module,
      objectId,
      enabled: allowed,
      clientMode,
      openAccess,
      pathname: location.pathname,
    });
  }

  const controller = controllerRef.current;

  useEffect(() => {
    controller.updateTarget({
      module,
      objectId,
      enabled: allowed,
      clientMode,
      openAccess,
      pathname: location.pathname,
    });
  }, [controller, module, objectId, allowed, clientMode, openAccess, location.pathname]);

  useEffect(() => {
    return () => {
      controller.dispose();
    };
  }, [controller]);

  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  return {
    ...snapshot,
    refresh: controller.refresh,
    allowed,
  };
}
