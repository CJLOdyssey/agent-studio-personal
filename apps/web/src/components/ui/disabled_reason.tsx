/**
 * 禁用动作的原因说明。
 *
 * 背景（改造前实测）：全项目 228 处 `disabled`，其中「用户自己能看懂」的占多数
 * （表单未填完、正在提交），但另有一类「前置条件不满足」——密钥被停用、无可用模型、
 * 缺验证码——只把原因塞进 `title`。`title` 在触屏、键盘聚焦和屏读里都读不到，
 * 原生 `disabled` 元素本身又不可聚焦，于是用户只看到一个点不动的按钮。
 *
 * 企业常规（GOV.UK Design System、WCAG 2.2 的 3.3.1 错误识别与 ARIA APG）：
 * 禁用原因必须以可见文本呈现，并通过 `aria-describedby` 与被禁用的控件关联；
 * 只靠 `title` 不算提供了原因。
 *
 * 用法：
 *   const reasonId = disabledReasonId('model-test', model.id)
 *   <button disabled={!!reason} aria-describedby={reason ? reasonId : undefined}>测试</button>
 *   <DisabledReason id={reasonId}>{reason}</DisabledReason>
 */

export function disabledReasonId(scope: string, key: string): string {
  return `${scope}-disabled-${key}`
}

export function DisabledReason({
  id,
  children,
  className,
}: {
  id: string
  children: string | null | undefined
  className?: string
}) {
  if (!children) return null
  return (
    <span id={id} className={className} data-disabled-reason="">
      {children}
    </span>
  )
}
