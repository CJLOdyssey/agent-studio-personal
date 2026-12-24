import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router'
import { useAuth } from '../auth_context'
import {
  authApi,
  dataRightsApi,
  newIdempotencyKey,
  waitForDataJob,
  type DataJob,
} from '../api/endpoints'
import { AuthFrame } from '../components/auth_frame'
import { ConfirmDialog } from '../components/ui/confirm_dialog'
import { useToast } from '../components/ui/toast'
import { errorMessage } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import { useLogoutFlow } from '../lib/logout'
import styles from './pending_deletion_page.module.css'

function remainingDays(dueAt: string | null | undefined): number | null {
  if (!dueAt) return null
  const timestamp = new Date(dueAt).getTime()
  if (!Number.isFinite(timestamp)) return null
  return Math.max(0, Math.ceil((timestamp - Date.now()) / 86_400_000))
}

export function PendingDeletionPage() {
  const { user, completeLogin } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { toast } = useToast()
  const { loggingOut, handleLogout } = useLogoutFlow()
  const [cancelOpen, setCancelOpen] = useState(false)

  const [includeOriginalFiles, setIncludeOriginalFiles] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [exportJob, setExportJob] = useState<DataJob | null>(null)

  if (!user) return null

  const daysLeft = remainingDays(user.deletion_due_at)
  const exportResult = (exportJob?.result ?? null) as Record<string, unknown> | null
  const downloadUrl =
    typeof exportResult?.download_url === 'string' ? exportResult.download_url : null
  const exportExpired = exportResult?.expired === true
  const exportBudgetReached = exportJob?.status === 'succeeded' && (exportExpired || !downloadUrl)

  const handleExport = async () => {
    if (exportBusy) return
    setExportBusy(true)
    setExportError(null)
    setExportJob(null)
    try {
      const created = await dataRightsApi.createExport(
        { types: ['user_data'], include_original_files: includeOriginalFiles },
        newIdempotencyKey('export'),
      )
      setExportJob(created)
      const finished = await waitForDataJob(created.id)
      setExportJob(finished)
      if (finished.status === 'succeeded') {
        toast('导出任务已完成')
      } else if (finished.status !== 'failed') {
        toast('导出任务仍在处理中，请稍后重试', 'info')
      }
    } catch (err) {
      setExportError(errorMessage(err, '导出失败，请稍后重试'))
    } finally {
      setExportBusy(false)
    }
  }

  const handleCancelDeletion = async () => {
    const updated = await authApi.cancelAccountDeletion()
    completeLogin(updated)
    queryClient.clear()
    toast('已撤销注销申请，账号已恢复正常')
    navigate('/chat', { replace: true })
  }

  return (
    <AuthFrame wide>
      <div className={styles.panel}>
        <header className={styles.header}>
          <span className={styles.badge}>注销冷静期</span>
          <h1 className={styles.title}>账号正在等待注销</h1>
          <p className={styles.lead}>
            当前账号 <strong>{user.email_masked}</strong>{' '}
            已提交注销申请。冷静期内你可以导出数据或撤销注销；到期后账号及业务数据将被永久删除。
          </p>
        </header>

        <div className={styles.summary}>
          <div className={styles.summaryItem}>
            <span className={styles.summaryLabel}>预计删除时间</span>
            <strong className={styles.summaryValue}>{formatDateTime(user.deletion_due_at)}</strong>
          </div>
          <div className={styles.summaryItem}>
            <span className={styles.summaryLabel}>剩余冷静期</span>
            <strong className={styles.summaryValue}>
              {daysLeft === null ? '—' : daysLeft > 0 ? `约 ${daysLeft} 天` : '即将处理'}
            </strong>
          </div>
        </div>

        <p className={styles.notice}>
          冷静期自注销申请提交起共 15
          天。此期间账号不能继续使用对话、知识库等业务功能，仅可导出数据、撤销注销或退出登录。
        </p>

        <div className={styles.cards}>
          <section className={styles.card} aria-labelledby="pending-export-title">
            <h2 id="pending-export-title" className={styles.cardTitle}>
              导出我的数据
            </h2>
            <p className={styles.cardDesc}>
              导出包包含设置、项目、待办、定时任务、成果、智能体、资源、知识库文档分块文本等；不包含任何密钥与凭据。
            </p>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={includeOriginalFiles}
                disabled={exportBusy}
                onChange={(event) => setIncludeOriginalFiles(event.target.checked)}
              />
              包含原始文件（解压后总大小不超过 200 MB）
            </label>
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={exportBusy}
              onClick={() => void handleExport()}
            >
              {exportBusy ? '正在生成导出包…' : '创建导出任务'}
            </button>

            {exportBusy && (
              <p className={styles.jobPending} role="status">
                正在生成导出包（{exportJob?.progress ?? 0}%）…
              </p>
            )}
            {exportError && (
              <p className={styles.error} role="alert">
                {exportError}
              </p>
            )}
            {exportJob?.status === 'failed' || exportJob?.status === 'canceled' ? (
              <p className={styles.error} role="alert">
                导出失败：{exportJob.error_message ?? exportJob.error_code ?? '请稍后重试'}
              </p>
            ) : null}
            {exportBudgetReached && (
              <p className={styles.jobResult} role="status">
                导出已完成，但下载链接已过期，请重新创建导出任务。
              </p>
            )}
            {exportJob?.status === 'succeeded' && downloadUrl && !exportExpired && (
              <div className={styles.jobResult} role="status">
                <p>导出已完成。文件保留 24 小时，下载链接 10 分钟内有效。</p>
                <a
                  className={styles.downloadLink}
                  href={downloadUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  下载导出包（ZIP）
                </a>
              </div>
            )}
          </section>

          <section className={styles.card} aria-labelledby="pending-cancel-title">
            <h2 id="pending-cancel-title" className={styles.cardTitle}>
              撤销注销
            </h2>
            <p className={styles.cardDesc}>
              撤销后账号立即恢复正常，可继续使用全部功能；原会话已退出，其他设备需重新登录。
            </p>
            <button type="button" className={styles.primaryBtn} onClick={() => setCancelOpen(true)}>
              撤销注销申请
            </button>
          </section>
        </div>

        <div className={styles.footer}>
          <button
            type="button"
            className={styles.secondaryBtn}
            disabled={loggingOut}
            onClick={() => void handleLogout()}
          >
            {loggingOut ? '退出中…' : '退出登录'}
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={cancelOpen}
        title="撤销注销申请"
        confirmLabel="确认撤销"
        onClose={() => setCancelOpen(false)}
        onConfirm={handleCancelDeletion}
      >
        <p>撤销后，账号将恢复为正常状态，数据删除任务会同步取消。确认撤销账号注销吗？</p>
      </ConfirmDialog>
    </AuthFrame>
  )
}
