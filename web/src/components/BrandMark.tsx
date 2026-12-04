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
      <rect x="4" y="4" width="56" height="56" rx="14" fill="#F4F1EA" stroke="#1F1F22" strokeOpacity="0.12" strokeWidth="1.5" />
      <g stroke="#1F1F22" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 22V16h6" />
        <path d="M44 16h6v6" />
        <path d="M50 42v6h-6" />
        <path d="M20 48h-6v-6" />
      </g>
      <path d="M27 24.5v15l12-7.5z" fill="#1F1F22" stroke="#1F1F22" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}
