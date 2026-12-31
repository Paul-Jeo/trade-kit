import type {SVGProps} from 'react';

export interface LinearIconProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height'> {
  size?: number;
}

function baseProps(size: number, props: LinearIconProps): SVGProps<SVGSVGElement> {
  const {className, ...rest} = props;
  return {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
    className: className ? `linear-ic ${className}` : 'linear-ic',
    ...rest,
  };
}

/* ==========================================================================
   Tier 1: Core Navigation & Modules (1.5px unified linear geometry)
   ========================================================================== */

export function LinearGridIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/>
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/>
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/>
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>
    </svg>
  );
}

export function LinearChatsIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M16 10.5a5.5 5.5 0 0 1-5.5 5.5H6l-2.5 2V10.5A5.5 5.5 0 0 1 9 5h1.5A5.5 5.5 0 0 1 16 10.5Z"/>
      <path d="M16 8.5h1.5a4 4 0 0 1 4 4v5.5L19 16h-4a3.9 3.9 0 0 1-2.5-.9"/>
    </svg>
  );
}

export function LinearRadarIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="12" cy="12" r="8.5"/>
      <circle cx="12" cy="12" r="4.5"/>
      <path d="M12 12 17.5 6.5"/>
      <circle cx="12" cy="12" r="1" fill="currentColor" stroke="none"/>
    </svg>
  );
}

export function LinearUsersIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="9.5" cy="7.5" r="3.5"/>
      <path d="M3.5 19.5a6 6 0 0 1 12 0"/>
      <path d="M16 4.5a3 3 0 0 1 0 6"/>
      <path d="M17.5 14a5 5 0 0 1 3 4.5"/>
    </svg>
  );
}

export function LinearCalPinIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M8 3.5v2.5M16 3.5v2.5M4 9h16"/>
      <path d="M12 20H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v4"/>
      <path d="M18 14a2.5 2.5 0 0 0-2.5 2.5c0 2 2.5 4.5 2.5 4.5s2.5-2.5 2.5-4.5A2.5 2.5 0 0 0 18 14Z"/>
      <circle cx="18" cy="16.5" r=".7" fill="currentColor" stroke="none"/>
    </svg>
  );
}

export function LinearNotebookIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="5" y="3.5" width="14" height="17" rx="2"/>
      <path d="M9 3.5v17M12.5 8.5h3.5M12.5 12h3.5M12.5 15.5h2"/>
    </svg>
  );
}

export function LinearDocsIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8.5Z"/>
      <path d="M14 3.5V8.5h4.5M9 12.5h6M9 16h4"/>
    </svg>
  );
}

export function LinearRobotIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="4" y="7" width="16" height="13" rx="4"/>
      <path d="M12 7V3H9M2 12v3m20-3v3M9 12v2m6-2v2M10 17h4"/>
    </svg>
  );
}

export function LinearAiNodeIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="12" cy="12" r="3"/>
      <circle cx="12" cy="4.5" r="1.5"/>
      <circle cx="18.5" cy="16.5" r="1.5"/>
      <circle cx="5.5" cy="16.5" r="1.5"/>
      <path d="M12 6v3M14.6 13.5l2.6 2M9.4 13.5l-2.6 2"/>
    </svg>
  );
}

export function LinearBookIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4.5 19V5.5A2 2 0 0 1 6.5 3.5h13v17h-13a2 2 0 0 1 0-4h13"/>
    </svg>
  );
}

export function LinearCompassIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="12" cy="12" r="8.5"/>
      <polygon points="15.2 8.8 13.4 13.4 8.8 15.2 10.6 10.6 15.2 8.8"/>
    </svg>
  );
}

export function LinearWorkflowIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="3.5" y="4.5" width="5.5" height="5" rx="1"/>
      <rect x="15" y="4.5" width="5.5" height="5" rx="1"/>
      <rect x="9.25" y="14.5" width="5.5" height="5" rx="1"/>
      <path d="M9 7h6M12 7v7.5"/>
    </svg>
  );
}

export function LinearMegaphoneIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 10.5v3a1.5 1.5 0 0 0 1.5 1.5H8l7.5 4V5L8 9H5.5A1.5 1.5 0 0 0 4 10.5Z"/>
      <path d="M18.5 9.5a3.5 3.5 0 0 1 0 5"/>
    </svg>
  );
}

export function LinearGearIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="12" cy="12" r="3"/>
      <path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M18 6l-1.4 1.4M7.4 16.6 6 18"/>
    </svg>
  );
}

/* ==========================================================================
   Tier 2: Inline Channels & Toolbar Micro-Actions
   ========================================================================== */

