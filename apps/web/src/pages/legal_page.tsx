import { Link, useParams } from 'react-router'
import { AUTH_LEGAL_VERSION, LEGAL_DOCUMENTS } from '../lib/auth_config'
import { cn } from '../lib/cn'
import styles from './legal_page.module.css'

interface LegalSection {
  heading: string
  paragraphs: string[]
}

interface LegalDocumentContent {
  key: string
  title: string
  summary: string
  sections: LegalSection[]
}

const DOCUMENTS: Record<string, LegalDocumentContent> = {
  terms: {
    key: 'terms',
    title: '用户协议',
    summary:
      '本协议说明你使用 AgentStudio 账号、模型服务配置、知识库、工作台与工具能力时的权利与义务。',
    sections: [
      {
        heading: '一、服务说明',
        paragraphs: [
          'AgentStudio 是面向个人用户的 AI 工作台，提供统一模型配置、对话、知识库检索、项目与待办、成果管理，以及工具/MCP 与代码沙箱能力。模型服务采用用户自备 API Key（BYOK）方式，平台不代付模型费用及用户配置的第三方工具服务费用。',
        ],
      },
      {
        heading: '二、账号与安全',
        paragraphs: [
          '你可以通过邮箱验证码、邮箱密码注册并登录。请妥善保管密码与验证码，不得批量注册、绕过发送频率限制、攻击或干扰系统运行。发现账号异常时，请及时修改密码并退出登录。',
          '你可以在系统设置中管理账号与帮助，包括查看协议入口、退出登录以及申请注销账号。注销申请提交后进入 15 天冷静期，期间可以重新登录导出数据或撤销注销；冷静期届满后，账号与业务数据将被删除或匿名化，法律法规另有规定的除外。',
        ],
      },
      {
        heading: '三、用户内容与授权',
        paragraphs: [
          '你保留上传文档、对话内容与生成成果的权利。为向你提供服务，你授予平台存储、解析、检索、展示以及向你所选的模型供应商发送必要内容的处理许可。你应保证上传内容合法且有权处理。',
        ],
      },
      {
        heading: '四、使用规范',
        paragraphs: [
          '禁止利用本服务生成或传播违法侵权内容、恶意诱导输出、实施提示词注入或漏洞利用、上传恶意文件、转售接口调用。代码沙箱禁止用于攻击、挖矿、绕过隔离或危害系统安全的代码。工具/MCP 仅可配置你本人有权使用的服务与凭据；存在副作用的工具调用需逐次确认，后台定时任务不会自动执行副作用工具。',
        ],
      },
      {
        heading: '五、第三方模型与工具',
        paragraphs: [
          '模型回答由第三方模型供应商生成，工具/MCP 由你自行配置和触发，平台不保证其可用性、准确性或安全性。调用工具/MCP 时会把参数与必要上下文发送至你配置的外部服务，你应自行评估并遵守该第三方服务的条款与计费规则。',
        ],
      },
      {
        heading: '六、AI 生成内容标识与责任',
        paragraphs: [
          'AI 生成内容可能不准确、遗漏或过时，请核查重要信息，不将其作为医疗、法律、金融投资等专业决定的唯一依据。界面和导出成果中的 AI 标识不得删除、篡改或伪造。',
        ],
      },
      {
        heading: '七、协议变更与终止',
        paragraphs: [
          '协议更新时，平台会更新版本号并在登录等显著位置提示重新同意。你可随时停止使用并注销账号。因维护、不可抗力或第三方服务中断导致的服务变化，平台将尽可能提前通知。',
        ],
      },
    ],
  },
  privacy: {
    key: 'privacy',
    title: '隐私政策',
    summary:
      '本政策说明 AgentStudio 如何收集、使用、存储、共享与保护你的个人信息，以及你如何行使相关权利。',
    sections: [
      {
        heading: '一、收集的信息与目的',
        paragraphs: [
          '账号与认证：邮箱、密码哈希、验证码校验记录、协议同意版本与时间、登录时间、IP/设备哈希，用于注册登录、账号安全与防滥用，不用于营销。',
          '业务内容：对话消息、上传文档与解析文本、项目资料、记忆、成果、待办、模型与工具/MCP 配置及用量估算，用于提供工作台、检索、工具调用与预算控制能力。',
          '日志与安全：操作动作、对象摘要、请求 ID、IP/设备哈希、工具调用审计摘要；不保存完整工具参数/结果明文与凭据。',
        ],
      },
      {
        heading: '二、处理与共享',
        paragraphs: [
          '你的对话、文档片段等必要内容会发送给你所选择的模型供应商，用于生成回答或嵌入检索。',
          '当你配置并主动调用工具/MCP 时，相关参数、必要上下文与截断后的工具结果会发送至你配置的外部服务；平台不会向模型供应商或沙箱发送你的工具/MCP 凭据。',
          '验证码邮件通过邮件服务商发送，仅共享邮箱与验证码发送所需信息。除法定情形或提供服务所必需外，平台不向第三方提供你的个人信息，也不将你的内容用于训练模型（未来如变更将另行取得同意并提供关闭方式）。',
        ],
      },
      {
        heading: '三、存储与保留',
        paragraphs: [
          '默认在中国境内存储。账号存续期间保留账号与业务数据；注销冷静期届满后删除或匿名化，备份数据在备份自然过期前不用于业务，恢复时重放删除记录。',
          '审计记录按你设置的留存期（90/180/365 天，默认 180 天）保存并清理；日志按运维与安全留存期限保存。',
        ],
      },
      {
        heading: '四、你的权利',
        paragraphs: [
          '你可以访问、复制、更正、补充、删除你的业务数据，在设置中导出数据、清空业务数据或申请注销账号；注销冷静期内可重新登录导出数据或撤销注销。撤回授权可通过关闭长期记忆、发送前隐私保护、自动清理或删除对应资源实现。',
        ],
      },
      {
        heading: '五、安全措施',
        paragraphs: [
          '平台采用密码哈希（scrypt）、凭据与工具密钥信封加密、访问控制、行级隔离、审计日志、限流与沙箱隔离等措施保护数据。互联网环境并非绝对安全，请妥善保管账号密码与第三方 API Key，发现泄露时立即在对应服务吊销。',
        ],
      },
      {
        heading: '六、未成年人、更新与联系',
        paragraphs: [
          '不满 14 周岁的用户应在监护人同意下使用本服务；发现未经同意收集的，将按法律要求处理。政策更新会更新版本号并以显著方式提示。如有隐私问题或权利请求，可通过登录页及项目文档公布的联系渠道反馈。',
        ],
      },
    ],
  },
  'ai-notice': {
    key: 'ai-notice',
    title: 'AI 生成内容说明',
    summary:
      '本说明帮助你了解 AgentStudio 中哪些内容由 AI 生成、其局限性与标识方式，以及你应如何核查和使用。',
    sections: [
      {
        heading: '一、哪些内容由 AI 生成',
        paragraphs: [
          '对话回答、智能体试运行输出、定时任务产出、知识库增强摘要、图片描述等由 AI 模型生成。待办、项目信息、你手动编辑的成果内容等不属于 AI 直接生成。',
        ],
      },
      {
        heading: '二、局限性与风险',
        paragraphs: [
          'AI 输出可能存在事实错误、遗漏、过时信息，或因原文变更、删除导致引用偏差。工具/MCP 返回的内容可能不准确或被第三方篡改，AI 仍可能误用工具结果。请核查重要信息，不将输出作为医疗、法律、金融投资等专业决定的唯一依据。',
        ],
      },
      {
        heading: '三、工具调用与人工确认',
        paragraphs: [
          '存在副作用的工具调用需要你逐次人工确认，但确认不代表平台对结果背书。工具失败或被策略阻断时，AI 不应声称成功；请核对实际发送或写入的结果。',
        ],
      },
      {
        heading: '四、标识方式',
        paragraphs: [
          '界面会对 AI 生成内容作显式提示；导出的成果文件按能力附带隐式元数据标识。请勿删除、篡改或伪造上述标识。',
        ],
      },
      {
        heading: '五、数据与训练',
        paragraphs: [
          '你的输入会发送给你所选择的模型供应商以生成回答或检索结果。平台不将你的对话与文档用于训练模型；供应商的数据处理规则见《隐私政策》所列清单。',
        ],
      },
      {
        heading: '六、用户责任',
        paragraphs: [
          '不得利用本服务生成或传播违法内容、侵犯他人合法权益或实施提示词注入、绕过安全策略。发现违规使用可通过平台公布渠道举报。',
        ],
      },
    ],
  },
}

