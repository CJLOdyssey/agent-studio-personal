import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { LoadingScreen, useAuth } from '../auth_context'
import { ApiError } from '../auth_store'
import { authApi } from '../api/endpoints'
import {
  AuthCodeButton,
  AuthFrame,
  AuthInput,
  AuthMessage,
  AuthView,
  PasswordInput,
  useCodeCooldown,
} from '../components/auth_frame'
import {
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

export function ResetPasswordPage() {
  const { status, user } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const next = safeNext(new URLSearchParams(location.search).get('next'))
  const { cooldown, startCooldown } = useCodeCooldown()

  const [step, setStep] = useState<'verify' | 'confirm'>('verify')
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [resetToken, setResetToken] = useState<string | null>(null)
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string
    code?: string
    password?: string
    confirmPassword?: string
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

  const backToVerify = (keepEmail = true) => {
    setStep('verify')
    setResetToken(null)
    setCode('')
    setPassword('')
    setConfirmPassword('')
    setFieldErrors({})
    setError(null)
    setNotice(null)
    if (!keepEmail) setEmail('')
  }

  const handleSend = async () => {
    if (sending || cooldown > 0) return
    setError(null)
    setNotice(null)
    const problem = emailError(email)
    if (problem) {
      setFieldErrors((current) => ({ ...current, email: problem }))
      document.getElementById('reset-email')?.focus()
      return
    }
    clearFieldError('email')
    setSending(true)
    try {
      const normalizedEmail = normalizeEmail(email)
      const result = await authApi.sendCode({ email: normalizedEmail, purpose: 'password_reset' })
      startCooldown(result.retry_after ?? 60)
      // Do not reveal whether the address is registered.
      setNotice(`如果 ${maskEmailForNotice(normalizedEmail)} 已注册，验证码已发送，5 分钟内有效`)
    } catch (err) {
      if (err instanceof ApiError && err.status === 429 && err.retryAfterSeconds) {
        startCooldown(err.retryAfterSeconds)
      }
      setError(errorMessage(err, '验证码发送失败，请稍后重试'))
    } finally {
      setSending(false)
    }
  }

  const handleVerify = async (event: FormEvent) => {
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
    setFieldErrors(errors)
    if (errors.email) {
      document.getElementById('reset-email')?.focus()
      return
    }
    if (errors.code) {
      document.getElementById('reset-code')?.focus()
      return
    }

    setSubmitting(true)
    try {
      const result = await authApi.verifyPasswordResetCode({
        email: normalizedEmail,
        code: code.trim(),
      })
      setResetToken(result.reset_token)
      setStep('confirm')
      setError(null)
      setNotice(null)
      setCode('')
      window.setTimeout(() => document.getElementById('reset-password')?.focus(), 0)
    } catch (err) {
      setError(errorMessage(err, '验证失败，请稍后重试'))
    } finally {
      setSubmitting(false)
    }
  }

  const handleConfirm = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting || !resetToken) return
    setError(null)
    setNotice(null)
    const errors: typeof fieldErrors = {}
    const passwordProblem = passwordError(password, '请输入新密码')
    if (passwordProblem) errors.password = passwordProblem
    const confirmProblem = confirmPasswordError(confirmPassword, password)
    if (confirmProblem) errors.confirmPassword = confirmProblem
    setFieldErrors(errors)
    if (errors.password) {
      document.getElementById('reset-password')?.focus()
      return
    }
    if (errors.confirmPassword) {
      document.getElementById('reset-confirm')?.focus()
      return
    }

    setSubmitting(true)
    try {
      await authApi.confirmPasswordReset({ reset_token: resetToken, new_password: password })
      setResetToken(null)
      setPassword('')
      setConfirmPassword('')
      navigate(authPathWithNext('/login', next), {
        replace: true,
        state: { resetPasswordEmail: normalizeEmail(email) },
      })
    } catch (err) {
      setError(errorMessage(err, '密码重置失败，请稍后重试'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <AuthFrame>
      <AuthView>
        {step === 'verify' ? (
          <div>
            <h1 className="auth-title">重置登录密码</h1>
            <p className="auth-desc">请输入你注册的邮箱用于接收验证码，我们将为你重置密码。</p>
            <form className="auth-form" onSubmit={handleVerify} noValidate>
              <AuthInput
                id="reset-email"
                value={email}
                type="email"
                inputMode="email"
                autoComplete="email"
                maxLength={254}
                placeholder="请输入邮箱"
                ariaLabel="注册邮箱"
                error={fieldErrors.email}
                disabled={submitting}
                onChange={(value) => {
                  setEmail(value)
                  clearFieldError('email')
                }}
              />
              <AuthInput
                id="reset-code"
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

              <AuthMessage error={error} notice={notice} />

              <button type="submit" className="auth-primary" disabled={submitting}>
                {submitting ? '验证中…' : '下一步'}
              </button>
              <Link className="auth-back-link" to={authPathWithNext('/login', next)}>
                返回登录
              </Link>
            </form>
          </div>
        ) : (
          <div>
            <h1 className="auth-title">设置新密码</h1>
            <p className="auth-desc">请为你的账号设置一个新的登录密码。</p>
            <form className="auth-form" onSubmit={handleConfirm} noValidate>
              <PasswordInput
                id="reset-password"
                value={password}
                onChange={(value) => {
                  setPassword(value)
                  clearFieldError('password')
                }}
                placeholder="请输入新密码（8–50 位）"
                ariaLabel="新密码"
                autoComplete="new-password"
                error={fieldErrors.password}
                disabled={submitting}
                autoFocus
              />
              <PasswordInput
                id="reset-confirm"
                value={confirmPassword}
                onChange={(value) => {
                  setConfirmPassword(value)
                  clearFieldError('confirmPassword')
                }}
                placeholder="请再次输入新密码"
                ariaLabel="确认新密码"
                autoComplete="new-password"
                error={fieldErrors.confirmPassword}
                disabled={submitting}
              />

              <AuthMessage error={error} notice={notice} />

              <button type="submit" className="auth-primary" disabled={submitting}>
                {submitting ? '重置中…' : '完成重置'}
              </button>
              <button
                type="button"
                className="auth-back-link auth-link-btn"
                disabled={submitting}
                onClick={() => backToVerify()}
              >
                重新验证邮箱
              </button>
              <Link className="auth-back-link" to={authPathWithNext('/login', next)}>
                返回登录
              </Link>
            </form>
          </div>
        )}
      </AuthView>
    </AuthFrame>
  )
}
