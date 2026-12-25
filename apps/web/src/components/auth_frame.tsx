import { useEffect, useState, type ChangeEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { cn } from '../lib/cn'
import { LEGAL_DOCUMENTS } from '../lib/auth_config'

export function AuthFrame({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <main className="auth-page">
      <div className={cn('auth-column', wide && 'auth-column-wide')}>
        <Link className="auth-brand" to="/login" aria-label="AgentStudio 登录">
          <img
            className="auth-brand-logo auth-brand-logo-light"
            src="/agentstudio_logo.png"
            alt="AgentStudio"
          />
          <img
            className="auth-brand-logo auth-brand-logo-dark"
            src="/agentstudio_logo_dark.png"
            alt=""
            aria-hidden="true"
          />
        </Link>
        {children}
      </div>
    </main>
  )
}

export function AuthView({ children }: { children: ReactNode }) {
  return <section className="auth-view">{children}</section>
}

export function AuthField({
  id,
  error,
  children,
}: {
  id: string
  error?: string | null
  children: ReactNode
}) {
  return (
    <div className={cn('auth-field', error && 'is-error')}>
      {children}
      {error && (
        <p className="auth-field-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

interface AuthInputProps {
  id: string
  value: string
  onChange: (value: string) => void
  type?: 'text' | 'email' | 'password'
  placeholder: string
  ariaLabel: string
  autoComplete?: string
  inputMode?: 'text' | 'email' | 'numeric'
  maxLength?: number
  error?: string | null
  disabled?: boolean
  autoFocus?: boolean
  rightSlot?: ReactNode
  variant?: 'none' | 'eye' | 'action'
}

export function AuthInput({
  id,
  value,
  onChange,
  type = 'text',
  placeholder,
  ariaLabel,
  autoComplete,
  inputMode,
  maxLength,
  error,
  disabled,
  autoFocus,
  rightSlot,
  variant = 'none',
}: AuthInputProps) {
  const handleChange = (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)
  return (
    <AuthField id={id} error={error}>
      <div
        className={cn(
          'auth-input-wrap',
          variant === 'eye' && 'has-eye',
          variant === 'action' && 'has-action',
        )}
      >
        <input
          id={id}
          name={id}
          type={type}
          value={value}
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          autoComplete={autoComplete}
          inputMode={inputMode}
          maxLength={maxLength}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={handleChange}
        />
        {rightSlot}
      </div>
    </AuthField>
  )
}

function EyeIcon({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        {off ? (
          <>
            <path d="M3 3l18 18" />
            <path d="M10.6 6.2A9.7 9.7 0 0 1 12 6c6 0 9.4 6 9.4 6a16.4 16.4 0 0 1-2.7 3.4" />
            <path d="M6.4 7.5A16.3 16.3 0 0 0 2.6 12s3.4 6 9.4 6c1.3 0 2.5-.3 3.6-.7" />
            <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
          </>
        ) : (
          <>
            <path d="M2.6 12s3.4-6 9.4-6 9.4 6 9.4 6-3.4 6-9.4 6-9.4-6-9.4-6Z" />
            <circle cx="12" cy="12" r="2.6" />
          </>
        )}
      </g>
    </svg>
  )
}

export function PasswordInput({
  id,
  value,
  onChange,
  placeholder,
  ariaLabel,
  autoComplete,
  error,
  disabled,
  autoFocus,
}: {
  id: string
  value: string
  onChange: (value: string) => void
  placeholder: string
  ariaLabel: string
  autoComplete?: string
  error?: string | null
  disabled?: boolean
  autoFocus?: boolean
}) {
  const [visible, setVisible] = useState(false)
  return (
    <AuthInput
      id={id}
      value={value}
      onChange={onChange}
      type={visible ? 'text' : 'password'}
      placeholder={placeholder}
      ariaLabel={ariaLabel}
      autoComplete={autoComplete}
      maxLength={50}
      error={error}
      disabled={disabled}
      autoFocus={autoFocus}
      variant="eye"
      rightSlot={
        <button
          type="button"
          className="auth-eye-btn"
          aria-label={visible ? '隐藏密码' : '显示密码'}
          aria-pressed={visible}
          title={visible ? '隐藏密码' : '显示密码'}
          disabled={disabled}
          onClick={() => setVisible((current) => !current)}
        >
          {visible ? <EyeIcon off /> : <EyeIcon />}
        </button>
      }
    />
  )
}

export function AuthCodeButton({
  onClick,
  sending,
  cooldown,
  disabled,
}: {
  onClick: () => void
  sending: boolean
  cooldown: number
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className="auth-code-btn"
      onClick={onClick}
      disabled={Boolean(disabled) || sending || cooldown > 0}
    >
      {sending ? '发送中…' : cooldown > 0 ? `${cooldown}s 后重发` : '发送验证码'}
    </button>
  )
}

export function AuthConsent({
  id,
  checked,
  onChange,
  error,
  disabled,
}: {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  error?: string | null
  disabled?: boolean
}) {
  return (
    <div className={cn('auth-consent-wrap', error && 'is-error')}>
      <label className="auth-consent" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>
          我已阅读并同意
          {LEGAL_DOCUMENTS.map((doc, index) => (
            <span key={doc.key}>
              {index > 0 && (index === LEGAL_DOCUMENTS.length - 1 ? '和' : '、')}
              <a
                href={doc.href}
                target="_blank"
                rel="noreferrer"
                onClick={(event) => event.stopPropagation()}
              >
                {doc.label}
              </a>
            </span>
          ))}
        </span>
      </label>
      {error && (
        <p className="auth-field-error auth-consent-error" id={`${id}-error`} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export function LegalLink({
  documentKey,
  className,
}: {
  documentKey: (typeof LEGAL_DOCUMENTS)[number]['key']
  className?: string
}) {
  const doc = LEGAL_DOCUMENTS.find((item) => item.key === documentKey)
  if (!doc) return null
  return (
    <a className={className} href={doc.href} target="_blank" rel="noreferrer">
      {doc.label}
    </a>
  )
}

export function AuthMessage({ error, notice }: { error?: string | null; notice?: string | null }) {
  if (!error && !notice) return null
  return (
    <div className="auth-messages">
      {error && (
        <p className="auth-alert" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="auth-notice" role="status">
          {notice}
        </p>
      )}
    </div>
  )
}

export function useCodeCooldown() {
  const [cooldown, setCooldown] = useState(0)
  useEffect(() => {
    if (cooldown <= 0) return
    const timer = window.setInterval(() => {
      setCooldown((current) => (current > 0 ? current - 1 : 0))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [cooldown > 0])
  return {
    cooldown,
    startCooldown: (seconds: number) => {
      setCooldown(Math.max(1, Math.ceil(seconds)))
    },
  }
}
