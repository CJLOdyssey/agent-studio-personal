export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

const THEME_STORAGE_KEY = 'agentstudio.theme'

export function normalizeThemePreference(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system'
}

export function getStoredThemePreference(): ThemePreference {
  try {
    return normalizeThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY))
  } catch {
    return 'system'
  }
}

export function resolveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean | undefined = typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)').matches
    : false,
): ResolvedTheme {
  if (preference === 'dark') return 'dark'
  if (preference === 'light') return 'light'
  return systemPrefersDark ? 'dark' : 'light'
}

export function applyTheme(
  preference: unknown,
  options: { persist?: boolean } = {},
): ResolvedTheme {
  const normalized = normalizeThemePreference(preference)
  const resolved = resolveTheme(normalized)
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = resolved
    document.documentElement.dataset.themePreference = normalized
  }
  if (options.persist !== false) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, normalized)
    } catch {
      // storage may be unavailable in hardened browsers
    }
  }
  return resolved
}

export function initTheme(): () => void {
  const stored = getStoredThemePreference()
  applyTheme(stored, { persist: false })
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return () => undefined
  const query = window.matchMedia('(prefers-color-scheme: dark)')
  const onChange = () => {
    const current = getStoredThemePreference()
    if (current === 'system') applyTheme('system', { persist: false })
  }
  query.addEventListener?.('change', onChange)
  return () => query.removeEventListener?.('change', onChange)
}
