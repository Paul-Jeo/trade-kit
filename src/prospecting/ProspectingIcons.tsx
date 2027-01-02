import type {SVGProps} from 'react';
import {
  LinearBuildingIcon,
  LinearChevronDownIcon,
  LinearChevronLeftIcon,
  LinearChevronRightIcon,
  LinearCloseIcon,
  LinearCopyIcon,
  LinearDockLeftIcon,
  LinearExpandOutIcon,
  LinearFolderIcon,
  LinearListIcon,
  LinearMenuIcon,
  LinearPlusIcon,
  LinearRadarIcon,
  LinearRobotIcon,
  LinearSearchIcon,
  LinearSyncIcon,
  LinearUsersIcon,
} from '../shared/LinearIcons';
import type {ProspectingViewId} from './prospecting-b1-state';

export {
  LinearBuildingIcon,
  LinearChevronDownIcon,
  LinearChevronLeftIcon,
  LinearChevronRightIcon,
  LinearCloseIcon,
  LinearCopyIcon,
  LinearDockLeftIcon,
  LinearExpandOutIcon,
  LinearFolderIcon,
  LinearListIcon,
  LinearMenuIcon,
  LinearPlusIcon,
  LinearRadarIcon,
  LinearRobotIcon,
  LinearSearchIcon,
  LinearSyncIcon,
  LinearUsersIcon,
};

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height'> {
  size?: number;
}

function baseProps(size: number, props: IconProps): SVGProps<SVGSVGElement> {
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

export function LinearChartIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3 3v18h18M7 17v-6m5 6V6m5 11V9"/>
    </svg>
  );
}

export function LinearGuardIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M12 2 4 5v7q0 6 8 10 8-4 8-10V5Zm-4 10 3 3 5-6"/>
    </svg>
  );
}

export function LinearEditIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 16 16 4a2.8 2.8 0 0 1 4 4L8 20H4ZM14 6l4 4M14 20h7"/>
    </svg>
  );
}

export function LinearClockIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l4 2"/>
    </svg>
  );
}

export function LinearHistoryIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3 10a9 9 0 1 1 1.5 7M3 4v6h6M12 7v5l3 2"/>
    </svg>
  );
}

export function LinearInboxIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3 15V5h18v14H3Zm0-2h5l2 3h4l2-3h5"/>
    </svg>
  );
}

export function LinearBanIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9M6 6l12 12"/>
    </svg>
  );
}

export function LinearPinIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Zm-5 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0"/>
    </svg>
  );
}

export function LinearFilterIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3 6h18M6 12h12m-9 6h6"/>
    </svg>
  );
}

export function LinearInfoIcon({size = 15, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 11v5m0-9v.3"/>
    </svg>
  );
}

export function LinearCheckIcon({size = 14, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M5 12l5 5L20 6"/>
    </svg>
  );
}

export function LinearAlertIcon({size = 14, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M12 3 2 21h20ZM12 10v4m0 3v.3"/>
    </svg>
  );
}

export function LinearFlatIcon({size = 14, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 12h16"/>
    </svg>
  );
}

export function LinearBoxIcon({size = 24, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M3 14 7 4h10l4 10v6H3ZM3 14h6l1 2h4l1-2h6"/>
    </svg>
  );
}

export function LinearTrashIcon({size = 14, ...props}: IconProps) {
  return (
    <svg {...baseProps(size, props)}>
      <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>
    </svg>
  );
}

export function ProspectingViewIcon({view, size = 15}: {view: ProspectingViewId; size?: number}) {
  switch (view) {
    case 'home':
      return <LinearChartIcon size={size}/>;
    case 'jobs':
      return <LinearSearchIcon size={size}/>;
    case 'verify':
      return <LinearGuardIcon size={size}/>;
    case 'all':
      return <LinearBuildingIcon size={size}/>;
    case 'contacts':
      return <LinearUsersIcon size={size}/>;
    case 'draft':
      return <LinearEditIcon size={size}/>;
    case 'due':
      return <LinearClockIcon size={size}/>;
    case 'logs':
      return <LinearHistoryIcon size={size}/>;
    case 'feedback':
      return <LinearInboxIcon size={size}/>;
    case 'crm':
      return <LinearFolderIcon size={size}/>;
    case 'dnc':
      return <LinearBanIcon size={size}/>;
  }
}
