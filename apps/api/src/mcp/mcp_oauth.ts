import { randomBytes } from 'node:crypto'
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  selectResourceURL,
  startAuthorization,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from '@modelcontextprotocol/sdk/client/auth.js'
import type {
  AuthorizationServerMetadata,
  OAuthClientInformationMixed,
  OAuthProtectedResourceMetadata,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { OutboundRequestError, OutboundUrlError, validateOutboundUrl } from '@agentstudio/platform'
import {
  classifyMcpError,
  createMcpFetch,
  McpFetchError,
  type McpOAuthFallbackEndpoints,
  type McpRuntimeOptions,
} from './mcp_client.js'

export type McpOAuthErrorCode = 'VALIDATION_ERROR' | 'MCP_CONNECT_FAILED' | 'MCP_AUTH_FAILED'

export class McpOAuthError extends Error {
  constructor(
    readonly code: McpOAuthErrorCode,
    message: string,
    readonly reason?: string,
  ) {
    super(message)
    this.name = 'McpOAuthError'
  }
}

export interface McpOAuthTokens {
  access_token: string
  token_type?: string
  expires_in?: number
  refresh_token?: string
  scope?: string
}

/** Redis-only OAuth state payload; never contains client secrets or tokens. */
export interface McpOAuthStatePayload {
  state: string
  userId: string
  resourceId: string
  verifier: string
  redirectUri: string
  clientId: string
  scopes: string | null
  resource?: string
  discoveryState: OAuthDiscoveryState
  origin: string
  createdAt: string
}

export interface McpOAuthDiscoveryResult {
  authorizationServerUrl: string
  metadata: AuthorizationServerMetadata
  resourceMetadata?: OAuthProtectedResourceMetadata
  resource?: string
  discoveryState: OAuthDiscoveryState
  authorizeUrl: string
  tokenUrl: string
  revocationEndpoint: string | null
}

export interface DiscoverMcpOAuthOptions {
  serverUrl: string
  runtime?: McpRuntimeOptions
  fetchFn?: FetchLike
  fallback?: McpOAuthFallbackEndpoints
}

function fallbackMetadata(
  fallback?: McpOAuthFallbackEndpoints,
): AuthorizationServerMetadata | null {
  const authorizeUrl = fallback?.authorizeUrl?.trim()
  const tokenUrl = fallback?.tokenUrl?.trim()
  if (!authorizeUrl || !tokenUrl) return null
  let authorize: URL
  try {
    authorize = new URL(authorizeUrl)
  } catch {
    throw new McpOAuthError('VALIDATION_ERROR', 'OAuth 授权端点配置格式不正确', 'invalid_url')
  }
  if (!authorize.origin) {
    throw new McpOAuthError('VALIDATION_ERROR', 'OAuth 授权端点配置格式不正确', 'invalid_url')
  }
  return {
    issuer: authorize.origin,
    authorization_endpoint: authorizeUrl,
    token_endpoint: tokenUrl,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'none'],
  } as AuthorizationServerMetadata
}

async function assertOAuthEndpoint(
  endpoint: string,
  label: string,
  runtime: McpRuntimeOptions,
): Promise<void> {
  try {
    await validateOutboundUrl(endpoint, {
      dnsLookup: runtime.dnsLookup,
      allowQuery: true,
    })
  } catch (err) {
    const reason = err instanceof OutboundUrlError ? err.reason : 'invalid_url'
    throw new McpOAuthError('VALIDATION_ERROR', `${label}未通过出站安全校验`, reason)
  }
}

function metadataRevocationEndpoint(metadata: AuthorizationServerMetadata): string | null {
  const value = (metadata as { revocation_endpoint?: unknown }).revocation_endpoint
  return typeof value === 'string' && value.length > 0 ? value : null
}

async function assertOAuthMetadataEndpoints(
  metadata: AuthorizationServerMetadata,
  runtime: McpRuntimeOptions,
): Promise<void> {
  await assertOAuthEndpoint(metadata.authorization_endpoint, 'OAuth 授权端点', runtime)
  await assertOAuthEndpoint(metadata.token_endpoint, 'OAuth 令牌端点', runtime)
  const revocationEndpoint = metadataRevocationEndpoint(metadata)
  if (revocationEndpoint) {
    await assertOAuthEndpoint(revocationEndpoint, 'OAuth 撤销端点', runtime)
  }
}

