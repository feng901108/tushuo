import { Moon, Sun } from 'lucide-react'
import { toggleTheme, useTheme } from '../theme'

/**
 * Manual dark / light switch. Present on the login screens, the project index,
 * the workspace, the admin console and public share gates. 44px touch target.
 */
export default function ThemeToggle({ className = '' }: { className?: string }) {
  const theme = useTheme()
  const nextLabel = theme === 'dark' ? '浅色' : '深色'
  return (
    <button
      type="button"
      className={`icon-btn theme-toggle${className ? ` ${className}` : ''}`}
      data-testid="theme-toggle"
      data-theme-state={theme}
      aria-label={`切换到${nextLabel}主题`}
      title={`切换到${nextLabel}主题`}
      onClick={() => toggleTheme()}
    >
      {theme === 'dark' ? <Sun size={18} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
      <span className="theme-toggle-text" aria-hidden="true">{nextLabel}</span>
    </button>
  )
}
