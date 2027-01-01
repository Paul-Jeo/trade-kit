import type {SVGProps} from 'react';

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'width' | 'height'> {
  size?: number;
}

function propsFor(size: number, props: IconProps): SVGProps<SVGSVGElement> {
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

export function OverviewInfoIcon({size = 16, ...props}: IconProps) {
  return (
    <svg {...propsFor(size, props)}>
      <circle cx="12" cy="12" r="9"/>
      <path d="M12 11v5m0-9v.3"/>
    </svg>
  );
}

export function OverviewWarnIcon({size = 16, ...props}: IconProps) {
  return (
    <svg {...propsFor(size, props)}>
      <circle cx="12" cy="12" r="9"/>
      <path d="M12 7v6m0 3v.5"/>
    </svg>
  );
}

export function OverviewArrowUpRightIcon({size = 16, ...props}: IconProps) {
  return (
    <svg {...propsFor(size, props)}>
      <path d="M5 18 18 5M6 5h12v12"/>
    </svg>
  );
}

export function OverviewArrowDownRightIcon({size = 16, ...props}: IconProps) {
  return (
    <svg {...propsFor(size, props)}>
      <path d="m5 6 13 13M6 19h12V7"/>
    </svg>
  );
}
