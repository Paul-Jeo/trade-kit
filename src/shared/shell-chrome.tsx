import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react';

export interface ShellRightPanelControl {
  open: boolean;
  label: string;
  toggle: () => void;
}

export interface ShellChromeContextValue {
  hasSidebar: boolean;
  sidebarCollapsed: boolean;
  onToggleSidebar: (() => void) | null;
  rightPanel: ShellRightPanelControl | null;
  registerRightPanel: (control: ShellRightPanelControl | null) => void;
}

const ShellChromeContext = createContext<ShellChromeContextValue>({
  hasSidebar: false,
  sidebarCollapsed: false,
  onToggleSidebar: null,
  rightPanel: null,
  registerRightPanel: () => {},
});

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
  const [rightPanel, setRightPanel] = useState<ShellRightPanelControl | null>(null);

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
    setRightPanel(control);
  }, []);

  const value = useMemo<ShellChromeContextValue>(
    () => ({
      hasSidebar: sidebarState.hasSidebar,
      sidebarCollapsed: sidebarState.collapsed,
      onToggleSidebar: sidebarState.toggle,
      rightPanel,
      registerRightPanel,
    }),
    [sidebarState, rightPanel, registerRightPanel],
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
    registerRightPanel({open, label, toggle: stableToggle});
  }, [enabled, open, label, stableToggle, registerRightPanel]);

  useEffect(() => {
    return () => {
      registerRightPanel(null);
    };
  }, [registerRightPanel]);
}
