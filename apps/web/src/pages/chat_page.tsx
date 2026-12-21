import { useState } from 'react'
import { useNavigate } from 'react-router'
import { useAuth } from '../app'

export function ChatPage() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)

  const handleLogout = async () => {
    setBusy(true)
    await logout()
    navigate('/login', { replace: true })
  }

  return (
    <div className="chat-shell">
      <header className="chat-topbar">
        <span className="auth-brand">
          <span className="auth-mark" aria-hidden="true">
            A
          </span>
          <span>AgentStudio</span>
        </span>
        <div className="chat-account">
          <span className="chat-email" title="当前登录账号">
            {user?.email_masked}
          </span>
          <button
            type="button"
            className="auth-secondary"
            onClick={() => void handleLogout()}
            disabled={busy}
          >
            {busy ? '退出中…' : '退出登录'}
          </button>
        </div>
      </header>
      <main className="chat-main">
        <section className="chat-empty">
          <h1>已登录，欢迎回来</h1>
          <p className="auth-muted">当前账号：{user?.email_masked}</p>
          <p className="auth-muted">
            对话与工作台功能将在后续里程碑接入，这里先展示登录后的工作区入口。
          </p>
        </section>
      </main>
    </div>
  )
}
