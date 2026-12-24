import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { ApiError, apiRequest, restoreSession, setAccessToken, type AuthUser } from './auth_store'

interface LogoutOptions {
  beforeClear?: () => void
}

interface SessionClearOptions {
  beforeClear?: () => void
}

interface AuthContextValue {
  status: 'loading' | 'authenticated' | 'anonymous'
  user: AuthUser | null
  suppressAuthRedirect: boolean
  completeLogin: (user: AuthUser) => void
  clearSession: (options?: SessionClearOptions) => void
  logout: (options?: LogoutOptions) => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<'loading' | 'authenticated' | 'anonymous'>('loading')
  const [user, setUser] = useState<AuthUser | null>(null)
  const [suppressAuthRedirect, setSuppressAuthRedirect] = useState(false)
  const location = useLocation()

  useEffect(() => {
    if (
      suppressAuthRedirect &&
      (location.pathname === '/login' || location.pathname === '/login/code')
    ) {
      setSuppressAuthRedirect(false)
    }
  }, [suppressAuthRedirect, location.pathname])

  useEffect(() => {
    let active = true
    void restoreSession().then((restored) => {
      if (!active) return
      if (restored) {
        setUser(restored)
        setStatus('authenticated')
      } else {
        setStatus('anonymous')
      }
    })
    return () => {
      active = false
    }
  }, [])

  const value = useMemo<AuthContextValue>(() => {
    const clearSession = (options?: SessionClearOptions) => {
      if (options?.beforeClear) {
        setSuppressAuthRedirect(true)
        options.beforeClear()
      }
      setAccessToken(null)
      setUser(null)
      setStatus('anonymous')
    }
    return {
      status,
      user,
      suppressAuthRedirect,
      completeLogin: (nextUser) => {
        setSuppressAuthRedirect(false)
        setUser(nextUser)
        setStatus('authenticated')
      },
      clearSession,
      logout: async (options) => {
        try {
          // Do not rotate the refresh cookie on logout: the backend also accepts a valid
          // refresh cookie when the access token has already expired. A 401 from logout
          // therefore means no active server session matched the access/refresh credentials.
          await apiRequest<void>(
            '/v1/auth/logout',
            { method: 'POST' },
            { retryOnUnauthorized: false },
          )
        } catch (err) {
          // 401 means the server session is already gone, so local state may be cleared.
          // Network errors, CSRF failures and 5xx must keep the local session intact so the
          // user can retry instead of believing they signed out on a shared device.
          if (!(err instanceof ApiError) || err.status !== 401) throw err
        }
        // Leave protected routes before becoming anonymous so RequireAuth does not race
        // a /login?next=<current> redirect against the intentional logout destination.
        clearSession(options)
      },
    }
  }, [status, user, suppressAuthRedirect])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function LoadingScreen() {
  return (
    <div className="auth-page auth-page-center">
      <p className="auth-muted" role="status">
        正在恢复登录状态…
      </p>
    </div>
  )
}

export function RequireAuth({ children }: { children: ReactNode }) {
  const { status, user, suppressAuthRedirect } = useAuth()
  const location = useLocation()
  if (status === 'loading') return <LoadingScreen />
  if (status === 'anonymous') {
    if (suppressAuthRedirect) return <LoadingScreen />
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  if (user?.status === 'pending_deletion') {
    return <Navigate to="/account/pending-deletion" replace />
  }
  return <>{children}</>
}

export function RequirePendingDeletion({ children }: { children: ReactNode }) {
  const { status, user, suppressAuthRedirect } = useAuth()
  const location = useLocation()
  if (status === 'loading') return <LoadingScreen />
  if (status === 'anonymous') {
    if (suppressAuthRedirect) return <LoadingScreen />
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  if (user?.status !== 'pending_deletion') return <Navigate to="/chat" replace />
  return <>{children}</>
}