export function LinearMailIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="3.5" y="5.5" width="17" height="13" rx="2"/>
      <path d="m4.5 7 7.5 5.5L19.5 7"/>
    </svg>
  );
}

export function LinearPhoneIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M6.5 4.5h3l1.5 4-2 1.5a11 11 0 0 0 5 5l1.5-2 4 1.5v3a2 2 0 0 1-2.2 2A14.5 14.5 0 0 1 4.5 6.7 2 2 0 0 1 6.5 4.5Z"/>
    </svg>
  );
}

export function LinearWhatsAppIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M12 3.5a8.5 8.5 0 0 0-7.4 12.7L3.5 20.5l4.4-1.1A8.5 8.5 0 1 0 12 3.5Z"/>
      <path d="M9.5 9.2c.3-.5.7-.5 1 0l.7 1.3c.2.4.1.8-.2 1.1l-.4.4a5.5 5.5 0 0 0 2.4 2.4l.4-.4c.3-.3.7-.4 1.1-.2l1.3.7c.5.3.5.7 0 1a2.2 2.2 0 0 1-2.1.5 7.4 7.4 0 0 1-4.7-4.7 2.2 2.2 0 0 1 .5-2.1Z"/>
    </svg>
  );
}

export function LinearZaloIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4.5 11.75C4.5 7.47 7.86 4 12 4c4.14 0 7.5 3.47 7.5 7.75 0 4.28-3.36 7.75-7.5 7.75-1.33 0-2.58-.36-3.67-.99L4.75 19.5l.99-3.45A7.7 7.7 0 0 1 4.5 11.75Z"/>
      <path d="M9.2 9.2h5.6l-5.6 5.6h5.6"/>
    </svg>
  );
}

export function LinearMetaIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M7.2 8.2c-2 0-3.7 2.2-3.7 4.4 0 1.8 1.1 3.2 2.7 3.2 1.7 0 3.1-1.6 4.4-3.8l1.4-2.3c1.3-2.2 2.7-3.5 4.8-3.5 2 0 3.7 2.2 3.7 4.4 0 1.8-1.1 3.2-2.7 3.2-1.7 0-3.1-1.6-4.4-3.8l-1.4-2.3C10.7 9.9 9.3 8.2 7.2 8.2Z"/>
    </svg>
  );
}

export function LinearTranslateIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4.5 8.5h11m-3-3 3 3-3 3"/>
      <path d="M19.5 15.5h-11m3 3-3-3 3-3"/>
    </svg>
  );
}

export function LinearDockLeftIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2"/>
      <path d="M9.5 4.5v15"/>
    </svg>
  );
}

export function LinearDockRightIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2"/>
      <path d="M14.5 4.5v15"/>
    </svg>
  );
}

export function LinearDockSwapIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M8 7 3.5 12 8 17M16 7l4.5 5-4.5 5"/>
    </svg>
  );
}

export function LinearGrip6Icon({className, ...props}: Omit<SVGProps<SVGSVGElement>, 'width' | 'height'>) {
  return (
    <svg
      width={10}
      height={16}
      viewBox="0 0 12 20"
      fill="currentColor"
      aria-hidden="true"
      className={className ? `linear-ic ${className}` : 'linear-ic'}
      {...props}
    >
      <circle cx="4" cy="5" r="1"/>
      <circle cx="8" cy="5" r="1"/>
      <circle cx="4" cy="10" r="1"/>
      <circle cx="8" cy="10" r="1"/>
      <circle cx="4" cy="15" r="1"/>
      <circle cx="8" cy="15" r="1"/>
    </svg>
  );
}

export function LinearUnreadIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="12" cy="12" r="8"/>
      <circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>
    </svg>
  );
}

export function LinearNextIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M5 12h14m-5.5-5.5L19 12l-5.5 5.5"/>
    </svg>
  );
}

export function LinearSearchIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <circle cx="11" cy="11" r="7"/>
      <path d="m20 20-3.5-3.5"/>
    </svg>
  );
}

export function LinearCopyIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="9" y="9" width="11" height="11" rx="2"/>
      <path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1"/>
    </svg>
  );
}

export function LinearSaveIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M5 4.5h11l3 3v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1v-14a1 1 0 0 1 1-1Z"/>
      <path d="M8 4.5v5h7v-5M8 19.5v-5h8v5"/>
    </svg>
  );
}

export function LinearEyeIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z"/>
      <circle cx="12" cy="12" r="2.5"/>
    </svg>
  );
}

export function LinearCloseIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M18 6 6 18M6 6l12 12"/>
    </svg>
  );
}

export function LinearChevronRightIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m9 6 6 6-6 6"/>
    </svg>
  );
}

export function LinearChevronLeftIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m15 6-6 6 6 6"/>
    </svg>
  );
}