export function LegalPage() {
  const params = useParams<{ document: string }>()
  const documentKey = params.document ?? ''
  const doc = DOCUMENTS[documentKey]

  if (!doc) {
    return (
      <main className={styles.page}>
        <div className={styles.column}>
          <h1 className={styles.title}>未找到该协议</h1>
          <p className={styles.summary}>请从登录页或系统设置中的协议链接重新进入。</p>
          <LegalFooter />
        </div>
      </main>
    )
  }

  return (
    <main className={styles.page}>
      <article className={styles.column} aria-labelledby="legal-title">
        <img className={styles.logo} src="/agentstudio_logo.png" alt="AgentStudio" />
        <img
          className={cn(styles.logo, styles.logoDark)}
          src="/agentstudio_logo_dark.png"
          alt=""
          aria-hidden="true"
        />
        <h1 id="legal-title" className={styles.title}>
          {doc.title}
        </h1>
        <p className={styles.meta}>
          版本：{AUTH_LEGAL_VERSION} · 生效日期：{AUTH_LEGAL_VERSION}
        </p>
        <p className={styles.summary}>{doc.summary}</p>
        {doc.sections.map((section) => (
          <section key={section.heading} className={styles.section}>
            <h2 className={styles.heading}>{section.heading}</h2>
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph} className={styles.paragraph}>
                {paragraph}
              </p>
            ))}
          </section>
        ))}
        <p className={styles.disclaimer}>
          本说明为当前产品实现说明，正式发布前由运营主体与法务审核定稿；如与正式文本不一致，以正式发布文本为准。
        </p>
        <LegalFooter />
      </article>
    </main>
  )
}

function LegalFooter() {
  return (
    <nav className={styles.footer} aria-label="协议与隐私">
      {LEGAL_DOCUMENTS.map((item) => (
        <Link key={item.key} to={`/legal/${item.key === 'ai_notice' ? 'ai-notice' : item.key}`}>
          {item.label}
        </Link>
      ))}
      <Link to="/login">返回登录</Link>
    </nav>
  )
}
