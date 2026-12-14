let clientModeActive = false;

export function setClientModeFlag(on: boolean) {
  clientModeActive = on;
}

export function isClientModeActive(): boolean {
  return clientModeActive;
}