export function LinearChevronDownIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="m7 10 5 5 5-5"/>
    </svg>
  );
}

export function LinearMenuIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 7h16M4 12h16M4 17h16"/>
    </svg>
  );
}

export function LinearPlusIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M12 5v14M5 12h14"/>
    </svg>
  );
}

export function LinearEditIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M16.5 4.5 19.5 7.5 8.5 18.5H5.5v-3L16.5 4.5Z"/>
      <path d="m14 7 3 3"/>
    </svg>
  );
}

export function LinearTrashIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4.5 7h15M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2"/>
      <path d="M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5l1-12"/>
      <path d="M10 11v5.5M14 11v5.5"/>
    </svg>
  );
}

export function LinearListIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 7h16M4 12h10M4 17h16"/>
    </svg>
  );
}

export function LinearExportIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M12 15V4m0 0-4 4m4-4 4 4M4.5 15.5v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3"/>
    </svg>
  );
}

export function LinearSyncIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M20 11a8 8 0 0 0-14.5-4.5M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5M20 20v-4h-4"/>
    </svg>
  );
}

export function LinearBuildingIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="4.5" y="3.5" width="11" height="17" rx="1.5"/>
      <path d="M15.5 9.5h4a1 1 0 0 1 1 1v10h-5M8.5 7.5h3M8.5 11.5h3M8.5 15.5h3"/>
    </svg>
  );
}

export function LinearFolderIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l1.8 2h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z"/>
    </svg>
  );
}

export function LinearSignOutIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M9.5 4.5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h3.5"/>
      <path d="M15 8.5 19.5 12 15 15.5M19.5 12H9.5"/>
    </svg>
  );
}

export function LinearExpandOutIcon({size = 16, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M14.5 4.5h5v5M19.5 4.5l-7 7"/>
      <path d="M18.5 13.5v4a2 2 0 0 1-2 2h-10a2 2 0 0 1-2-2v-10a2 2 0 0 1 2-2h4"/>
    </svg>
  );
}

export function LinearLayoutIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2"/>
      <path d="M3.5 9.5h17M9.5 9.5v10"/>
    </svg>
  );
}

export function LinearPlugIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M9 3.5v4M15 3.5v4M6.5 7.5h11v3a5.5 5.5 0 0 1-11 0v-3Z"/>
      <path d="M12 16v4.5"/>
    </svg>
  );
}

export function LinearDesktopIcon({size = 14, ...props}: LinearIconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <rect x="3.5" y="4.5" width="17" height="12" rx="2"/>
      <path d="M8.5 19.5h7M12 16.5v3"/>
    </svg>
  );
}

/* ==========================================================================
   Tier 3: Minimalist 1.5px Linear Empty & Error State Emblems (56×56)
   ========================================================================== */

export function EmptyTrayEmblem({size = 56, className, ...props}: LinearIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 56 56"
      fill="none"
      aria-hidden="true"
      className={className ? `linear-emblem ${className}` : 'linear-emblem'}
      {...props}
    >
      <rect x="10" y="14" width="36" height="28" rx="4" stroke="currentColor" strokeWidth="1.5"/>
      <path d="M10 31h11l3 4h8l3-4h11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M20 22h16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity=".45"/>
      <circle cx="42" cy="14" r="3" fill="var(--brand)"/>
    </svg>
  );
}

export function EmptyCalendarEmblem({size = 56, className, ...props}: LinearIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 56 56"
      fill="none"
      aria-hidden="true"
      className={className ? `linear-emblem ${className}` : 'linear-emblem'}
      {...props}
    >
      <rect x="9" y="13" width="30" height="28" rx="4" stroke="currentColor" strokeWidth="1.5"/>
      <path d="M17 9v6M31 9v6M9 22h30" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
      <path d="M16 32c4-4 8 2 13-3" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.5 3" strokeLinecap="round"/>
      <path d="M41 25a5 5 0 0 0-5 5c0 4 5 9 5 9s5-5 5-9a5 5 0 0 0-5-5Z" stroke="currentColor" strokeWidth="1.5" fill="var(--surface)"/>
      <circle cx="41" cy="30" r="2.5" fill="var(--brand)"/>
    </svg>
  );
}

export function ErrorEmblem({size = 56, className, ...props}: LinearIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 56 56"
      fill="none"
      aria-hidden="true"
      className={className ? `linear-emblem ${className}` : 'linear-emblem'}
      {...props}
    >
      <circle cx="28" cy="28" r="17" stroke="currentColor" strokeWidth="1.5"/>
      <path d="M28 20v10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/>
      <circle cx="28" cy="35" r="2.5" fill="var(--danger)"/>
    </svg>
  );
}
