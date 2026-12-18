export function BrandMark({
  size = 24,
  className = '',
  title,
}: {
  size?: number;
  className?: string;
  title?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      className={className ? `brand-vela-mark ${className}` : 'brand-vela-mark'}
      aria-hidden={title ? undefined : true}
      role={title ? 'img' : undefined}
      aria-label={title}
    >
      <path
        d="M17.2 4C23.1 8.9 26.2 15.8 25.1 23.2C20.9 21.8 17.3 21.8 14.1 23.2C16.5 17.9 17.4 11.6 17.2 4Z"
        fill="currentColor"
      />
      <path
        d="M13.3 9.8C12.9 15 11.5 19.6 9.1 23.1C7.7 23.1 6.7 22.7 5.8 22.1C7.4 17.1 9.9 12.9 13.3 9.8Z"
        fill="currentColor"
        fillOpacity="0.78"
      />
      <path
        d="M6.6 25.7C12.3 24.1 19.4 24.1 25.4 25.7C23.7 27.4 20 28.1 16 28.1C12 28.1 8.3 27.4 6.6 25.7Z"
        fill="currentColor"
      />
    </svg>
  );
}