function mapDiscoveryFailure(err: unknown): McpOAuthError {
  if (err instanceof McpOAuthError) return err
  if (err instanceof OutboundUrlError) {
    return new McpOAuthError('VALIDATION_ERROR', 'OAuth 端点未通过出站安全校验', err.reason)
  }
  if (err instanceof McpFetchError) {
    if (err.code === 'OUTBOUND_BLOCKED') {
      return new McpOAuthError(
        'VALIDATION_ERROR',
        'OAuth 端点未通过出站安全校验',
        err.reason ?? 'invalid_url',
      )
    }
    if (err.code === 'REDIRECT') {
      return new McpOAuthError('VALIDATION_ERROR', 'OAuth 重定向未通过安全校验', 'redirect_blocked')
    }
    return new McpOAuthError('MCP_CONNECT_FAILED', '无法连接 OAuth 授权服务，请稍后重试')
  }
  if (err instanceof OutboundRequestError) {
    if (err.code === 'REDIRECT') {
      return new McpOAuthError('VALIDATION_ERROR', 'OAuth 重定向未通过安全校验', 'redirect_blocked')
    }
    return new McpOAuthError('MCP_CONNECT_FAILED', '无法连接 OAuth 授权服务，请稍后重试')
  }
  const classified = classifyMcpError(err)
  if (classified.code === 'VALIDATION_ERROR') {
    return new McpOAuthError(
      'VALIDATION_ERROR',
      'OAuth 端点未通过出站安全校验',
      classified.reason ?? 'invalid_url',
    )
  }
  return new McpOAuthError('MCP_CONNECT_FAILED', '无法发现 OAuth 授权元数据，请检查服务配置后重试')
}

function mapTokenFailure(err: unknown, fallbackMessage: string): McpOAuthError {
  if (err instanceof McpOAuthError) return err
  if (err instanceof OutboundUrlError) {
    return new McpOAuthError('VALIDATION_ERROR', 'OAuth 端点未通过出站安全校验', err.reason)
  }
  if (err instanceof McpFetchError) {
    if (err.code === 'OUTBOUND_BLOCKED' || err.code === 'REDIRECT') {
      return new McpOAuthError(
        'VALIDATION_ERROR',
        'OAuth 端点未通过出站安全校验',
        err.reason ?? (err.code === 'REDIRECT' ? 'redirect_blocked' : 'invalid_url'),
      )
    }
    return new McpOAuthError('MCP_CONNECT_FAILED', '无法连接 OAuth 授权服务，请稍后重试')
  }
  if (err instanceof OutboundRequestError) {
    return new McpOAuthError('MCP_CONNECT_FAILED', '无法连接 OAuth 授权服务，请稍后重试')
  }
  if (err instanceof OAuthError) {
    return new McpOAuthError('MCP_AUTH_FAILED', fallbackMessage)
  }
  const classified = classifyMcpError(err)
  if (classified.code === 'VALIDATION_ERROR') {
    return new McpOAuthError(
      'VALIDATION_ERROR',
      'OAuth 端点未通过出站安全校验',
      classified.reason ?? 'invalid_url',
    )
  }
  if (classified.code === 'MCP_AUTH_FAILED') {
    return new McpOAuthError('MCP_AUTH_FAILED', fallbackMessage)
  }
  return new McpOAuthError('MCP_CONNECT_FAILED', fallbackMessage)
}

/**
 * Discovers OAuth Protected Resource + Authorization Server metadata (RFC 9728 / RFC 8414 / OIDC)
 * through the SSRF-guarded fetch. Falls back to configured HTTPS authorize/token endpoints when
 * discovery metadata is unavailable, validating every endpoint before use.
 */
export async function discoverMcpOAuth(
  options: DiscoverMcpOAuthOptions,
): Promise<McpOAuthDiscoveryResult> {
  const runtime = options.runtime ?? {}
  const fetchFn = options.fetchFn ?? createMcpFetch(runtime)
  let discoveryError: unknown = null
  let info: Awaited<ReturnType<typeof discoverOAuthServerInfo>> | undefined
  try {
    info = await discoverOAuthServerInfo(options.serverUrl, { fetchFn })
  } catch (err) {
    discoveryError = err
  }

  let resourceMetadata = info?.resourceMetadata
  let authorizationServerUrl = info?.authorizationServerUrl
  let metadata = info?.authorizationServerMetadata
  if (!metadata) {
    let fallback: AuthorizationServerMetadata | null = null
    try {
      fallback = fallbackMetadata(options.fallback)
    } catch (err) {
      throw mapDiscoveryFailure(err)
    }
    if (fallback) {
      metadata = fallback
      authorizationServerUrl = new URL('/', metadata.authorization_endpoint).href
      resourceMetadata = undefined
    } else {
      if (discoveryError) throw mapDiscoveryFailure(discoveryError)
      throw new McpOAuthError(
        'MCP_CONNECT_FAILED',
        '无法发现 OAuth 授权元数据，请检查服务元数据或配置授权端点后重试',
      )
    }
  }
  if (!authorizationServerUrl) {
    authorizationServerUrl = metadata.issuer || new URL('/', metadata.authorization_endpoint).href
  }
  await assertOAuthMetadataEndpoints(metadata, runtime)

  let resource: string | undefined
  if (resourceMetadata) {
    try {
      const selected = await selectResourceURL(
        options.serverUrl,
        {} as OAuthClientProvider,
        resourceMetadata,
      )
      resource = selected && resourceMetadata.resource ? resourceMetadata.resource : selected?.href
    } catch {
      throw new McpOAuthError(
        'MCP_CONNECT_FAILED',
        'OAuth 受保护资源元数据与服务地址不匹配，请检查服务配置',
      )
    }
  }

  return {
    authorizationServerUrl,
    metadata,
    ...(resourceMetadata ? { resourceMetadata } : {}),
    ...(resource !== undefined ? { resource } : {}),
    discoveryState: {
      authorizationServerUrl,
      authorizationServerMetadata: metadata,
      ...(resourceMetadata ? { resourceMetadata } : {}),
    },
    authorizeUrl: metadata.authorization_endpoint,
    tokenUrl: metadata.token_endpoint,
    revocationEndpoint: metadataRevocationEndpoint(metadata),
  }
}

