export function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" role="img" aria-label="图说">
      <rect x="1.5" y="1.5" width="25" height="25" rx="6" fill="var(--g-surface-3, #111A24)" stroke="var(--g-line-2, #2B3949)" />
      <path d="M7.5 10h9M7.5 14.5h5.5" stroke="var(--g-text, #DCE5EF)" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="18.4" cy="18.6" r="3" fill="var(--g-accent, #3D7DFF)" />
    </svg>
  )
}

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`wordmark${compact ? ' compact' : ''}`}>
      <BrandMark size={compact ? 26 : 30} />
      <span className="wordmark-copy">
        <span className="wordmark-name">图说</span>
        {compact ? null : <span className="wordmark-sub">TUSHUO · 设计沟通白板</span>}
      </span>
    </span>
  )
}
