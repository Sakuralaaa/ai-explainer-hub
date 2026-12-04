export function BrandMark({ size = 32 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="shrink-0"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="brand-grad" x1="6" y1="6" x2="58" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FF6B35" />
          <stop offset="52%" stopColor="#F24C67" />
          <stop offset="100%" stopColor="#5B5CE6" />
        </linearGradient>
        <linearGradient id="brand-play" x1="20" y1="18" x2="48" y2="46" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#F1F5FF" stopOpacity="0.9" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="16" fill="url(#brand-grad)" />
      <rect
        x="4.75"
        y="4.75"
        width="54.5"
        height="54.5"
        rx="15.25"
        stroke="white"
        strokeOpacity="0.22"
        strokeWidth="1.5"
      />
      <path
        d="M24.5 19.5C24.5 18.12 26.02 17.28 27.19 18.01L46.15 29.91C47.25 30.6 47.25 32.2 46.15 32.89L27.19 44.79C26.02 45.52 24.5 44.68 24.5 43.3V19.5Z"
        fill="url(#brand-play)"
      />
      <circle cx="17.5" cy="22" r="2.5" fill="white" fillOpacity="0.85" />
      <circle cx="17.5" cy="31.5" r="2.5" fill="white" fillOpacity="0.55" />
      <circle cx="17.5" cy="41" r="2.5" fill="white" fillOpacity="0.3" />
    </svg>
  );
}
