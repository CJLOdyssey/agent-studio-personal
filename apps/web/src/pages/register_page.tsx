import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { LoadingScreen, useAuth } from '../auth_context'
import { ApiError } from '../auth_store'
import { authApi } from '../api/endpoints'
import {
  AuthCodeButton,
  AuthConsent,
  AuthFrame,
  AuthInput,
  AuthMessage,
  AuthView,
  PasswordInput,
  useCodeCooldown,
} from '../components/auth_frame'
import {
  AUTH_LEGAL_VERSION,
  authPathWithNext,
  confirmPasswordError,
  emailError,
  maskEmailForNotice,
  normalizeEmail,
  passwordError,
  postAuthDestination,
  safeNext,
  verificationCodeError,
} from '../lib/auth_config'
import { errorMessage } from '../lib/errors'

export function RegisterPage() {
  const { status, user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const next = safeNext(new URLSearchParams(location.search).get('next'))
  const { cooldown, startCooldown } = useCodeCooldown()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [code, setCode] = useState('')
  const [agreeTerms, setAgreeTerms] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string
    password?: string
    confirmPassword?: string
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

  const clearFieldError = (key: keyof typeof fieldErrors) => {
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
      document.getElementById('register-email')?.focus()
      return
    }
    clearFieldError('email')
    setSending(true)
    try {
      const normalizedEmail = normalizeEmail(email)
      const result = await authApi.sendCode({ email: normalizedEmail, purpose: 'register' })
      startCooldown(result.retry_after ?? 60)
      setNotice(`注册验证码已发送至 ${maskEmailForNotice(normalizedEmail)}，5 分钟内有效`)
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
    const passwordProblem = passwordError(password)
    if (passwordProblem) errors.password = passwordProblem
    const confirmProblem = confirmPasswordError(confirmPassword, password)
    if (confirmProblem) errors.confirmPassword = confirmProblem
    const codeProblem = verificationCodeError(code)
    if (codeProblem) errors.code = codeProblem
    if (!agreeTerms) errors.consent = '请先阅读并同意相关协议'
    setFieldErrors(errors)
    const firstError = Object.keys(errors)[0]
    if (firstError) {
      const id =
        firstError === 'consent'
          ? 'register-consent'
          : firstError === 'confirmPassword'
            ? 'register-confirm'
            : `register-${firstError}`
      document.getElementById(id)?.focus()
      return
    }

    setSubmitting(true)
    try {
      await authApi.register({
        email: normalizedEmail,
        password,
        code: code.trim(),
        agree_terms: true,
        terms_version: AUTH_LEGAL_VERSION,
        privacy_version: AUTH_LEGAL_VERSION,
        ai_notice_version: AUTH_LEGAL_VERSION,
      })
      navigate(authPathWithNext('/login', next), {
        replace: true,
        state: { registeredEmail: normalizedEmail },
      })
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_ALREADY_REGISTERED') {
        setFieldErrors((current) => ({ ...current, email: err.message }))
        document.getElementById('register-email')?.focus()
      } else if (err instanceof ApiError && err.code === 'VALIDATION_ERROR') {
        const fields = Array.isArray(err.details)
          ? err.details
              .map((item) =>
                typeof item === 'object' && item !== null && 'field' in item
                  ? (item as { field?: unknown }).field
                  : null,
              )
              .filter((field): field is string => typeof field === 'string')
          : []
        if (fields.includes('password')) {
          setFieldErrors((current) => ({ ...current, password: err.message }))
          document.getElementById('register-password')?.focus()
        } else if (fields.includes('code')) {
          setFieldErrors((current) => ({ ...current, code: err.message }))
          document.getElementById('register-code')?.focus()
        } else {
          setError(errorMessage(err, '注册失败，请稍后重试'))
        }
      } else {
        setError(errorMessage(err, '注册失败，请稍后重试'))
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthFrame>
      <AuthView>
        <h1 className="auth-sr-only">注册 AgentStudio</h1>
        <p className="auth-lead">
          使用邮箱注册，只需一个 AgentStudio 账号，即可访问 AgentStudio 的所有服务。
        </p>
        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <AuthInput
            id="register-email"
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
            id="register-password"
            value={password}
            onChange={(value) => {
              setPassword(value)
              clearFieldError('password')
            }}
            placeholder="请输入密码（8–50 位）"
            ariaLabel="密码"
            autoComplete="new-password"
            error={fieldErrors.password}
            disabled={submitting}
          />

          <PasswordInput
            id="register-confirm"
            value={confirmPassword}
            onChange={(value) => {
              setConfirmPassword(value)
              clearFieldError('confirmPassword')
            }}
            placeholder="请再次输入密码"
            ariaLabel="确认密码"
            autoComplete="new-password"
            error={fieldErrors.confirmPassword}
            disabled={submitting}
          />

          <AuthInput
            id="register-code"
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
            id="register-consent"
            checked={agreeTerms}
            disabled={submitting}
            error={fieldErrors.consent}
            onChange={(checked) => {
              setAgreeTerms(checked)
              clearFieldError('consent')
            }}
          />

          <AuthMessage error={error} notice={notice} />

          <button type="submit" className="auth-primary" disabled={submitting}>
            {submitting ? '注册中…' : '注册'}
          </button>
          <Link className="auth-back-link" to={authPathWithNext('/login', next)}>
            返回登录
          </Link>
        </form>
      </AuthView>
    </AuthFrame>
  )
}
