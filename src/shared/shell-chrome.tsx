import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';

export interface ShellRightPanelControl {
  open: boolean;
  label: string;
  toggle: () => void;
  unreadCount?: number;
  source?: 'page' | 'global';
}

export interface BotObjectContext {
  scopeKey: string;
  label: string;
  kindLabel: string;
  summary?: string;
}

export interface ShellChromeContextValue {
  hasSidebar: boolean;
  sidebarCollapsed: boolean;
  onToggleSidebar: (() => void) | null;
  rightPanel: ShellRightPanelControl | null;
  hasPageRightPanel: boolean;
  globalBotOpen: boolean;
  isCompactConcurrentViewport: boolean;
  botContext: BotObjectContext | null;
  registerRightPanel: (control: ShellRightPanelControl | null) => void;
  registerGlobalRightPanel: (control: ShellRightPanelControl | null) => void;
  registerBotContext: (context: BotObjectContext | null) => void;
}

const ShellChromeContext = createContext<ShellChromeContextValue>({
  hasSidebar: false,
  sidebarCollapsed: false,
  onToggleSidebar: null,
  rightPanel: null,
  hasPageRightPanel: false,
  globalBotOpen: false,
  isCompactConcurrentViewport: false,
  botContext: null,
  registerRightPanel: () => {},
  registerGlobalRightPanel: () => {},
  registerBotContext: () => {},
});

const COMPACT_CONCURRENT_QUERY = '(max-width: 1440px)';

function readCompactConcurrentViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(COMPACT_CONCURRENT_QUERY).matches
    : false;
}