export interface StartMcpOAuthOptions {
  serverUrl: string
  redirectUrl: string
  clientId: string
  clientSecret?: string
  scopes?: string
  runtime?: McpRuntimeOptions
  fetchFn?: FetchLike
  fallback?: McpOAuthFallbackEndpoints
}

export interface StartedMcpOAuth {
  authorizationUrl: string
  state: string
  codeVerifier: string
  redirectUri: string
  resource?: string
  authorizeUrl: string
  tokenUrl: string
  discoveryState: OAuthDiscoveryState
}

/**
 * Starts the OAuth 2.0 authorization code + PKCE S256 flow. Generates a 32-byte CSPRNG state;
 * the caller persists state + verifier in Redis with a 10-minute TTL and one-time consumption.
 */
export async function startMcpOAuth(options: StartMcpOAuthOptions): Promise<StartedMcpOAuth> {
  const runtime = options.runtime ?? {}
  const fetchFn = options.fetchFn ?? createMcpFetch(runtime)
  const discovery = await discoverMcpOAuth({
    serverUrl: options.serverUrl,
    runtime,
    fetchFn,
    ...(options.fallback ? { fallback: options.fallback } : {}),
  })
  const state = randomBytes(32).toString('base64url')
  const clientInformation: OAuthClientInformationMixed = {
    client_id: options.clientId,
    ...(options.clientSecret ? { client_secret: options.clientSecret } : {}),
  }
  let started: { authorizationUrl: URL; codeVerifier: string }
  try {
    started = await startAuthorization(discovery.authorizationServerUrl, {
      metadata: discovery.metadata,
      clientInformation,
      redirectUrl: options.redirectUrl,
      scope: options.scopes,
      state,
      resource: discovery.resource,
    })
  } catch (err) {
    throw mapTokenFailure(err, '无法生成 OAuth 授权地址，请检查服务配置')
  }
  const authorizationUrl = started.authorizationUrl.toString()
  await assertOAuthEndpoint(authorizationUrl, 'OAuth 授权地址', runtime)
  return {
    authorizationUrl,
    state,
    codeVerifier: started.codeVerifier,
    redirectUri: options.redirectUrl,
    ...(discovery.resource !== undefined ? { resource: discovery.resource } : {}),
    authorizeUrl: discovery.authorizeUrl,
    tokenUrl: discovery.tokenUrl,
    discoveryState: discovery.discoveryState,
  }
}

export interface ExchangeMcpOAuthCodeOptions {
  discoveryState: OAuthDiscoveryState
  resource?: string
  clientId: string
  clientSecret?: string
  code: string
  codeVerifier: string
  redirectUri: string
  runtime?: McpRuntimeOptions
  fetchFn?: FetchLike
}

export async function exchangeMcpOAuthCode(
  options: ExchangeMcpOAuthCodeOptions,
): Promise<McpOAuthTokens> {
  const runtime = options.runtime ?? {}
  const fetchFn = options.fetchFn ?? createMcpFetch(runtime)
  const metadata = options.discoveryState.authorizationServerMetadata
  if (!metadata) {
    throw new McpOAuthError('MCP_CONNECT_FAILED', 'OAuth 授权元数据缺失，请重新发起授权')
  }
  await assertOAuthMetadataEndpoints(metadata, runtime)
  const clientInformation: OAuthClientInformationMixed = {
    client_id: options.clientId,
    ...(options.clientSecret ? { client_secret: options.clientSecret } : {}),
  }
  try {
    const tokens = await exchangeAuthorization(options.discoveryState.authorizationServerUrl, {
      metadata,
      clientInformation,
      authorizationCode: options.code,
      codeVerifier: options.codeVerifier,
      redirectUri: options.redirectUri,
      resource: options.resource,
      fetchFn,
    })
    return tokens as McpOAuthTokens
  } catch (err) {
    throw mapTokenFailure(err, 'OAuth 授权码换取令牌失败，请重新授权')
  }
}

