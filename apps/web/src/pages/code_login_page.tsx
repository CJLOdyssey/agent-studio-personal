import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { LoadingScreen, useAuth } from '../auth_context'
import { ApiError, setAccessToken } from '../auth_store'
import { authApi } from '../api/endpoints'
import {
  AuthCodeButton,
  AuthConsent,
  AuthFrame,
  AuthInput,
  AuthMessage,
  AuthView,
  useCodeCooldown,
} from '../components/auth_frame'
import {
  AUTH_LEGAL_VERSION,
  authPathWithNext,
  emailError,
  maskEmailForNotice,
  normalizeEmail,
  postAuthDestination,
  safeNext,
  verificationCodeError,
} from '../lib/auth_config'
import { errorMessage } from '../lib/errors'

export function CodeLoginPage() {
  const { status, user, completeLogin } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const next = safeNext(new URLSearchParams(location.search).get('next'))
  const { cooldown, startCooldown } = useCodeCooldown()

  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [agreeTerms, setAgreeTerms] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string
    code?: string
    consent?: string
  }>({})
  const [sending, setSending] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  if (status === 'loading') return <LoadingScreen />
  if (status === 'authenticated') {
    return <Navigate to={postAuthDestination(user, next)} replace />
  }

  const clearFieldError = (key: 'email' | 'code' | 'consent') => {
    setFieldErrors((current) => {
      if (!current[key]) return current
      const nextErrors = { ...current }
      delete nextErrors[key]
      return nextErrors
    })
  }

  const handleSend = async () => {
    if (sending || cooldown > 0) return
    setError(null)
    setNotice(null)
    const problem = emailError(email)
    if (problem) {
      setFieldErrors((current) => ({ ...current, email: problem }))
      document.getElementById('code-login-email')?.focus()
      return
    }
    clearFieldError('email')
    setSending(true)
    try {
      const normalizedEmail = normalizeEmail(email)
      const result = await authApi.sendCode({ email: normalizedEmail, purpose: 'login' })
      startCooldown(result.retry_after ?? 60)
      setNotice(`验证码已发送至 ${maskEmailForNotice(normalizedEmail)}，5 分钟内有效`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 429 && err.retryAfterSeconds) {
        startCooldown(err.retryAfterSeconds)
      }
      setError(errorMessage(err, '验证码发送失败，请稍后重试'))
    } finally {
      setSending(false)
    }
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting) return
    setError(null)
    setNotice(null)
    const normalizedEmail = normalizeEmail(email)
    const errors: typeof fieldErrors = {}
    const emailProblem = emailError(email)
    if (emailProblem) errors.email = emailProblem
    const codeProblem = verificationCodeError(code)
    if (codeProblem) errors.code = codeProblem
    if (!agreeTerms) errors.consent = '请先阅读并同意相关协议'
    setFieldErrors(errors)
    const firstError = Object.keys(errors)[0]
    if (firstError) {
      const id = firstError === 'consent' ? 'code-login-consent' : `code-login-${firstError}`
      document.getElementById(id)?.focus()
      return
    }

    setSubmitting(true)
    try {
      const result = await authApi.codeLogin({
        email: normalizedEmail,
        code: code.trim(),
        agree_terms: true,
        terms_version: AUTH_LEGAL_VERSION,
        privacy_version: AUTH_LEGAL_VERSION,
        ai_notice_version: AUTH_LEGAL_VERSION,
      })
      setAccessToken(result.access_token)
      completeLogin(result.user)
      navigate(postAuthDestination(result.user, next), { replace: true })
    } catch (err) {
      setError(errorMessage(err, '登录失败，请稍后重试'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthFrame>
      <AuthView>
        <h1 className="auth-sr-only">邮箱验证码登录</h1>
        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <AuthInput
            id="code-login-email"
            value={email}
            type="email"
            inputMode="email"
            autoComplete="email"
            maxLength={254}
            placeholder="请输入邮箱地址"
            ariaLabel="邮箱地址"
            error={fieldErrors.email}
            disabled={submitting}
            onChange={(value) => {
              setEmail(value)
              clearFieldError('email')
            }}
          />

          <AuthInput
            id="code-login-code"
            value={code}
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="请输入验证码"
            ariaLabel="验证码"
            variant="action"
            error={fieldErrors.code}
            disabled={submitting}
            onChange={(value) => {
              setCode(value.replace(/\D/g, '').slice(0, 6))
              clearFieldError('code')
            }}
            rightSlot={
              <AuthCodeButton
                onClick={() => void handleSend()}
                sending={sending}
                cooldown={cooldown}
                disabled={submitting}
              />
            }
          />

          <AuthConsent
            id="code-login-consent"
            checked={agreeTerms}
            disabled={submitting}
            error={fieldErrors.consent}
            onChange={(checked) => {
              setAgreeTerms(checked)
              clearFieldError('consent')
            }}
          />
          <p className="auth-consent-note">未注册的邮箱验证后将自动创建账号</p>

          <AuthMessage error={error} notice={notice} />

          <button type="submit" className="auth-primary" disabled={submitting}>
            {submitting ? '登录中…' : '登录'}
          </button>

          <div className="auth-alt-links">
            <Link to={authPathWithNext('/login', next)}>密码登录</Link>
            <span className="auth-alt-links-divider" aria-hidden="true" />
            <Link to={authPathWithNext('/register', next)}>注册账号</Link>
          </div>
        </form>
      </AuthView>
    </AuthFrame>
  )
}
