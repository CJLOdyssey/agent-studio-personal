import { useMemo, useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { LoadingScreen, useAuth } from '../auth_context'
import { setAccessToken } from '../auth_store'
import { authApi, type AuthLoginResponse } from '../api/endpoints'
import {
  AuthConsent,
  AuthFrame,
  AuthInput,
  AuthMessage,
  AuthView,
  PasswordInput,
} from '../components/auth_frame'
import {
  AUTH_LEGAL_VERSION,
  authPathWithNext,
  emailError,
  maskEmailForNotice,
  normalizeEmail,
  passwordError,
  postAuthDestination,
  safeNext,
} from '../lib/auth_config'
import { errorMessage } from '../lib/errors'
import { formatDateTime } from '../lib/format'

interface LoginLocationState {
  registeredEmail?: string
  resetPasswordEmail?: string
  deletionSubmittedDueAt?: string
}

export function LoginPage() {
  const { status, user, completeLogin } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const next = safeNext(new URLSearchParams(location.search).get('next'))
  const locationState = (location.state ?? null) as LoginLocationState | null

  const [email, setEmail] = useState(
    () => locationState?.registeredEmail ?? locationState?.resetPasswordEmail ?? '',
  )
  const [password, setPassword] = useState('')
  const [agreeTerms, setAgreeTerms] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string
    password?: string
    consent?: string
  }>({})
  const [formError, setFormError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(() =>
    locationState?.registeredEmail
      ? '注册成功，请输入密码登录'
      : locationState?.resetPasswordEmail
        ? '密码已重置，请使用新密码登录'
        : null,
  )
  const [submitting, setSubmitting] = useState(false)

  const deletionNotice = useMemo(() => {
    const dueAt = locationState?.deletionSubmittedDueAt
    if (!dueAt) return null
    const formatted = formatDateTime(dueAt)
    return `注销申请已提交，账号及数据将在 ${formatted} 后删除。冷静期内重新登录，可导出数据或撤销注销。`
  }, [locationState?.deletionSubmittedDueAt])

  if (status === 'loading') return <LoadingScreen />
  if (status === 'authenticated') {
    return <Navigate to={postAuthDestination(user, next)} replace />
  }

  const clearFieldError = (key: 'email' | 'password' | 'consent') => {
    setFieldErrors((current) => {
      if (!current[key]) return current
      const nextErrors = { ...current }
      delete nextErrors[key]
      return nextErrors
    })
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting) return
    setFormError(null)
    setNotice(null)
    const normalizedEmail = normalizeEmail(email)
    const errors: typeof fieldErrors = {}
    const emailProblem = emailError(email)
    if (emailProblem) errors.email = emailProblem
    const passwordProblem = passwordError(password)
    if (passwordProblem) errors.password = passwordProblem
    if (!agreeTerms) errors.consent = '请先阅读并同意相关协议'
    setFieldErrors(errors)
    const firstError = Object.keys(errors)[0]
    if (firstError) {
      document
        .getElementById(firstError === 'consent' ? 'login-consent' : `login-${firstError}`)
        ?.focus()
      return
    }

    setSubmitting(true)
    try {
      const result: AuthLoginResponse = await authApi.loginWithPassword({
        email: normalizedEmail,
        password,
        agree_terms: true,
        terms_version: AUTH_LEGAL_VERSION,
        privacy_version: AUTH_LEGAL_VERSION,
        ai_notice_version: AUTH_LEGAL_VERSION,
      })
      setAccessToken(result.access_token)
      completeLogin(result.user)
      navigate(postAuthDestination(result.user, next), { replace: true })
    } catch (err) {
      setFormError(errorMessage(err, '登录失败，请稍后重试'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthFrame>
      {deletionNotice && (
        <div className="auth-messages" style={{ marginTop: 0, marginBottom: 18 }}>
          <p className="auth-notice" role="status">
            {deletionNotice}
          </p>
        </div>
      )}
      <AuthView>
        <h1 className="auth-sr-only">登录 AgentStudio</h1>
        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <AuthInput
            id="login-email"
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

          <PasswordInput
            id="login-password"
            value={password}
            onChange={(value) => {
              setPassword(value)
              clearFieldError('password')
            }}
            placeholder="请输入密码"
            ariaLabel="密码"
            autoComplete="current-password"
            error={fieldErrors.password}
            disabled={submitting}
          />

          <AuthConsent
            id="login-consent"
            checked={agreeTerms}
            disabled={submitting}
            error={fieldErrors.consent}
            onChange={(checked) => {
              setAgreeTerms(checked)
              clearFieldError('consent')
            }}
          />

          <AuthMessage
            error={formError}
            notice={
              notice
                ? `${notice}${email ? `（${maskEmailForNotice(normalizeEmail(email))}）` : ''}`
                : null
            }
          />

          <div className="auth-links-row">
            <Link to="/reset-password">忘记密码</Link>
            <Link to={authPathWithNext('/register', next)}>立即注册</Link>
          </div>

          <button type="submit" className="auth-primary" disabled={submitting}>
            {submitting ? '登录中…' : '登录'}
          </button>

          <div className="auth-alt-links">
            <Link to={authPathWithNext('/login/code', next)}>验证码登录</Link>
            <span className="auth-alt-links-divider" aria-hidden="true" />
            <Link to={authPathWithNext('/register', next)}>注册账号</Link>
          </div>
        </form>
      </AuthView>
    </AuthFrame>
  )
}
