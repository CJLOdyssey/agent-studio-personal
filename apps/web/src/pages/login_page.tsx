import { useEffect, useState, type FormEvent } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router'
import { ApiError, apiRequest, setAccessToken, type AuthUser } from '../auth_store'
import { useAuth } from '../auth_context'

const TERMS_VERSION = '2026-12-01'
const PRIVACY_VERSION = '2026-12-01'
const AI_NOTICE_VERSION = '2026-12-01'
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

interface SendResponse {
  expires_in: number
  retry_after: number
}

interface VerifyResponse {
  access_token: string
  token_type: 'bearer'
  expires_in: number
  user: AuthUser
}

function safeNext(raw: string | null): string {
  if (raw && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/login')) return raw
  return '/chat'
}

function formatRateLimit(err: ApiError): string {
  const wait = err.retryAfterSeconds
  if (err.status === 429) {
    return wait ? `${err.message}（${wait} 秒后可重试）` : err.message
  }
  return err.message
}

export function LoginPage() {
  const { status, completeLogin } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const next = safeNext(new URLSearchParams(location.search).get('next'))

  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [agreeTerms, setAgreeTerms] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const [lockRemaining, setLockRemaining] = useState(0)
  const [sending, setSending] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    if (cooldown <= 0 && lockRemaining <= 0) return
    const timer = window.setInterval(() => {
      setCooldown((s) => (s > 0 ? s - 1 : 0))
      setLockRemaining((s) => (s > 0 ? s - 1 : 0))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldown > 0, lockRemaining > 0])

  if (status === 'authenticated') return <Navigate to={next} replace />

  const normalizedEmail = email.trim().toLowerCase()
  const emailValid = EMAIL_PATTERN.test(normalizedEmail) && normalizedEmail.length <= 254
  const codeValid = /^\d{6}$/.test(code)

  const handleSend = async () => {
    setError(null)
    setNotice(null)
    if (!emailValid) {
      setError('请输入正确的邮箱地址')
      return
    }
    setSending(true)
    try {
      const result = await apiRequest<SendResponse>(
        '/v1/auth/email/send',
        { method: 'POST', body: JSON.stringify({ email: normalizedEmail }) },
        { auth: false },
      )
      setCooldown(result.retry_after)
      setNotice(
        `验证码已发送至 ${normalizedEmail.replace(/^([^@])[^@]*(@.*)$/, '$1***$2')}，5 分钟内有效`,
      )
    } catch (err) {
      if (err instanceof ApiError) {
        setError(formatRateLimit(err))
        if (err.status === 429 && err.retryAfterSeconds && err.retryAfterSeconds <= 60) {
          setCooldown(err.retryAfterSeconds)
        }
      } else {
        setError('网络异常，请稍后重试')
      }
    } finally {
      setSending(false)
    }
  }

  const handleVerify = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setNotice(null)
    if (!emailValid) {
      setError('请输入正确的邮箱地址')
      return
    }
    if (!codeValid) {
      setError('请输入 6 位数字验证码')
      return
    }
    if (!agreeTerms) {
      setError('请先阅读并同意《用户协议》《隐私政策》与《AI 生成内容说明》')
      return
    }
    if (lockRemaining > 0) {
      setError(`尝试次数过多，请 ${lockRemaining} 秒后再试`)
      return
    }
    setVerifying(true)
    try {
      const result = await apiRequest<VerifyResponse>(
        '/v1/auth/email/verify',
        {
          method: 'POST',
          body: JSON.stringify({
            email: normalizedEmail,
            code,
            agree_terms: true,
            terms_version: TERMS_VERSION,
            privacy_version: PRIVACY_VERSION,
            ai_notice_version: AI_NOTICE_VERSION,
          }),
        },
        { auth: false },
      )
      setAccessToken(result.access_token)
      completeLogin(result.user)
      navigate(next, { replace: true })
    } catch (err) {
      if (err instanceof ApiError) {
        setError(formatRateLimit(err))
        if (err.status === 429 && err.retryAfterSeconds) setLockRemaining(err.retryAfterSeconds)
      } else {
        setError('网络异常，请稍后重试')
      }
    } finally {
      setVerifying(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="login-title">
        <div className="auth-brand">
          <span className="auth-mark" aria-hidden="true">
            A
          </span>
          <span>AgentStudio</span>
        </div>
        <h1 id="login-title">登录你的工作台</h1>
        <p className="auth-muted">使用邮箱验证码登录；首次登录需同意相关协议。</p>

        <form className="auth-form" onSubmit={handleVerify} noValidate>
          <label htmlFor="email">邮箱</label>
          <input
            id="email"
            name="email"
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            placeholder="name@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />

          <label htmlFor="code">验证码</label>
          <div className="auth-code-row">
            <input
              id="code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="6 位数字"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              required
            />
            <button
              type="button"
              className="auth-secondary"
              onClick={() => void handleSend()}
              disabled={sending || cooldown > 0 || !emailValid}
            >
              {cooldown > 0 ? `${cooldown}s 后重发` : sending ? '发送中…' : '获取验证码'}
            </button>
          </div>

          <label className="auth-check">
            <input
              type="checkbox"
              checked={agreeTerms}
              onChange={(e) => setAgreeTerms(e.target.checked)}
            />
            <span>我已阅读并同意《用户协议》《隐私政策》与《AI 生成内容说明》</span>
          </label>

          {notice && (
            <p className="auth-notice" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}

          <button type="submit" className="auth-primary" disabled={verifying || lockRemaining > 0}>
            {verifying ? '登录中…' : lockRemaining > 0 ? `${lockRemaining}s 后重试` : '登录'}
          </button>
        </form>
      </section>
    </main>
  )
}
