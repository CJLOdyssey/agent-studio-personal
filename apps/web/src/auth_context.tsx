import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router'
import { ApiError, apiRequest, restoreSession, setAccessToken, type AuthUser } from './auth_store'

interface AuthContextValue {
  status: 'loading' | 'authenticated' | 'anonymous'
  user: AuthUser | null
  completeLogin: (user: AuthUser) => void
  clearSession: () => void
  logout: () => Promise<void>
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
    const clearSession = () => {
      setAccessToken(null)
      setUser(null)
      setStatus('anonymous')
    }
    return {
      status,
      user,
      completeLogin: (nextUser) => {
        setUser(nextUser)
        setStatus('authenticated')
      },
      clearSession,
      logout: async () => {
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
        clearSession()
      },
    }
  }, [status, user])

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
  const { status, user } = useAuth()
  const location = useLocation()
  if (status === 'loading') return <LoadingScreen />
  if (status === 'anonymous') {
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  if (user?.status === 'pending_deletion') {
    return <Navigate to="/account/pending-deletion" replace />
  }
  return <>{children}</>
}

export function RequirePendingDeletion({ children }: { children: ReactNode }) {
  const { status, user } = useAuth()
  const location = useLocation()
  if (status === 'loading') return <LoadingScreen />
  if (status === 'anonymous') {
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  if (user?.status !== 'pending_deletion') return <Navigate to="/chat" replace />
  return <>{children}</>
}
