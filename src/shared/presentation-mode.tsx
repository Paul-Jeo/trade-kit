import {createContext, useContext, useEffect, useState, type ReactNode} from 'react';
import {setClientModeFlag} from './presentation-state';

const STORAGE_KEY = 'trade-os-presentation-mode';

type PresentationContextValue = {
  clientMode: boolean;
  toggleClientMode: () => void;
  setClientMode: (next: boolean) => void;
};

const PresentationContext = createContext<PresentationContextValue>({
  clientMode: false,
  toggleClientMode: () => {},
  setClientMode: () => {},
});

function readInitialMode(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function PresentationModeProvider({children}: {children: ReactNode}) {
  const [clientMode, setClientModeState] = useState<boolean>(() => {
    const initial = readInitialMode();
    setClientModeFlag(initial);
    return initial;
  });

  useEffect(() => {
    setClientModeFlag(clientMode);
    document.body.classList.toggle('client-presentation-mode', clientMode);
    try {
      sessionStorage.setItem(STORAGE_KEY, clientMode ? '1' : '0');
    } catch {
      /* sessionStorage may be unavailable */
    }
    return () => {
      document.body.classList.remove('client-presentation-mode');
    };
  }, [clientMode]);

  const setClientMode = (next: boolean) => {
    setClientModeFlag(next);
    setClientModeState(next);
  };
  const toggleClientMode = () => setClientModeState(v => {
    const next = !v;
    setClientModeFlag(next);
    return next;
  });

  return (
    <PresentationContext.Provider value={{clientMode, toggleClientMode, setClientMode}}>
      {children}
    </PresentationContext.Provider>
  );
}

export function usePresentationMode() {
  return useContext(PresentationContext);
}
