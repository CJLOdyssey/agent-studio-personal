import { Component, type ErrorInfo, type ReactNode } from 'react'
import styles from './error_boundary.module.css'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

/**
 * Last-resort guard for uncaught render errors. Business failures are already handled by
 * inline errors, page error states and toasts; this only covers the case where rendering
 * itself throws, so the app shows a readable recovery screen instead of a blank page.
 *
 * The message intentionally stays generic: stack traces, component names and internal ids
 * belong in the console/telemetry, not in front of the user.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ui] unhandled render error', error, info.componentStack)
  }

  private reload = (): void => {
    window.location.reload()
  }

  private backToChat = (): void => {
    window.location.assign('/chat')
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className={styles.page} role="alert">
        <div className={styles.card}>
          <h1 className={styles.title}>页面暂时无法显示</h1>
          <p className={styles.desc}>
            刚才的操作没有完成，已保存的内容不会丢失。可以刷新页面重试，或返回对话页继续使用。
          </p>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={this.reload}>
              刷新页面
            </button>
            <button type="button" className={styles.secondary} onClick={this.backToChat}>
              返回对话页
            </button>
          </div>
          <p className={styles.hint}>如果反复出现，请稍后再试，或联系管理员并说明大致出现时间。</p>
        </div>
      </div>
    )
  }
}
