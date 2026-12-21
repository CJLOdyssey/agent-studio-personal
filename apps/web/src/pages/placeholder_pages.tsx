import { Link } from 'react-router'
import { ShellPlaceholder } from '../components/layout/app_shell'
import { Icon } from '../components/ui/icon'
import styles from './placeholder.module.css'

export function ChatPlaceholder() {
  return (
    <ShellPlaceholder title="对话" description="可以直接提问，也可以从项目或定时任务开始">
      <section className={styles.emptyCard} aria-label="对话功能状态">
        <span className={styles.emptyIcon} aria-hidden="true">
          <Icon name="chat" size={26} />
        </span>
        <h2>对话界面将在下一任务接入</h2>
        <p>先完成模型服务配置；对话页面、流式输出与附件能力将在 M2-08 接入真实后端。</p>
        <Link to="/models" className={styles.primaryLink}>
          去配置模型服务
        </Link>
      </section>
    </ShellPlaceholder>
  )
}

export function WorkspacePlaceholder() {
  return (
    <ShellPlaceholder title="我的工作" description="待办、项目、定时任务与成果将在此统一管理">
      <section className={styles.emptyCard}>
        <span className={styles.emptyIcon} aria-hidden="true">
          <Icon name="workspace" size={24} />
        </span>
        <h2>工作台将在后续里程碑开放</h2>
        <p>当前里程碑先提供模型服务与对话基础能力，此入口不会展示任何演示数据。</p>
      </section>
    </ShellPlaceholder>
  )
}

export function AgentsPlaceholder() {
  return (
    <ShellPlaceholder title="我的智能体" description="创建并配置可复用的个人智能体">
      <section className={styles.emptyCard}>
        <span className={styles.emptyIcon} aria-hidden="true">
          <Icon name="agents" size={24} />
        </span>
        <h2>智能体管理将在后续里程碑开放</h2>
        <p>当前暂无可用智能体，后续接入后可绑定模型、知识库与真实工具。</p>
      </section>
    </ShellPlaceholder>
  )
}

export function KnowledgePlaceholder() {
  return (
    <ShellPlaceholder title="知识库" description="上传文档并构建可引用的个人知识库">
      <section className={styles.emptyCard}>
        <span className={styles.emptyIcon} aria-hidden="true">
          <Icon name="knowledge" size={24} />
        </span>
        <h2>知识库管理将在后续里程碑开放</h2>
        <p>当前暂无知识库，后续接入后将支持真实解析、索引与引用。</p>
      </section>
    </ShellPlaceholder>
  )
}

export function ResourcesPlaceholder() {
  return (
    <ShellPlaceholder title="资源库" description="统一管理工具、外部服务、技能与提示词">
      <section className={styles.emptyCard}>
        <span className={styles.emptyIcon} aria-hidden="true">
          <Icon name="resources" size={24} />
        </span>
        <h2>资源库将在后续里程碑开放</h2>
        <p>工具与外部服务首发完整真实开放，不提供模拟连接或预置演示资源。</p>
      </section>
    </ShellPlaceholder>
  )
}

export function UsagePlaceholder() {
  return (
    <ShellPlaceholder title="用量统计" description="查看模型调用、Token 用量与预算趋势">
      <section className={styles.emptyCard}>
        <span className={styles.emptyIcon} aria-hidden="true">
          <Icon name="chart" size={24} />
        </span>
        <h2>完整用量报表将在后续里程碑开放</h2>
        <p>模型服务页已展示本月预算卡；调用明细与趋势图即将接入真实用量账本。</p>
        <Link to="/models" className={styles.secondaryLink}>
          查看本月预算
        </Link>
      </section>
    </ShellPlaceholder>
  )
}

export function NotificationsPlaceholder() {
  return (
    <ShellPlaceholder title="消息中心" description="查看预算提醒与系统通知">
      <section className={styles.emptyCard}>
        <span className={styles.emptyIcon} aria-hidden="true">
          <Icon name="bell" size={24} />
        </span>
        <h2>消息中心将在后续里程碑开放</h2>
        <p>预算达到 80% 或 100% 时，系统会写入真实通知并在此展示。</p>
      </section>
    </ShellPlaceholder>
  )
}

export function AuditPlaceholder() {
  return (
    <div>
      <ShellPlaceholder title="操作记录" description="记录登录、配置变更与资源操作">
        <section className={styles.emptyCard}>
          <span className={styles.emptyIcon} aria-hidden="true">
            <Icon name="settings" size={24} />
          </span>
          <h2>操作记录将在后续里程碑开放</h2>
          <p>后端审计日志已按留存策略写入，界面查询将在后续任务接入。</p>
        </section>
      </ShellPlaceholder>
    </div>
  )
}
