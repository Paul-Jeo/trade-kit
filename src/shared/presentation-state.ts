import type {Notify} from './ui-interactions.ts';

let clientModeActive = false;

export function setClientModeFlag(on: boolean) {
  clientModeActive = on;
}

export function isClientModeActive(): boolean {
  return clientModeActive;
}

export function guardCrmNotify(notify: Notify, isAllowed: () => boolean = () => true): Notify {
  return (message) => {
    if (clientModeActive || !isAllowed()) return;
    notify(message);
  };
}
