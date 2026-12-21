import { useSyncExternalStore } from 'react'

export type Theme = 'dark' | 'light'

/** localStorage key for the manual theme choice. Never throws on storage failure. */
export const THEME_STORAGE_KEY = 'tushuo.theme'
const THEME_EVENT = 'tushuo:theme-change'

function isTheme(value: unknown): value is Theme {
  return value === 'dark' || value === 'light'
}

function storedTheme(): Theme {
  try {
    const value = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isTheme(value) ? value : 'dark'
  } catch {
    return 'dark'
  }
}

function themeFromDom(): Theme {
  if (typeof document !== 'undefined') {
    const value = document.documentElement.getAttribute('data-theme')
    if (isTheme(value)) return value
  }
  return 'dark'
}

function currentTheme(): Theme {
  return themeFromDom()
}

function syncMeta(theme: Theme): void {
  try {
    document.documentElement.style.colorScheme = theme
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0a0e13' : '#f2f4f7')
  } catch {
    /* DOM is always present in the browser; this is just belt and braces. */
  }
}

/**
 * Apply a theme to <html>. `persist` is true for manual switches only; the
 * first visit is not written to storage so the dark default still applies
 * when the user has never chosen a theme.
 */
export function applyTheme(theme: Theme, persist = true): void {
  if (typeof document === 'undefined') return
  document.documentElement.setAttribute('data-theme', theme)
  syncMeta(theme)
  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme)
    } catch {
      /* private mode / blocked storage: theme still switches for this page. */
    }
  }
  try {
    window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: theme }))
  } catch {
    /* CustomEvent unavailable in very old browsers; state still lives in the DOM. */
  }
}

/** Called once before React mounts. The inline script in index.html already did
 * this before first paint; this keeps the DOM in sync with stored state. */
export function initTheme(): Theme {
  const theme = typeof document === 'undefined'
    ? 'dark'
    : (() => {
        const attr = document.documentElement.getAttribute('data-theme')
        return isTheme(attr) ? attr : storedTheme()
      })()
  applyTheme(theme, false)
  return theme
}

export function toggleTheme(): Theme {
  const next: Theme = currentTheme() === 'dark' ? 'light' : 'dark'
  applyTheme(next, true)
  return next
}

function subscribe(onChange: () => void): () => void {
  const onTheme = () => onChange()
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY) return
    // Keep multiple tabs coherent when the theme is switched elsewhere.
    applyTheme(isTheme(event.newValue) ? event.newValue : 'dark', false)
    onChange()
  }
  window.addEventListener(THEME_EVENT, onTheme)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(THEME_EVENT, onTheme)
    window.removeEventListener('storage', onStorage)
  }
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, currentTheme, () => 'dark')
}