export interface RefreshMcpOAuthOptions {
  serverUrl: string
  refreshToken: string
  clientId: string
  clientSecret?: string
  storedEndpoints?: McpOAuthFallbackEndpoints
  runtime?: McpRuntimeOptions
  fetchFn?: FetchLike
  fallback?: McpOAuthFallbackEndpoints
}

export async function refreshMcpOAuthTokens(
  options: RefreshMcpOAuthOptions,
): Promise<{ tokens: McpOAuthTokens; discovery: McpOAuthDiscoveryResult }> {
  const runtime = options.runtime ?? {}
  const fetchFn = options.fetchFn ?? createMcpFetch(runtime)
  const fallback = options.fallback ?? options.storedEndpoints
  const discovery = await discoverMcpOAuth({
    serverUrl: options.serverUrl,
    runtime,
    fetchFn,
    ...(fallback ? { fallback } : {}),
  })
  const clientInformation: OAuthClientInformationMixed = {
    client_id: options.clientId,
    ...(options.clientSecret ? { client_secret: options.clientSecret } : {}),
  }
  try {
    const tokens = await refreshAuthorization(discovery.authorizationServerUrl, {
      metadata: discovery.metadata,
      clientInformation,
      refreshToken: options.refreshToken,
      resource: discovery.resource,
      fetchFn,
    })
    return { tokens: tokens as McpOAuthTokens, discovery }
  } catch (err) {
    throw mapTokenFailure(err, 'OAuth 令牌刷新失败，请重新授权')
  }
}

export interface RevokeMcpOAuthOptions {
  serverUrl: string
  tokens: Array<{ token: string; hint: 'access_token' | 'refresh_token' }>
  clientId: string
  clientSecret?: string
  storedEndpoints?: McpOAuthFallbackEndpoints
  runtime?: McpRuntimeOptions
  fetchFn?: FetchLike
  fallback?: McpOAuthFallbackEndpoints
}

export interface RevokeMcpOAuthResult {
  attempted: boolean
  ok: boolean
  skippedReason?: string
  errorCode?: string
}

/**
 * Best-effort RFC 7009 token revocation. Never throws; failures are reported back so the caller
 * can still complete local deletion and write an audit entry without tokens or response bodies.
 */
export async function revokeMcpOAuthTokens(
  options: RevokeMcpOAuthOptions,
): Promise<RevokeMcpOAuthResult> {
  if (options.tokens.length === 0) {
    return { attempted: false, ok: true, skippedReason: 'no_token' }
  }
  const runtime = options.runtime ?? {}
  const fetchFn = options.fetchFn ?? createMcpFetch(runtime)
  const fallback = options.fallback ?? options.storedEndpoints
  let discovery: McpOAuthDiscoveryResult
  try {
    discovery = await discoverMcpOAuth({
      serverUrl: options.serverUrl,
      runtime: { ...runtime, timeoutMs: Math.min(runtime.timeoutMs ?? 30_000, 5_000) },
      fetchFn,
      ...(fallback ? { fallback } : {}),
    })
  } catch (err) {
    const mapped = mapDiscoveryFailure(err)
    return {
      attempted: false,
      ok: false,
      skippedReason: 'discovery_failed',
      errorCode: mapped.code,
    }
  }
  const endpoint = discovery.revocationEndpoint
  if (!endpoint) {
    return { attempted: false, ok: true, skippedReason: 'no_revocation_endpoint' }
  }
  try {
    await assertOAuthEndpoint(endpoint, 'OAuth 撤销端点', runtime)
  } catch (err) {
    const mapped = mapDiscoveryFailure(err)
    return { attempted: true, ok: false, errorCode: mapped.code }
  }
  for (const item of options.tokens) {
    const params = new URLSearchParams({ token: item.token, token_type_hint: item.hint })
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    }
    if (options.clientSecret) {
      headers.authorization = `Basic ${Buffer.from(`${options.clientId}:${options.clientSecret}`).toString('base64')}`
    } else {
      params.set('client_id', options.clientId)
    }
    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers,
        body: params.toString(),
        signal: AbortSignal.timeout(Math.min(runtime.timeoutMs ?? 30_000, 5_000)),
      })
      await response.body?.cancel().catch(() => undefined)
      if (!response.ok) {
        return { attempted: true, ok: false, errorCode: 'REVOCATION_FAILED' }
      }
    } catch (err) {
      const mapped = mapDiscoveryFailure(err)
      return {
        attempted: true,
        ok: false,
        errorCode: mapped.code === 'VALIDATION_ERROR' ? 'VALIDATION_ERROR' : 'REVOCATION_FAILED',
      }
    }
  }
  return { attempted: true, ok: true }
}
