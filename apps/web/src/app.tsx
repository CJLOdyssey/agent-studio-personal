import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router'
import { apiRequest, restoreSession, setAccessToken, type AuthUser } from './auth_store'
import { LoginPage } from './pages/login_page'
import { ChatPage } from './pages/chat_page'

interface AuthContextValue {
  status: 'loading' | 'authenticated' | 'anonymous'
  user: AuthUser | null
  completeLogin: (user: AuthUser) => void
  logout: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}

function AuthProvider({ children }: { children: ReactNode }) {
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

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      completeLogin: (nextUser) => {
        setUser(nextUser)
        setStatus('authenticated')
      },
      logout: async () => {
        try {
          await apiRequest('/v1/auth/logout', { method: 'POST' })
        } catch {
          // Local state must still be cleared when the server session has already expired.
        }
        setAccessToken(null)
        setUser(null)
        setStatus('anonymous')
      },
    }),
    [status, user],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

function LoadingScreen() {
  return (
    <div className="auth-page">
      <p className="auth-muted" role="status">
        正在恢复登录状态…
      </p>
    </div>
  )
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  const location = useLocation()
  if (status === 'loading') return <LoadingScreen />
  if (status === 'anonymous') {
    const next = `${location.pathname}${location.search}`
    return <Navigate to={`/login?next=${encodeURIComponent(next)}`} replace />
  }
  return <>{children}</>
}

export function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            path="/chat"
            element={
              <RequireAuth>
                <ChatPage />
              </RequireAuth>
            }
          />
          <Route path="*" element={<Navigate to="/chat" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  )
}
