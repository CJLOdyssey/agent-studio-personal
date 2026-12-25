/**
 * 全局安全响应头。
 *
 * 依据 OWASP ASVS 14.4 与企业 Web 基线：所有响应都必须显式声明内容类型嗅探、
 * 引用来源、能力授权与框架嵌套策略，避免依赖反向代理的默认配置。
 *
 * HSTS 不在此处注入：它只在 HTTPS 响应上生效，且一旦下发难以回退，
 * 统一由终止 TLS 的反向代理（见 docs/deployment.md）承担。
 */

export interface HeaderWritable {
  header(name: string, value: string): unknown
}

/** 前端由静态站点托管时仍需的兜底值：API 响应一律禁止被框架嵌套与作为文档解析。 */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
})

export function applySecurityHeaders(reply: HeaderWritable): void {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    reply.header(name, value)
  }
}
