export function LogoMark({ size = 34 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 48 48"
      role="img"
      aria-label="PlayMyDeck"
      className="logo-mark"
    >
      <defs>
        <linearGradient id="pmd-mark" x1="4" y1="2" x2="44" y2="46" gradientUnits="userSpaceOnUse">
          <stop stopColor="#7ed0ff" />
          <stop offset="0.55" stopColor="#1a9fff" />
          <stop offset="1" stopColor="#0b5d9e" />
        </linearGradient>
      </defs>
      <rect x="3.2" y="3.2" width="41.6" height="41.6" rx="12" fill="url(#pmd-mark)" opacity="0.16" />
      <rect x="3.2" y="3.2" width="41.6" height="41.6" rx="12" stroke="url(#pmd-mark)" strokeWidth="1.6" fill="none" />
      <path
        d="M15.5 13.5h17a7 7 0 0 1 7 7v2.2a3.6 3.6 0 0 1-6.5 2.1l-1.6-2.2H16.6l-1.6 2.2a3.6 3.6 0 0 1-6.5-2.1v-2.2a7 7 0 0 1 7-7Z"
        fill="url(#pmd-mark)"
      />
      <circle cx="13.4" cy="18.6" r="1.5" fill="#06121f" />
      <circle cx="34.6" cy="18.6" r="1.5" fill="#06121f" />
      <path d="M20.4 22.2v8.9a1.5 1.5 0 0 0 2.3 1.3l7.2-4.5a1.5 1.5 0 0 0 0-2.6l-7.2-4.4a1.5 1.5 0 0 0-2.3 1.3Z" fill="#e9f6ff" />
      <rect x="17.5" y="34.4" width="13" height="2.4" rx="1.2" fill="url(#pmd-mark)" opacity="0.9" />
    </svg>
  );
}

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <span className="logo">
      <LogoMark />
      {!compact && (
        <span className="logo-text">
          Play<span className="logo-text-accent">My</span>Deck
        </span>
      )}
    </span>
  );
}