export function ShellChromeProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [sidebarState, setSidebarState] = useState<{
    hasSidebar: boolean;
    collapsed: boolean;
    toggle: (() => void) | null;
  }>({
    hasSidebar: false,
    collapsed: false,
    toggle: null,
  });
  const [pageRightPanel, setPageRightPanel] = useState<ShellRightPanelControl | null>(null);
  const [globalRightPanel, setGlobalRightPanel] = useState<ShellRightPanelControl | null>(null);
  const [botContext, setBotContext] = useState<BotObjectContext | null>(null);
  const [isCompactConcurrentViewport, setIsCompactConcurrentViewport] = useState(
    readCompactConcurrentViewport,
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(COMPACT_CONCURRENT_QUERY);
    const sync = () => setIsCompactConcurrentViewport(media.matches);
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);

  const registerSidebar = useCallback(
    (next: {hasSidebar: boolean; collapsed: boolean; toggle: (() => void) | null}) => {
      setSidebarState(prev =>
        prev.hasSidebar === next.hasSidebar &&
        prev.collapsed === next.collapsed &&
        prev.toggle === next.toggle
          ? prev
          : next,
      );
    },
    [],
  );

  const registerRightPanel = useCallback((control: ShellRightPanelControl | null) => {
    setPageRightPanel(control ? {...control, source: 'page'} : null);
  }, []);

  const registerGlobalRightPanel = useCallback((control: ShellRightPanelControl | null) => {
    setGlobalRightPanel(control ? {...control, source: 'global'} : null);
  }, []);

  const registerBotContext = useCallback((next: BotObjectContext | null) => {
    setBotContext(prev => {
      if (prev === next) return prev;
      if (
        prev &&
        next &&
        prev.scopeKey === next.scopeKey &&
        prev.label === next.label &&
        prev.kindLabel === next.kindLabel &&
        prev.summary === next.summary
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const effectiveRightPanel = pageRightPanel ?? globalRightPanel;
  const globalBotOpen = Boolean(!pageRightPanel && globalRightPanel?.open);

  const value = useMemo<ShellChromeContextValue>(
    () => ({
      hasSidebar: sidebarState.hasSidebar,
      sidebarCollapsed: sidebarState.collapsed,
      onToggleSidebar: sidebarState.toggle,
      rightPanel: effectiveRightPanel,
      hasPageRightPanel: Boolean(pageRightPanel),
      globalBotOpen,
      isCompactConcurrentViewport,
      botContext,
      registerRightPanel,
      registerGlobalRightPanel,
      registerBotContext,
    }),
    [
      sidebarState,
      effectiveRightPanel,
      pageRightPanel,
      globalBotOpen,
      isCompactConcurrentViewport,
      botContext,
      registerRightPanel,
      registerGlobalRightPanel,
      registerBotContext,
    ],
  );

  return (
    <ShellChromeInternalContext.Provider value={registerSidebar}>
      <ShellChromeContext.Provider value={value}>{children}</ShellChromeContext.Provider>
    </ShellChromeInternalContext.Provider>
  );
}

const ShellChromeInternalContext = createContext<
  (next: {hasSidebar: boolean; collapsed: boolean; toggle: (() => void) | null}) => void
>(() => {});

export function useShellChrome(): ShellChromeContextValue {
  return useContext(ShellChromeContext);
}

export function useRegisterShellSidebar(
  hasSidebar: boolean,
  collapsed: boolean,
  onToggle: (() => void) | null,
) {
  const register = useContext(ShellChromeInternalContext);
  const toggleRef = useRef(onToggle);
  toggleRef.current = onToggle;
  const stableToggle = useCallback(() => {
    toggleRef.current?.();
  }, []);

  useEffect(() => {
    register({
      hasSidebar,
      collapsed,
      toggle: hasSidebar && onToggle ? stableToggle : null,
    });
  }, [register, hasSidebar, collapsed, onToggle, stableToggle]);

  useEffect(() => {
    return () => {
      register({hasSidebar: false, collapsed: false, toggle: null});
    };
  }, [register]);
}

export function useRegisterShellRightPanel(
  enabled: boolean,
  open: boolean,
  label: string,
  onToggle: () => void,
  unreadCount?: number,
) {
  const {registerRightPanel} = useShellChrome();
  const toggleRef = useRef(onToggle);
  toggleRef.current = onToggle;
  const stableToggle = useCallback(() => {
    toggleRef.current();
  }, []);

  useEffect(() => {
    if (!enabled) {
      registerRightPanel(null);
      return;
    }
    registerRightPanel({open, label, toggle: stableToggle, unreadCount, source: 'page'});
  }, [enabled, open, label, unreadCount, stableToggle, registerRightPanel]);

  useEffect(() => {
    return () => {
      registerRightPanel(null);
    };
  }, [registerRightPanel]);
}

export function useRegisterGlobalRightPanel(
  enabled: boolean,
  open: boolean,
  label: string,
  onToggle: () => void,
  unreadCount?: number,
) {
  const {registerGlobalRightPanel} = useShellChrome();
  const toggleRef = useRef(onToggle);
  toggleRef.current = onToggle;
  const stableToggle = useCallback(() => {
    toggleRef.current();
  }, []);

  useEffect(() => {
    if (!enabled) {
      registerGlobalRightPanel(null);
      return;
    }
    registerGlobalRightPanel({open, label, toggle: stableToggle, unreadCount, source: 'global'});
  }, [enabled, open, label, unreadCount, stableToggle, registerGlobalRightPanel]);

  useEffect(() => {
    return () => {
      registerGlobalRightPanel(null);
    };
  }, [registerGlobalRightPanel]);
}

export function useRegisterBotContext(context: BotObjectContext | null) {
  const {registerBotContext} = useShellChrome();
  const scopeKey = context?.scopeKey ?? '';
  const label = context?.label ?? '';
  const kindLabel = context?.kindLabel ?? '';
  const summary = context?.summary;

  useEffect(() => {
    if (!scopeKey) {
      registerBotContext(null);
      return;
    }
    registerBotContext({scopeKey, label, kindLabel, summary});
  }, [registerBotContext, scopeKey, label, kindLabel, summary]);

  useEffect(() => {
    return () => {
      registerBotContext(null);
    };
  }, [registerBotContext]);
}
