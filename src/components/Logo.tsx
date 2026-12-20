export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 44 44" role="img" aria-label="图说">
      <rect width="44" height="44" rx="11" fill="#B64B2F" />
      <path d="M11.5 13.5h21v19h-21z" fill="none" stroke="#FFF6EA" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M11.5 19.5h21M18 19.5v13M18 25.5h9" fill="none" stroke="#FFF6EA" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="32.5" cy="13" r="5" fill="#F2CF8B" />
      <path d="M30.4 13.4c1.4-2.2 2.9-2.2 4.2 0-1.3 2-2.8 2-4.2 0Z" fill="#7B3A26" />
    </svg>
  )
}

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`wordmark${compact ? ' compact' : ''}`}>
      <BrandMark size={compact ? 32 : 38} />
      <span className="wordmark-copy">
        <span className="wordmark-name">图说</span>
        {compact ? null : <span className="wordmark-sub">TUSHUO · 设计沟通白板</span>}
      </span>
    </span>
  )
}
