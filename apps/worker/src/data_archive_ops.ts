import { createHash, randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { AUDIT_DEFAULT_RETENTION_DAYS, MAX_ARCHIVE_TOTAL_BYTES } from '@agentstudio/contracts'
import type { ObjectStorage } from '@agentstudio/platform'
import type { ExportArchiveInput, ParsedBackupArchive } from './backup_archive.js'

export class ArchiveOpError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ArchiveOpError'
  }
}

type Row = Record<string, unknown>

function iso(value: unknown): string | null {
  if (value === null || value === undefined) return null
  return new Date(value as string | Date).toISOString()
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function num(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : fallback
}

function bool(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function recordOrNull(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function clip(value: string, max: number): string {
  return value.slice(0, max)
}

function pickEnum<T extends string>(value: string, allowed: readonly T[], fallback: T): T {
  return (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

function uuidOrNull(value: unknown): string | null {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null
}

async function withUserContext<T>(
  pool: Pool,
  userId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId])
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw err
  } finally {
    client.release()
  }
}

function nextUniqueName(
  raw: string,
  maxLength: number,
  existingLower: Set<string>,
  minimum = 1,
): string {
  const chars = [...raw.trim()]
  const base = chars.slice(0, maxLength).join('') || '导入项'
  const candidates: string[] = []
  candidates.push(base)
  for (let index = 1; index <= 999; index += 1) {
    const suffix = index === 1 ? '（导入）' : `（导入 ${index}）`
    const suffixLen = [...suffix].length
    const prefix = [...base].slice(0, Math.max(minimum, maxLength - suffixLen)).join('')
    candidates.push(`${prefix}${suffix}`)
  }
  for (const candidate of candidates) {
    if (!existingLower.has(candidate.toLowerCase())) {
      existingLower.add(candidate.toLowerCase())
      return candidate
    }
  }
  const fallback = `${base.slice(0, Math.max(1, maxLength - 8))}${Date.now().toString(36)}`
  existingLower.add(fallback.toLowerCase())
  return fallback
}

const DEFAULT_SEARCH_CONFIG = {
  search_mode: 'mixed',
  embedding_weight: 0.5,
  using_rerank: false,
  rerank_model_id: null,
  rerank_candidate_num: 30,
  rerank_weight: 0.5,
  limit: 5000,
  similarity: 0,
  query_extension: false,
  query_extension_model_id: null,
  query_extension_prompt: null,
}

export async function collectExportSnapshot(input: {
  pool: Pool
  storage: ObjectStorage
  userId: string
  payload: Row
}): Promise<ExportArchiveInput> {
  const { pool, storage, userId, payload } = input
  const rawTypes = Array.isArray(payload.types)
    ? payload.types.filter((t) => typeof t === 'string')
    : ['user_data']
  const includeUser = rawTypes.includes('user_data')
  const includeOriginalFiles = payload.include_original_files === true
  const kbIds = Array.isArray(payload.knowledge_base_ids)
    ? payload.knowledge_base_ids.filter((id): id is string => uuidOrNull(id) !== null)
    : []

  const snapshot = await withUserContext(pool, userId, async (client) => {
    const userRes = await client.query<{
      status: string
      created_at: Date
      deletion_due_at: Date | null
      terms_version: string | null
      privacy_version: string | null
      ai_notice_version: string | null
    }>(
      `SELECT status, created_at, deletion_due_at, terms_version, privacy_version, ai_notice_version
       FROM users WHERE id = $1`,
      [userId],
    )
    const user = userRes.rows[0]
    if (!user || !['active', 'pending_deletion'].includes(user.status)) {
      throw new ArchiveOpError('EXPORT_ACCOUNT_STATE', '账号状态不允许导出')
    }
    const settingsRes = await client.query<Row>(
      `SELECT theme, global_instructions, memory_enabled, sensitive_filter_enabled,
              auto_cleanup_enabled, auto_cleanup_days, audit_retention_days
       FROM user_settings WHERE user_id = $1`,
      [userId],
    )
    const settings = settingsRes.rows[0]
      ? {
          theme: settingsRes.rows[0]!.theme,
          global_instructions: settingsRes.rows[0]!.global_instructions,
          memory_enabled: settingsRes.rows[0]!.memory_enabled,
          sensitive_filter_enabled: settingsRes.rows[0]!.sensitive_filter_enabled,
          auto_cleanup_enabled: settingsRes.rows[0]!.auto_cleanup_enabled,
          auto_cleanup_days: settingsRes.rows[0]!.auto_cleanup_days,
          audit_retention_days: settingsRes.rows[0]!.audit_retention_days,
        }
      : {
          theme: 'light',
          global_instructions: '',
          memory_enabled: true,
          sensitive_filter_enabled: true,
          auto_cleanup_enabled: false,
          auto_cleanup_days: 180,
          audit_retention_days: AUDIT_DEFAULT_RETENTION_DAYS,
        }
    const memRes = await client.query<{ id: string; content: string; created_at: Date }>(
      `SELECT id, content, created_at FROM assistant_memories
       WHERE user_id = $1 ORDER BY created_at DESC, id DESC`,
      [userId],
    )

    const projects: Row[] = []
    const todos: Row[] = []
    const scheduledTasks: Row[] = []
    const taskRuns: Row[] = []
    const artifacts: Row[] = []
    const agents: Row[] = []
    const resources: Row[] = []
    const kbFolders: Row[] = []
    const knowledgeBases: Row[] = []
    const kbDetails: NonNullable<ExportArchiveInput['kbDetails']> = []
    const conversations: NonNullable<ExportArchiveInput['conversations']> = []
    const originalFiles: NonNullable<ExportArchiveInput['originalFiles']> = []

    if (includeUser) {
      const projectRows = await client.query<Row>(
        `SELECT id, name, description, instructions, icon, tone, status, created_at, updated_at
         FROM projects WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,
        [userId],
      )
      const pmRows = await client.query<Row>(
        `SELECT project_id, content, created_at FROM project_memories
         WHERE user_id = $1 ORDER BY created_at ASC`,
        [userId],
      )
      const pfRows = await client.query<Row>(
        `SELECT project_id, name, ext, size_bytes, excerpt, readable, created_at
         FROM project_files WHERE user_id = $1 ORDER BY created_at ASC`,
        [userId],
      )
      const pkRows = await client.query<Row>(
        `SELECT project_id, kb_id FROM project_kbs WHERE user_id = $1`,
        [userId],
      )
      for (const p of projectRows.rows) {
        projects.push({
          id: p.id,
          name: p.name,
          description: p.description,
          instructions: p.instructions,
          icon: p.icon,
          tone: p.tone,
          status: p.status,
          created_at: iso(p.created_at),
          updated_at: iso(p.updated_at),
          memories: pmRows.rows
            .filter((m) => m.project_id === p.id)
            .map((m) => ({ content: m.content, created_at: iso(m.created_at) })),
          files: pfRows.rows
            .filter((f) => f.project_id === p.id)
            .map((f) => ({
              name: f.name,
              ext: f.ext,
              size_bytes: num(f.size_bytes),
              excerpt: f.excerpt,
              readable: f.readable,
              created_at: iso(f.created_at),
            })),
          kb_ids: pkRows.rows.filter((k) => k.project_id === p.id).map((k) => k.kb_id),
        })
      }

      const todoRows = await client.query<Row>(
        `SELECT id, project_id, title, notes, status, priority, due_date, repeat, repeat_of,
                linked_conversation_id, completed_at, created_at, updated_at
         FROM todos WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,
        [userId],
      )
      const subtaskRows = await client.query<Row>(
        `SELECT ts.todo_id, ts.title, ts.done, ts.position
         FROM todo_subtasks ts JOIN todos t ON t.id = ts.todo_id
         WHERE t.user_id = $1 ORDER BY ts.position ASC`,
        [userId],
      )
      for (const t of todoRows.rows) {
        todos.push({
          id: t.id,
          project_id: t.project_id,
          title: t.title,
          notes: t.notes,
          status: t.status,
          priority: t.priority,
          due_date: typeof t.due_date === 'string' ? t.due_date : iso(t.due_date),
          repeat: t.repeat,
          repeat_of: t.repeat_of,
          completed_at: iso(t.completed_at),
          created_at: iso(t.created_at),
          updated_at: iso(t.updated_at),
          subtasks: subtaskRows.rows
            .filter((s) => s.todo_id === t.id)
            .map((s) => ({ title: s.title, done: s.done, position: num(s.position) })),
        })
      }

      const taskRows = await client.query<Row>(
        `SELECT id, name, project_id, agent_id, schedule_kind, schedule_time,
                schedule_weekday, schedule_day, schedule_preset, timezone, prompt,
                status, paused_by_project_archive, next_run_at, last_run_at, last_run_status,
                created_at, updated_at
         FROM scheduled_tasks WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,
        [userId],
      )
      for (const t of taskRows.rows) {
        scheduledTasks.push({
          id: t.id,
          name: t.name,
          project_id: t.project_id,
          agent_id: t.agent_id,
          schedule_kind: t.schedule_kind,
          schedule_time: t.schedule_time,
          schedule_weekday: t.schedule_weekday,
          schedule_day: t.schedule_day,
          schedule_preset: t.schedule_preset,
          timezone: t.timezone,
          prompt: t.prompt,
          status: t.status,
          paused_by_project_archive: t.paused_by_project_archive,
          next_run_at: iso(t.next_run_at),
          last_run_at: iso(t.last_run_at),
          last_run_status: t.last_run_status,
          created_at: iso(t.created_at),
          updated_at: iso(t.updated_at),
        })
      }
      const runRows = await client.query<Row>(
        `SELECT task_id, status, trigger, attempt, idempotency_key, scheduled_for,
                queued_at, started_at, finished_at, duration_ms, error_code, error_message,
                summary, conversation_id, artifact_id, created_at
         FROM task_runs WHERE user_id = $1 ORDER BY created_at ASC`,
        [userId],
      )
      for (const r of runRows.rows) {
        taskRuns.push({
          task_id: r.task_id,
          status: r.status,
          trigger: r.trigger,
          attempt: r.attempt,
          idempotency_key: r.idempotency_key,
          scheduled_for: iso(r.scheduled_for),
          queued_at: iso(r.queued_at),
          started_at: iso(r.started_at),
          finished_at: iso(r.finished_at),
          duration_ms: r.duration_ms,
          error_code: r.error_code,
          error_message: r.error_message,
          summary: r.summary,
          conversation_id: r.conversation_id,
          artifact_id: r.artifact_id,
          created_at: iso(r.created_at),
        })
      }

      const artifactRows = await client.query<Row>(
        `SELECT id, project_id, source_conversation_id, source_todo_id, source_task_id,
                agent_id, agent_name_snapshot, name, type, revision, summary, content,
                created_at, updated_at
         FROM artifacts WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,
        [userId],
      )
      const versionRows = await client.query<Row>(
        `SELECT artifact_id, revision, content, summary, source, created_at
         FROM artifact_versions WHERE user_id = $1 ORDER BY revision ASC`,
        [userId],
      )
      for (const a of artifactRows.rows) {
        artifacts.push({
          id: a.id,
          project_id: a.project_id,
          source_conversation_id: a.source_conversation_id,
          source_todo_id: a.source_todo_id,
          source_task_id: a.source_task_id,
          agent_id: a.agent_id,
          agent_name_snapshot: a.agent_name_snapshot,
          name: a.name,
          type: a.type,
          revision: a.revision,
          summary: a.summary,
          content: a.content,
          created_at: iso(a.created_at),
          updated_at: iso(a.updated_at),
          versions: versionRows.rows
            .filter((v) => v.artifact_id === a.id)
            .map((v) => ({
              revision: v.revision,
              content: v.content,
              summary: v.summary,
              source: v.source,
              created_at: iso(v.created_at),
            })),
        })
      }

      const agentRows = await client.query<Row>(
        `SELECT a.id, a.name, a.description, a.icon, a.system_prompt, a.model_id,
                m.name AS model_name, a.model_params, a.history_turns, a.kb_ids,
                a.skill_ids, a.tool_ids, a.mcp_ids, a.prompt_id, a.created_at, a.updated_at
         FROM agents a LEFT JOIN models m ON m.id = a.model_id AND m.user_id = a.user_id
         WHERE a.user_id = $1 ORDER BY a.created_at ASC, a.id ASC`,
        [userId],
      )
      for (const a of agentRows.rows) {
        agents.push({
          id: a.id,
          name: a.name,
          description: a.description,
          icon: a.icon,
          system_prompt: a.system_prompt,
          model_name: a.model_name ?? null,
          model_params: a.model_params,
          history_turns: a.history_turns,
          kb_ids: a.kb_ids,
          skill_ids: a.skill_ids,
          tool_ids: a.tool_ids,
          mcp_ids: a.mcp_ids,
          prompt_id: a.prompt_id,
          created_at: iso(a.created_at),
          updated_at: iso(a.updated_at),
        })
      }

      const resourceRows = await client.query<Row>(
        `SELECT r.id, r.type, r.name, r.description, r.content, r.status,
                r.created_at, r.updated_at,
                t.kind::text AS tool_kind, t.source_type::text AS tool_source_type,
                t.source_url AS tool_source_url, t.base_url AS tool_base_url,
                t.openapi_schema AS tool_openapi_schema,
                t.builtin_adapter AS tool_builtin_adapter,
                t.auth_type::text AS tool_auth_type,
                t.auth_location::text AS tool_auth_location,
                t.auth_key_name AS tool_auth_key_name,
                t.tool_definitions AS tool_definitions,
                m.transport::text AS mcp_transport, m.endpoint_url AS mcp_endpoint_url,
                m.auth_type::text AS mcp_auth_type,
                m.auth_location::text AS mcp_auth_location,
                m.auth_key_name AS mcp_auth_key_name,
                m.oauth_client_id AS mcp_oauth_client_id,
                m.oauth_scopes AS mcp_oauth_scopes,
                m.tools_cache AS mcp_tools_cache
         FROM resources r
         LEFT JOIN tools t ON t.resource_id = r.id
         LEFT JOIN mcp_servers m ON m.resource_id = r.id
         WHERE r.user_id = $1
         ORDER BY r.created_at ASC, r.id ASC`,
        [userId],
      )
      for (const r of resourceRows.rows) {
        const exported: Row = {
          id: r.id,
          type: r.type,
          name: r.name,
          description: r.description,
          content: r.type === 'skill' || r.type === 'prompt' ? r.content : null,
          status: r.status,
          created_at: iso(r.created_at),
          updated_at: iso(r.updated_at),
        }
        if (r.type === 'tool' && r.tool_kind) {
          exported.tool = {
            kind: r.tool_kind,
            source_type: r.tool_source_type,
            source_url: r.tool_source_url,
            base_url: r.tool_base_url,
            openapi_schema: r.tool_openapi_schema,
            builtin_adapter: r.tool_builtin_adapter,
            auth_type: r.tool_auth_type,
            auth_location: r.tool_auth_location,
            auth_key_name: r.tool_auth_key_name,
            tool_definitions: Array.isArray(r.tool_definitions) ? r.tool_definitions : [],
          }
        }
        if (r.type === 'mcp' && r.mcp_transport) {
          exported.mcp = {
            transport: r.mcp_transport,
            endpoint_url: r.mcp_endpoint_url,
            auth_type: r.mcp_auth_type,
            auth_location: r.mcp_auth_location,
            auth_key_name: r.mcp_auth_key_name,
            oauth_client_id: r.mcp_oauth_client_id,
            oauth_scopes: r.mcp_oauth_scopes,
            tools: Array.isArray(r.mcp_tools_cache) ? r.mcp_tools_cache : [],
          }
        }
        resources.push(exported)
      }

      const convRows = await client.query<Row>(
        `SELECT id, project_id, agent_id, agent_name_snapshot, model_name_snapshot,
                task_id, source_todo_id, kb_ids, title, status, last_message_at,
                created_at, updated_at
         FROM conversations WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,
        [userId],
      )
      const msgRows = await client.query<Row>(
        `SELECT id, conversation_id, role, content, status, finish_reason,
                model_name_snapshot, agent_name_snapshot, attachments, citations, run_steps,
                input_tokens, output_tokens, usage_estimated, attempt, created_at, updated_at
         FROM messages WHERE user_id = $1 ORDER BY created_at ASC, id ASC`,
        [userId],
      )
      const citationRows = await client.query<Row>(
        `SELECT message_id, ref_index, kb_id, kb_name, doc_id, doc_name, chunk_id,
                chunk_seq, score, excerpt, created_at
         FROM message_citations WHERE user_id = $1 ORDER BY ref_index ASC`,
        [userId],
      )
      const toolCallRows = await client.query<Row>(
        `SELECT conversation_id, message_id, tool_name, status, duration_ms,
                arguments_hash, created_at
         FROM tool_calls WHERE user_id = $1 AND conversation_id IS NOT NULL
         ORDER BY created_at ASC`,
        [userId],
      )
      for (const c of convRows.rows) {
        conversations.push({
          id: str(c.id),
          conversation: {
            id: c.id,
            project_id: c.project_id,
            agent_id: c.agent_id,
            agent_name_snapshot: c.agent_name_snapshot,
            model_name_snapshot: c.model_name_snapshot,
            task_id: c.task_id,
            source_todo_id: c.source_todo_id,
            kb_ids: c.kb_ids,
            title: c.title,
            status: c.status === 'replying' ? 'idle' : c.status,
            last_message_at: iso(c.last_message_at),
            created_at: iso(c.created_at),
            updated_at: iso(c.updated_at),
          },
          messages: msgRows.rows
            .filter((m) => m.conversation_id === c.id)
            .map((m) => ({
              id: m.id,
              role: m.role,
              content: m.content,
              status: m.status === 'streaming' ? 'stopped' : m.status,
              finish_reason: m.finish_reason,
              model_name_snapshot: m.model_name_snapshot,
              agent_name_snapshot: m.agent_name_snapshot,
              attachments: m.attachments,
              citations: m.citations,
              run_steps: m.run_steps,
              input_tokens: m.input_tokens,
              output_tokens: m.output_tokens,
              usage_estimated: m.usage_estimated,
              attempt: m.attempt,
              created_at: iso(m.created_at),
              updated_at: iso(m.updated_at),
              citation_rows: citationRows.rows
                .filter((cr) => cr.message_id === m.id)
                .map((cr) => ({
                  ref_index: cr.ref_index,
                  kb_id: cr.kb_id,
                  kb_name: cr.kb_name,
                  doc_id: cr.doc_id,
                  doc_name: cr.doc_name,
                  chunk_id: cr.chunk_id,
                  chunk_seq: cr.chunk_seq,
                  score: cr.score,
                  excerpt: cr.excerpt,
                  created_at: iso(cr.created_at),
                })),
            })),
          tool_calls: toolCallRows.rows
            .filter((tc) => tc.conversation_id === c.id)
            .map((tc) => ({
              message_id: tc.message_id,
              tool_name: tc.tool_name,
              status: tc.status,
              duration_ms: tc.duration_ms,
              arguments_hash: tc.arguments_hash,
              created_at: iso(tc.created_at),
            })),
        })
      }
    }

    const folderRes = await client.query<Row>(
      `SELECT id, name, description, created_at, updated_at FROM kb_folders
       WHERE user_id = $1 ORDER BY created_at ASC`,
      [userId],
    )
    kbFolders.push(
      ...folderRes.rows.map((f) => ({
        id: f.id,
        name: f.name,
        description: f.description,
        created_at: iso(f.created_at),
        updated_at: iso(f.updated_at),
      })),
    )
    const kbRes = await client.query<Row>(
      `SELECT kb.id, kb.folder_id, kb.name, kb.description, kb.status, kb.search_config,
              kb.created_at, kb.updated_at,
              em.name AS embedding_model_name, am.name AS agent_model_name,
              vm.name AS vlm_model_name
       FROM knowledge_bases kb
       LEFT JOIN models em ON em.id = kb.embedding_model_id AND em.user_id = kb.user_id
       LEFT JOIN models am ON am.id = kb.agent_model_id AND am.user_id = kb.user_id
       LEFT JOIN models vm ON vm.id = kb.vlm_model_id AND vm.user_id = kb.user_id
       WHERE kb.user_id = $1
       ORDER BY kb.created_at ASC, kb.id ASC`,
      [userId],
    )
    let originalBytes = 0
    for (const kb of kbRes.rows) {
      if (kbIds.length > 0 && !kbIds.includes(str(kb.id))) continue
      knowledgeBases.push({
        id: kb.id,
        folder_id: kb.folder_id,
        name: kb.name,
        description: kb.description,
        status: 'ready',
        embedding_model_name: kb.embedding_model_name ?? null,
        agent_model_name: kb.agent_model_name ?? null,
        vlm_model_name: kb.vlm_model_name ?? null,
        search_config: kb.search_config,
        created_at: iso(kb.created_at),
        updated_at: iso(kb.updated_at),
      })
      const docRes = await client.query<Row>(
        `SELECT d.id, d.name, d.source_type, d.size_bytes, d.enabled, d.chunk_mode,
                d.chunk_size, d.chunk_overlap, d.created_at, d.updated_at,
                f.object_key, f.original_name, f.ext, f.mime, f.status AS file_status
         FROM kb_documents d
         LEFT JOIN files f ON f.id = d.file_id AND f.user_id = d.user_id
         WHERE d.user_id = $1 AND d.kb_id = $2
         ORDER BY d.created_at ASC, d.id ASC`,
        [userId, kb.id],
      )
      const chunkRes = await client.query<Row>(
        `SELECT document_id, generation, seq, content, token_count, enabled, metadata, created_at
         FROM kb_chunks WHERE user_id = $1 AND kb_id = $2
         ORDER BY document_id ASC, seq ASC`,
        [userId, kb.id],
      )
      const documents: Row[] = []
      for (const d of docRes.rows) {
        let originalEntry: string | null = null
        if (includeOriginalFiles && typeof d.object_key === 'string' && d.file_status === 'ready') {
          const ext = str(d.ext, '')
            .replace(/[^a-z0-9.]/gi, '')
            .toLowerCase()
          const safeExt = ext.startsWith('.') ? ext.slice(0, 16) : ext ? `.${ext}`.slice(0, 16) : ''
          const name = `knowledge_bases/${str(kb.id)}/files/${str(d.id)}${safeExt}`
          const body = await storage.getBytes(str(d.object_key))
          originalBytes += body.length
          if (originalBytes > MAX_ARCHIVE_TOTAL_BYTES) {
            throw new ArchiveOpError(
              'EXPORT_ORIGINAL_TOO_LARGE',
              '包含原始文件后超过 200 MB，请取消勾选“包含原始文件”或按知识库单独导出',
            )
          }
          originalFiles.push({ name, body })
          originalEntry = name
        }
        documents.push({
          id: d.id,
          name: d.name,
          source_type: d.source_type,
          size_bytes: num(d.size_bytes),
          enabled: d.enabled,
          chunk_mode: d.chunk_mode,
          chunk_size: d.chunk_size,
          chunk_overlap: d.chunk_overlap,
          created_at: iso(d.created_at),
          updated_at: iso(d.updated_at),
          original_file_entry: originalEntry,
          original_ext: str(d.ext, ''),
          original_mime: str(d.mime, 'text/markdown'),
          chunks: chunkRes.rows
            .filter((c) => c.document_id === d.id)
            .map((c) => ({
              generation: c.generation,
              seq: c.seq,
              content: c.content,
              token_count: c.token_count,
              enabled: c.enabled,
              metadata: c.metadata,
              created_at: iso(c.created_at),
            })),
        })
      }
      kbDetails.push({
        id: str(kb.id),
        knowledge_base: {
          id: kb.id,
          name: kb.name,
          description: kb.description,
          embedding_model_name: kb.embedding_model_name ?? null,
        },
        documents,
      })
    }

    return {
      account: user,
      memories: memRes.rows,
      settings,
      projects,
      todos,
      scheduledTasks,
      taskRuns,
      artifacts,
      agents,
      resources,
      kbFolders,
      knowledgeBases,
      kbDetails,
      conversations,
      originalFiles,
    }
  })

  const exportedAt = new Date()
  return {
    exportedAt,
    account: {
      status: snapshot.account.status as 'active' | 'pending_deletion',
      created_at: new Date(snapshot.account.created_at).toISOString(),
      deletion_due_at: snapshot.account.deletion_due_at
        ? new Date(snapshot.account.deletion_due_at).toISOString()
        : null,
      terms_version: snapshot.account.terms_version,
      privacy_version: snapshot.account.privacy_version,
      ai_notice_version: snapshot.account.ai_notice_version,
    },
    memories: snapshot.memories.map((memory) => ({
      id: memory.id,
      content: memory.content,
      created_at: new Date(memory.created_at).toISOString(),
    })),
    settings: snapshot.settings,
    ...(includeUser
      ? {
          projects: snapshot.projects,
          todos: snapshot.todos,
          scheduledTasks: snapshot.scheduledTasks,
          taskRuns: snapshot.taskRuns,
          artifacts: snapshot.artifacts,
          agents: snapshot.agents,
          resources: snapshot.resources,
        }
      : { memories: [] }),
    knowledgeBases: snapshot.knowledgeBases,
    kbFolders: snapshot.kbFolders,
    kbDetails: snapshot.kbDetails,
    ...(includeUser ? { conversations: snapshot.conversations } : {}),
    ...(includeOriginalFiles ? { originalFiles: snapshot.originalFiles } : {}),
  }
}

function validDate(value: unknown): string | null {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) return null
  return new Date(value).toISOString()
}

function validDateOnly(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  return value
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

export interface ImportSummary {
  bundle_id: string
  duplicate_bundle: boolean
  imported_counts: Record<string, number>
  skipped_duplicates: number
  skipped: Record<string, number>
  warnings: string[]
  imported_at: string
  notes: string[]
}

export async function applyBackupImport(input: {
  pool: Pool
  storage: ObjectStorage
  userId: string
  jobId: string
  fileId: string
  archive: ParsedBackupArchive
}): Promise<ImportSummary> {
  const { pool, storage, userId, jobId, fileId, archive } = input
  const uploadedKeys: string[] = []
  try {
    const summary = await withUserContext(pool, userId, async (client) => {
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId])
      const imported: Record<string, number> = {
        memories: 0,
        projects: 0,
        project_memories: 0,
        todos: 0,
        todo_subtasks: 0,
        scheduled_tasks: 0,
        task_runs: 0,
        artifacts: 0,
        artifact_versions: 0,
        resources: 0,
        agents: 0,
        knowledge_bases: 0,
        kb_documents: 0,
        conversations: 0,
        messages: 0,
        message_citations: 0,
      }
      const add = (key: string, count = 1): void => {
        imported[key] = (imported[key] ?? 0) + count
      }
      const skipped: Record<string, number> = {}
      const warnings: string[] = []
      const notes: string[] = []
      const bumpSkip = (key: string, count = 1): void => {
        skipped[key] = (skipped[key] ?? 0) + count
      }

      const prior = await client.query(
        `SELECT 1 FROM audit_logs
         WHERE user_id = $1 AND action = 'import_completed'
           AND metadata->>'bundle_id' = $2
         LIMIT 1`,
        [userId, archive.manifest.bundle_id],
      )
      const duplicateBundle = (prior.rowCount ?? 0) > 0
      if (duplicateBundle) {
        warnings.push('duplicate_bundle')
        notes.push('该备份包此前已导入过；本次仍按新增对象导入，不覆盖现有数据')
      }

      // memories (dedupe by exact content, preserve the 20-item limit)
      const existingMem = await client.query<{ content: string }>(
        'SELECT content FROM assistant_memories WHERE user_id = $1',
        [userId],
      )
      const seenMem = new Set(existingMem.rows.map((row) => row.content))
      const newMemories: string[] = []
      let skippedDuplicates = 0
      for (const memory of archive.memories) {
        if (seenMem.has(memory.content)) {
          skippedDuplicates += 1
          continue
        }
        seenMem.add(memory.content)
        newMemories.push(memory.content)
      }
      if (existingMem.rows.length + newMemories.length > 20) {
        throw new ArchiveOpError('IMPORT_MEMORY_LIMIT', '导入后长期记忆将超过 20 条上限')
      }
      for (const content of newMemories) {
        await client.query('INSERT INTO assistant_memories (user_id, content) VALUES ($1, $2)', [
          userId,
          content,
        ])
      }
      imported.memories = newMemories.length

      // folders
      const folderMap = new Map<string, string>()
      const existingFolders = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM kb_folders WHERE user_id = $1',
        [userId],
      )
      const folderNames = new Set(existingFolders.rows.map((r) => r.name.trim().toLowerCase()))
      for (const folder of archive.kbFolders) {
        const oldId = uuidOrNull(folder.id)
        if (!oldId) continue
        const rawName = str(folder.name, '导入文件夹').slice(0, 100)
        const name = nextUniqueName(rawName, 100, folderNames, 1)
        const res = await client.query<{ id: string }>(
          `INSERT INTO kb_folders (user_id, name, description)
           VALUES ($1, $2, $3) RETURNING id`,
          [
            userId,
            name,
            typeof folder.description === 'string' ? folder.description.slice(0, 200) : null,
          ],
        )
        folderMap.set(oldId, res.rows[0]!.id)
        imported['kb_folders'] = (imported['kb_folders'] ?? 0) + 1
      }

      // resources first so agents can map prompt/skill ids
      const resourceMap = new Map<string, string>()
      const existingResources = await client.query<{ type: string; name: string }>(
        'SELECT type, name FROM resources WHERE user_id = $1',
        [userId],
      )
      const resourceNames = new Set(
        existingResources.rows.map((r) => `${r.type}:${r.name.trim().toLowerCase()}`),
      )
      const typeToImportName: Array<[string, string]> = []
      for (const r of archive.resources) {
        const type = str(r.type)
        if (!['skill', 'prompt', 'tool', 'mcp'].includes(type)) {
          bumpSkip('resources')
          continue
        }
        const rawName = str(r.name, '导入资源').slice(0, 30)
        const lowered = sameResourceName(rawName, resourceNames, type)
        const content =
          type === 'skill' || type === 'prompt' ? str(r.content, null as unknown as string) : null
        if ((type === 'skill' || type === 'prompt') && !content) {
          bumpSkip('resources')
          continue
        }
        const toolConfig = recordOrNull(r.tool)
        const mcpConfig = recordOrNull(r.mcp)
        if (type === 'mcp' && (!mcpConfig || !str(mcpConfig.endpoint_url, ''))) {
          bumpSkip('resources')
          continue
        }
        const status =
          type === 'mcp'
            ? 'enabled'
            : type === 'tool'
              ? 'disabled'
              : str(r.status, 'enabled') === 'enabled'
                ? 'enabled'
                : 'disabled'
        if (type === 'tool' || type === 'mcp') {
          typeToImportName.push([type, lowered])
        }
        const res = await client.query<{ id: string }>(
          `INSERT INTO resources (user_id, type, name, description, content, status)
           VALUES ($1, $2::resource_type, $3, $4, $5, $6::resource_status)
           RETURNING id`,
          [
            userId,
            type,
            lowered,
            typeof r.description === 'string' ? r.description.slice(0, 200) : null,
            type === 'skill' || type === 'prompt' ? content : null,
            status,
          ],
        )
        const newResourceId = res.rows[0]!.id
        if (type === 'tool' && toolConfig) {
          const kind = pickEnum(
            str(toolConfig.kind, 'custom'),
            ['builtin', 'sandbox', 'http_api', 'custom'] as const,
            'custom',
          )
          const sourceType = pickEnum(
            str(toolConfig.source_type, 'manual'),
            ['template', 'openapi_url', 'openapi_paste', 'manual'] as const,
            'manual',
          )
          const authType = pickEnum(
            str(toolConfig.auth_type, 'none'),
            ['none', 'api_key', 'bearer'] as const,
            'none',
          )
          const authLocation =
            toolConfig.auth_location === 'header' || toolConfig.auth_location === 'query'
              ? toolConfig.auth_location
              : null
          const openapiSchema = recordOrNull(toolConfig.openapi_schema)
          const definitions = Array.isArray(toolConfig.tool_definitions)
            ? toolConfig.tool_definitions.filter((item) => recordOrNull(item) !== null)
            : []
          await client.query(
            `INSERT INTO tools
               (resource_id, user_id, kind, source_type, source_url, base_url, openapi_schema,
                builtin_adapter, auth_type, auth_location, auth_key_name, tool_definitions,
                last_test_status)
             VALUES ($1, $2, $3::tool_kind, $4::tool_source_type, $5, $6, $7::jsonb,
                     $8, $9::tool_auth_type, $10::auth_location, $11, $12::jsonb, 'untested')`,
            [
              newResourceId,
              userId,
              kind,
              sourceType,
              clip(str(toolConfig.source_url, ''), 2048) || null,
              clip(str(toolConfig.base_url, ''), 2048) || null,
              openapiSchema === null ? null : JSON.stringify(openapiSchema),
              clip(str(toolConfig.builtin_adapter, ''), 40) || null,
              authType,
              authLocation,
              clip(str(toolConfig.auth_key_name, ''), 100) || null,
              JSON.stringify(definitions),
            ],
          )
        }
        if (type === 'mcp' && mcpConfig) {
          const transport = pickEnum(
            str(mcpConfig.transport, 'streamable_http'),
            ['streamable_http', 'sse'] as const,
            'streamable_http',
          )
          const mcpAuthType = pickEnum(
            str(mcpConfig.auth_type, 'none'),
            ['none', 'api_key', 'oauth2'] as const,
            'none',
          )
          const mcpAuthLocation =
            mcpConfig.auth_location === 'header' || mcpConfig.auth_location === 'query'
              ? mcpConfig.auth_location
              : null
          const cachedTools = Array.isArray(mcpConfig.tools)
            ? mcpConfig.tools.filter((item) => recordOrNull(item) !== null)
            : []
          await client.query(
            `INSERT INTO mcp_servers
               (resource_id, user_id, transport, endpoint_url, auth_type, auth_location,
                auth_key_name, oauth_client_id, oauth_scopes, oauth_status, connection_status,
                tools_cache)
             VALUES ($1, $2, $3::mcp_transport, $4, $5::mcp_auth_type, $6::auth_location,
                     $7, $8, $9, $10::oauth_status, 'pending', $11::jsonb)`,
            [
              newResourceId,
              userId,
              transport,
              clip(str(mcpConfig.endpoint_url, ''), 2048),
              mcpAuthType,
              mcpAuthLocation,
              clip(str(mcpConfig.auth_key_name, ''), 100) || null,
              clip(str(mcpConfig.oauth_client_id, ''), 200) || null,
              clip(str(mcpConfig.oauth_scopes, ''), 500) || null,
              mcpAuthType === 'oauth2' ? 'pending' : 'not_required',
              JSON.stringify(cachedTools),
            ],
          )
        }
        const oldId = uuidOrNull(r.id)
        if (oldId) resourceMap.set(oldId, newResourceId)
        imported.resources = (imported.resources ?? 0) + 1
      }
      if (typeToImportName.length > 0) {
        notes.push(
          '工具已导入为停用状态且不含凭据；MCP 已重置为待连接状态且不含 OAuth 凭据，需重新配置/授权后再使用',
        )
      }

      // knowledge bases (real re-ingest through existing kb_ingest pipeline)
      const kbMap = new Map<string, string>()
      const modelRes = await client.query<{ id: string; name: string; type: string }>(
        'SELECT id, name, type FROM models WHERE user_id = $1',
        [userId],
      )
      const embeddingModels = modelRes.rows.filter((m) => m.type === 'embedding')
      const existingKbs = await client.query<{ name: string }>(
        'SELECT name FROM knowledge_bases WHERE user_id = $1',
        [userId],
      )
      const kbNames = new Set(existingKbs.rows.map((r) => r.name.trim().toLowerCase()))
      const folderIds = new Set(
        (
          await client.query<{ id: string }>('SELECT id FROM kb_folders WHERE user_id = $1', [
            userId,
          ])
        ).rows.map((r) => r.id),
      )

      for (const kb of archive.knowledgeBases) {
        const oldKbId = uuidOrNull(kb.id)
        if (!oldKbId) {
          bumpSkip('knowledge_bases')
          continue
        }
        const modelName = str(kb.embedding_model_name, '').toLowerCase()
        const embeddingModel =
          embeddingModels.find((m) => m.name.toLowerCase() === modelName) ?? null
        if (!embeddingModel) {
          bumpSkip('knowledge_bases')
          warnings.push('knowledge_base_skipped_embedding_model_unavailable')
          continue
        }
        const rawName = str(kb.name, '导入知识库').slice(0, 30)
        const name = nextUniqueName(rawName, 30, kbNames, 1)
        const folderOld = uuidOrNull(kb.folder_id)
        const mappedFolder = folderOld ? (folderMap.get(folderOld) ?? null) : null
        const folderId = mappedFolder && folderIds.has(mappedFolder) ? mappedFolder : null
        const insertedKb = await client.query<{ id: string }>(
          `INSERT INTO knowledge_bases
             (user_id, folder_id, name, description, embedding_model_id, status, search_config)
           VALUES ($1, $2, $3, $4, $5, 'ready', $6::jsonb)
           RETURNING id`,
          [
            userId,
            folderId,
            name,
            typeof kb.description === 'string' ? kb.description.slice(0, 200) : null,
            embeddingModel.id,
            JSON.stringify(DEFAULT_SEARCH_CONFIG),
          ],
        )
        const newKbId = insertedKb.rows[0]!.id
        kbMap.set(oldKbId, newKbId)
        add('knowledge_bases')
        const detail = archive.kbDetails.get(oldKbId)
        if (!detail) continue
        const existingDocNames = new Set<string>()
        for (const doc of detail.documents) {
          const rawDocName = str(doc.name, '导入文档').slice(0, 80)
          let docExt =
            str(doc.original_ext, '')
              .replace(/[^a-z0-9]/gi, '')
              .toLowerCase()
              .slice(0, 16) || 'md'
          let mime = str(doc.original_mime, 'text/markdown').slice(0, 100) || 'text/markdown'
          let body: Buffer | null = null
          const originalEntry =
            typeof doc.original_file_entry === 'string' ? doc.original_file_entry : null
          if (originalEntry && archive.originalFiles.has(originalEntry)) {
            body = archive.originalFiles.get(originalEntry)!
          } else {
            const chunks = Array.isArray(doc.chunks) ? doc.chunks : []
            const text = chunks
              .map((c) => (c && typeof c === 'object' ? str((c as Row).content, '') : ''))
              .filter(Boolean)
              .join('\n\n')
            if (text) {
              body = Buffer.from(text, 'utf8')
              docExt = 'md'
              mime = 'text/markdown'
            }
          }
          if (!body || body.length === 0) {
            bumpSkip('kb_documents')
            continue
          }
          const docName = nextUniqueName(rawDocName, 80, existingDocNames, 1)
          const newFileId = randomUUID()
          const objectKey = `${userId}/kb/${newFileId}`
          await storage.putBytes(objectKey, body, mime)
          uploadedKeys.push(objectKey)
          await client.query(
            `INSERT INTO files
               (id, user_id, purpose, status, object_key, original_name, ext, mime, size_bytes, sha256)
             VALUES ($1, $2, 'kb_document', 'ready', $3, $4, $5, $6, $7, $8)`,
            [
              newFileId,
              userId,
              objectKey,
              `${docName}.${docExt}`.slice(0, 255),
              docExt,
              mime,
              body.length,
              sha256Hex(body),
            ],
          )
          const chunkMode =
            doc.chunk_mode === 'custom' &&
            Number.isInteger(doc.chunk_size) &&
            Number.isInteger(doc.chunk_overlap) &&
            num(doc.chunk_size) >= 200 &&
            num(doc.chunk_size) <= 4000 &&
            num(doc.chunk_overlap) >= 0 &&
            num(doc.chunk_overlap) <= Math.min(500, Math.floor(num(doc.chunk_size) / 2))
              ? 'custom'
              : doc.chunk_mode === 'qa'
                ? 'qa'
                : 'auto'
          const insertedDoc = await client.query<{ id: string }>(
            `INSERT INTO kb_documents
               (user_id, kb_id, file_id, name, source_type, size_bytes, status, enabled,
                chunk_mode, chunk_size, chunk_overlap)
             VALUES ($1, $2, $3, $4, 'backup_import', $5, 'pending', $6, $7::document_chunk_mode, $8, $9)
             RETURNING id`,
            [
              userId,
              newKbId,
              newFileId,
              docName,
              body.length,
              bool(doc.enabled, true),
              chunkMode,
              chunkMode === 'custom' ? num(doc.chunk_size) : null,
              chunkMode === 'custom' ? num(doc.chunk_overlap) : null,
            ],
          )
          const newDocId = insertedDoc.rows[0]!.id
          const jobRes = await client.query<{ id: string }>(
            `INSERT INTO async_jobs (user_id, type, status, payload, max_attempts)
             VALUES ($1, 'kb_ingest', 'queued', $2::jsonb, 3)
             RETURNING id`,
            [
              userId,
              JSON.stringify({
                document_id: newDocId,
                kb_id: newKbId,
                idempotency_key: `import:${oldKbId}:${str(doc.id, newDocId)}`,
                request_hash: sha256Hex(`import:${oldKbId}:${str(doc.id, newDocId)}`),
              }),
            ],
          )
          await client.query(
            `INSERT INTO outbox (aggregate_type, aggregate_id, event_type, payload)
             VALUES ('kb_document', $1, 'kb.document.ingest', $2::jsonb)`,
            [
              newDocId,
              JSON.stringify({ job_id: jobRes.rows[0]!.id, document_id: newDocId, kb_id: newKbId }),
            ],
          )
          add('kb_documents')
        }
      }

      // projects
      const projectMap = new Map<string, string>()
      const existingProjects = await client.query<{ name: string }>(
        'SELECT name FROM projects WHERE user_id = $1',
        [userId],
      )
      const projectNames = new Set(existingProjects.rows.map((r) => r.name.trim().toLowerCase()))
      for (const p of archive.projects) {
        const oldId = uuidOrNull(p.id)
        if (!oldId) {
          bumpSkip('projects')
          continue
        }
        const name = nextUniqueName(str(p.name, '导入项目').slice(0, 30), 30, projectNames, 1)
        const tone = ['blue', 'green', 'amber', 'purple'].includes(str(p.tone))
          ? str(p.tone)
          : 'blue'
        const rawIcon = str(p.icon, '📁').trim()
        const icon = rawIcon ? [...rawIcon].slice(0, 20).join('') : '📁'
        const isArchived = str(p.status) === 'archived'
        const res = await client.query<{ id: string }>(
          `INSERT INTO projects
             (user_id, name, description, instructions, icon, tone, status, archived_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7::project_status, CASE WHEN $7 = 'archived' THEN now() ELSE NULL END)
           RETURNING id`,
          [
            userId,
            name,
            typeof p.description === 'string' ? p.description.slice(0, 80) : null,
            typeof p.instructions === 'string' ? p.instructions.slice(0, 1000) : null,
            icon,
            tone,
            isArchived ? 'archived' : 'active',
          ],
        )
        const newProjectId = res.rows[0]!.id
        projectMap.set(oldId, newProjectId)
        add('projects')
        if (Array.isArray(p.memories)) {
          for (const memory of p.memories) {
            const content =
              memory && typeof memory === 'object' ? str((memory as Row).content, '').trim() : ''
            if ([...content].length < 3 || [...content].length > 160) {
              bumpSkip('project_memories')
              continue
            }
            await client.query(
              `INSERT INTO project_memories (user_id, project_id, content) VALUES ($1, $2, $3)`,
              [userId, newProjectId, content],
            )
            add('project_memories')
          }
        }
        if (Array.isArray(p.files)) {
          bumpSkip('project_files', p.files.length)
          if (p.files.length > 0) warnings.push('project_files_excluded')
        }
        if (Array.isArray(p.kb_ids)) {
          for (const oldKb of p.kb_ids) {
            const mapped = uuidOrNull(oldKb) ? kbMap.get(oldKb as string) : undefined
            if (!mapped) continue
            await client.query(
              `INSERT INTO project_kbs (project_id, kb_id, user_id) VALUES ($1, $2, $3)
               ON CONFLICT DO NOTHING`,
              [newProjectId, mapped, userId],
            )
          }
        }
      }

      // agents
      const agentMap = new Map<string, string>()
      const existingAgents = await client.query<{ name: string }>(
        'SELECT name FROM agents WHERE user_id = $1',
        [userId],
      )
      const agentNames = new Set(existingAgents.rows.map((r) => r.name.trim().toLowerCase()))
      for (const a of archive.agents) {
        const oldId = uuidOrNull(a.id)
        if (!oldId) {
          bumpSkip('agents')
          continue
        }
        const rawName = str(a.name, '导入智能体')
          .replace(/["'<>`]/g, '')
          .slice(0, 30)
        const name = nextUniqueName(rawName || '导入智能体', 30, agentNames, 1)
        const mapIds = (value: unknown, map: Map<string, string>, max: number): string[] =>
          (Array.isArray(value) ? value : [])
            .map((v) => (uuidOrNull(v) ? map.get(v as string) : undefined))
            .filter((v): v is string => Boolean(v))
            .slice(0, max)
        const modelName = str(a.model_name, '').toLowerCase()
        const matchedModel = modelName
          ? modelRes.rows.find((m) => m.name.toLowerCase() === modelName)
          : undefined
        const promptOld = uuidOrNull(a.prompt_id)
        const promptId = promptOld ? (resourceMap.get(promptOld) ?? null) : null
        const res = await client.query<{ id: string }>(
          `INSERT INTO agents
             (user_id, name, description, icon, system_prompt, model_id, model_params,
              history_turns, kb_ids, skill_ids, tool_ids, mcp_ids, prompt_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::uuid[], $10::uuid[], $11::uuid[], $12::uuid[], $13)
           RETURNING id`,
          [
            userId,
            name,
            typeof a.description === 'string' ? a.description.slice(0, 200) : null,
            typeof a.icon === 'string' ? [...a.icon].slice(0, 20).join('') : null,
            typeof a.system_prompt === 'string' ? a.system_prompt.slice(0, 8000) : '',
            matchedModel?.id ?? null,
            JSON.stringify(
              a.model_params && typeof a.model_params === 'object' ? a.model_params : {},
            ),
            Math.max(0, Math.min(50, num(a.history_turns, 6))),
            mapIds(a.kb_ids, kbMap, 10),
            mapIds(a.skill_ids, resourceMap, 20),
            mapIds(a.tool_ids, resourceMap, 20),
            mapIds(a.mcp_ids, resourceMap, 10),
            promptId,
          ],
        )
        agentMap.set(oldId, res.rows[0]!.id)
        add('agents')
        if (a.model_name && !matchedModel) warnings.push('agent_model_unmatched')
      }

      // todos
      const todoMap = new Map<string, string>()
      const repeatPairs: Array<{ newId: string; oldRepeat: string }> = []
      for (const t of archive.todos) {
        const oldId = uuidOrNull(t.id)
        if (!oldId) {
          bumpSkip('todos')
          continue
        }
        const rawTitle = str(t.title, '导入待办').trim().slice(0, 80) || '导入待办'
        const status = ['todo', 'doing', 'done'].includes(str(t.status)) ? str(t.status) : 'todo'
        const priority = ['high', 'medium', 'low'].includes(str(t.priority))
          ? str(t.priority)
          : 'medium'
        const repeat = ['none', 'daily', 'weekly', 'monthly'].includes(str(t.repeat))
          ? str(t.repeat)
          : 'none'
        const projectOld = uuidOrNull(t.project_id)
        const completedAt =
          status === 'done' ? (validDate(t.completed_at) ?? new Date().toISOString()) : null
        const res = await client.query<{ id: string }>(
          `INSERT INTO todos
             (user_id, project_id, title, notes, status, priority, due_date, repeat, completed_at)
           VALUES ($1, $2, $3, $4, $5::todo_status, $6::todo_priority, $7::date, $8::todo_repeat, $9)
           RETURNING id`,
          [
            userId,
            projectOld ? (projectMap.get(projectOld) ?? null) : null,
            rawTitle,
            typeof t.notes === 'string' ? t.notes.slice(0, 1000) : null,
            status,
            priority,
            validDateOnly(t.due_date),
            repeat,
            completedAt,
          ],
        )
        const newId = res.rows[0]!.id
        todoMap.set(oldId, newId)
        add('todos')
        if (repeat !== 'none' && uuidOrNull(t.repeat_of)) {
          repeatPairs.push({ newId, oldRepeat: t.repeat_of as string })
        }
        if (Array.isArray(t.subtasks)) {
          let position = 0
          for (const s of t.subtasks) {
            if (position >= 20) break
            const title =
              s && typeof s === 'object'
                ? str((s as Row).title, '')
                    .trim()
                    .slice(0, 80)
                : ''
            if (!title) continue
            await client.query(
              `INSERT INTO todo_subtasks (todo_id, title, done, position) VALUES ($1, $2, $3, $4)`,
              [newId, title, bool((s as Row).done), position],
            )
            position += 1
            add('todo_subtasks')
          }
        }
      }
      for (const pair of repeatPairs) {
        const mapped = todoMap.get(pair.oldRepeat)
        if (!mapped) continue
        await client
          .query('UPDATE todos SET repeat_of = $2 WHERE id = $1 AND user_id = $3', [
            pair.newId,
            mapped,
            userId,
          ])
          .catch(() => undefined)
      }

      // scheduled tasks (imported paused to avoid unexpected automatic runs)
      const taskMap = new Map<string, string>()
      const existingTasks = await client.query<{ name: string }>(
        'SELECT name FROM scheduled_tasks WHERE user_id = $1',
        [userId],
      )
      const taskNames = new Set(existingTasks.rows.map((r) => r.name.trim().toLowerCase()))
      for (const task of archive.scheduledTasks) {
        const oldId = uuidOrNull(task.id)
        if (!oldId) {
          bumpSkip('scheduled_tasks')
          continue
        }
        const kind = str(task.schedule_kind, 'daily')
        if (!['daily', 'weekdays', 'weekly', 'monthly'].includes(kind)) {
          bumpSkip('scheduled_tasks')
          continue
        }
        const time = str(task.schedule_time, '09:00')
        if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) {
          bumpSkip('scheduled_tasks')
          continue
        }
        const weekday =
          kind === 'weekly' ? Math.max(1, Math.min(7, num(task.schedule_weekday, 1))) : null
        const day = kind === 'monthly' ? Math.max(1, Math.min(28, num(task.schedule_day, 1))) : null
        const presetRaw = str(task.schedule_preset, 'custom')
        const preset = [
          'daily_0830',
          'weekdays_0900',
          'weekly_mon_0900',
          'weekly_fri_1700',
          'monthly_1_0900',
          'custom',
          'custom_recovered',
        ].includes(presetRaw)
          ? presetRaw
          : 'custom'
        const name = nextUniqueName(str(task.name, '导入任务').slice(0, 30), 30, taskNames, 1)
        const prompt = str(task.prompt, '').trim().slice(0, 1200) || '导入的定时任务'
        const projectOld = uuidOrNull(task.project_id)
        const agentOld = uuidOrNull(task.agent_id)
        const res = await client.query<{ id: string }>(
          `INSERT INTO scheduled_tasks
             (user_id, name, project_id, agent_id, schedule_kind, schedule_time, schedule_weekday,
              schedule_day, schedule_preset, timezone, prompt, status, paused_by_project_archive,
              next_run_at, last_run_at, last_run_status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'Asia/Shanghai', $10, 'paused', false,
                   NULL, $11, $12)
           RETURNING id`,
          [
            userId,
            name,
            projectOld ? (projectMap.get(projectOld) ?? null) : null,
            agentOld ? (agentMap.get(agentOld) ?? null) : null,
            kind,
            time,
            weekday,
            day,
            preset,
            prompt,
            validDate(task.last_run_at),
            ['succeeded', 'failed'].includes(str(task.last_run_status))
              ? str(task.last_run_status)
              : null,
          ],
        )
        taskMap.set(oldId, res.rows[0]!.id)
        add('scheduled_tasks')
      }
      if (archive.scheduledTasks.length > 0) {
        notes.push('定时任务已导入为暂停状态，确认配置后可手动启用')
      }
      const runLinks: Array<{
        newRunId: string
        oldConv: string | null
        oldArtifact: string | null
      }> = []
      const runKeySeen = new Map<string, number>()
      for (const run of archive.taskRuns) {
        const oldTask = uuidOrNull(run.task_id)
        const newTask = oldTask ? taskMap.get(oldTask) : undefined
        if (!newTask) {
          bumpSkip('task_runs')
          continue
        }
        const rawStatus = str(run.status, 'succeeded')
        const status = ['succeeded', 'failed', 'canceled'].includes(rawStatus)
          ? rawStatus
          : 'canceled'
        const trigger = ['schedule', 'manual', 'retry'].includes(str(run.trigger))
          ? str(run.trigger)
          : 'manual'
        const baseKey = str(run.idempotency_key, randomUUID()).slice(0, 100)
        const seen = runKeySeen.get(`${newTask}:${baseKey}`) ?? 0
        runKeySeen.set(`${newTask}:${baseKey}`, seen + 1)
        const key = seen === 0 ? baseKey : `${baseKey}:imp${seen + 1}`.slice(0, 120)
        const res = await client.query<{ id: string }>(
          `INSERT INTO task_runs
             (user_id, task_id, status, trigger, attempt, idempotency_key, scheduled_for,
              queued_at, started_at, finished_at, duration_ms, error_code, error_message,
              summary, created_at)
           VALUES ($1, $2, $3::task_run_status, $4::task_run_trigger, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
           RETURNING id`,
          [
            userId,
            newTask,
            status,
            trigger,
            Math.max(1, Math.min(100, num(run.attempt, 1))),
            key,
            validDate(run.scheduled_for),
            validDate(run.queued_at) ?? new Date().toISOString(),
            validDate(run.started_at),
            validDate(run.finished_at),
            typeof run.duration_ms === 'number' ? Math.max(0, run.duration_ms) : null,
            typeof run.error_code === 'string' ? run.error_code.slice(0, 40) : null,
            typeof run.error_message === 'string' ? run.error_message.slice(0, 300) : null,
            typeof run.summary === 'string' ? run.summary.slice(0, 300) : null,
            validDate(run.created_at) ?? new Date().toISOString(),
          ],
        )
        runLinks.push({
          newRunId: res.rows[0]!.id,
          oldConv: uuidOrNull(run.conversation_id),
          oldArtifact: uuidOrNull(run.artifact_id),
        })
        add('task_runs')
      }

      // conversations + messages + citations (tool_calls are not restored)
      const convMap = new Map<string, string>()
      for (const [oldConvId, detail] of archive.conversations.entries()) {
        const conv = detail.conversation
        const cOld = uuidOrNull(conv.id) ?? (uuidOrNull(oldConvId) ? oldConvId : null)
        if (!cOld) {
          bumpSkip('conversations')
          continue
        }
        const title = str(conv.title, '导入对话').trim().slice(0, 60) || '导入对话'
        const projectOld = uuidOrNull(conv.project_id)
        const agentOld = uuidOrNull(conv.agent_id)
        const taskOld = uuidOrNull(conv.task_id)
        const todoOld = uuidOrNull(conv.source_todo_id)
        const mappedKbs = (Array.isArray(conv.kb_ids) ? conv.kb_ids : [])
          .map((v) => (uuidOrNull(v) ? kbMap.get(v as string) : undefined))
          .filter((v): v is string => Boolean(v))
          .slice(0, 10)
        const statusRaw = str(conv.status, 'replied')
        const status = ['idle', 'replied', 'failed'].includes(statusRaw) ? statusRaw : 'idle'
        const insertedConv = await client.query<{ id: string }>(
          `INSERT INTO conversations
             (user_id, project_id, agent_id, agent_name_snapshot, model_name_snapshot,
              task_id, source_todo_id, kb_ids, title, status, last_message_at, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::uuid[], $9, $10::conversation_status, $11, $12, $13)
           RETURNING id`,
          [
            userId,
            projectOld ? (projectMap.get(projectOld) ?? null) : null,
            agentOld ? (agentMap.get(agentOld) ?? null) : null,
            typeof conv.agent_name_snapshot === 'string'
              ? conv.agent_name_snapshot.slice(0, 30)
              : null,
            typeof conv.model_name_snapshot === 'string'
              ? conv.model_name_snapshot.slice(0, 100)
              : null,
            taskOld ? (taskMap.get(taskOld) ?? null) : null,
            todoOld ? (todoMap.get(todoOld) ?? null) : null,
            mappedKbs,
            title,
            status,
            validDate(conv.last_message_at),
            validDate(conv.created_at) ?? new Date().toISOString(),
            validDate(conv.updated_at) ?? new Date().toISOString(),
          ],
        )
        const newConvId = insertedConv.rows[0]!.id
        convMap.set(cOld, newConvId)
        add('conversations')
        for (const msg of detail.messages) {
          const role = str(msg.role) === 'user' ? 'user' : 'assistant'
          const msgStatusRaw = str(msg.status, 'complete')
          const msgStatus = ['complete', 'stopped', 'failed'].includes(msgStatusRaw)
            ? msgStatusRaw
            : 'complete'
          const finishRaw = str(msg.finish_reason, '')
          const finish = ['stop', 'stopped', 'length', 'error'].includes(finishRaw)
            ? finishRaw
            : null
          const insertedMsg = await client.query<{ id: string }>(
            `INSERT INTO messages
               (user_id, conversation_id, role, content, status, finish_reason,
                model_name_snapshot, agent_name_snapshot, attachments, citations, run_steps,
                input_tokens, output_tokens, usage_estimated, attempt, created_at, updated_at)
             VALUES ($1, $2, $3::message_role, $4, $5::message_status, $6::message_finish_reason,
                     $7, $8, $9::jsonb, $10::jsonb, $11::jsonb, $12, $13, $14, $15, $16, $17)
             RETURNING id`,
            [
              userId,
              newConvId,
              role,
              str(msg.content, '').slice(0, 200000),
              msgStatus,
              finish,
              typeof msg.model_name_snapshot === 'string'
                ? msg.model_name_snapshot.slice(0, 100)
                : null,
              typeof msg.agent_name_snapshot === 'string'
                ? msg.agent_name_snapshot.slice(0, 30)
                : null,
              JSON.stringify(Array.isArray(msg.attachments) ? msg.attachments : []),
              JSON.stringify([]),
              JSON.stringify(Array.isArray(msg.run_steps) ? msg.run_steps : []),
              typeof msg.input_tokens === 'number' ? Math.max(0, msg.input_tokens) : null,
              typeof msg.output_tokens === 'number' ? Math.max(0, msg.output_tokens) : null,
              bool(msg.usage_estimated),
              Math.max(1, Math.min(10, num(msg.attempt, 1))),
              validDate(msg.created_at) ?? new Date().toISOString(),
              validDate(msg.updated_at) ?? new Date().toISOString(),
            ],
          )
          const newMsgId = insertedMsg.rows[0]!.id
          add('messages')
          for (const cr of Array.isArray(msg.citation_rows) ? msg.citation_rows : []) {
            const row = cr as Row
            const refIndex = num(row.ref_index, 0)
            const excerpt = str(row.excerpt, '')
            const score = num(row.score, 0)
            if (refIndex < 1 || refIndex > 20 || !excerpt) {
              bumpSkip('message_citations')
              continue
            }
            const kbOld = uuidOrNull(row.kb_id)
            await client.query(
              `INSERT INTO message_citations
                 (user_id, message_id, ref_index, kb_id, kb_name, doc_id, doc_name, chunk_id,
                  chunk_seq, score, excerpt, created_at)
               VALUES ($1, $2, $3, $4, $5, NULL, $6, NULL, $7, $8, $9, $10)
               ON CONFLICT (message_id, ref_index) DO NOTHING`,
              [
                userId,
                newMsgId,
                refIndex,
                kbOld ? (kbMap.get(kbOld) ?? null) : null,
                str(row.kb_name, '知识库').slice(0, 200) || '知识库',
                str(row.doc_name, '文档').slice(0, 400) || '文档',
                Math.max(1, num(row.chunk_seq, 1)),
                Math.max(0, Math.min(1, score)),
                excerpt.slice(0, 500),
                validDate(row.created_at) ?? new Date().toISOString(),
              ],
            )
            add('message_citations')
          }
        }
      }
      if (archive.conversations.size > 0) {
        notes.push('工具调用记录以脱敏摘要导出，导入时不恢复执行记录与外部连接状态')
      }

      // artifacts + versions
      const artifactMap = new Map<string, string>()
      const existingArtifacts = await client.query<{ name: string }>(
        'SELECT name FROM artifacts WHERE user_id = $1',
        [userId],
      )
      const artifactNames = new Set(existingArtifacts.rows.map((r) => r.name.trim().toLowerCase()))
      for (const a of archive.artifacts) {
        const oldId = uuidOrNull(a.id)
        if (!oldId) {
          bumpSkip('artifacts')
          continue
        }
        const name = nextUniqueName(str(a.name, '导入成果').slice(0, 60), 60, artifactNames, 1)
        const content = str(a.content, '').slice(0, 200000)
        const projectOld = uuidOrNull(a.project_id)
        const convOld = uuidOrNull(a.source_conversation_id)
        const todoOld = uuidOrNull(a.source_todo_id)
        const taskOld = uuidOrNull(a.source_task_id)
        const agentOld = uuidOrNull(a.agent_id)
        const res = await client.query<{ id: string }>(
          `INSERT INTO artifacts
             (user_id, project_id, source_conversation_id, source_todo_id, source_task_id,
              agent_id, agent_name_snapshot, name, type, revision, summary, content)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'markdown', 1, $9, $10)
           RETURNING id`,
          [
            userId,
            projectOld ? (projectMap.get(projectOld) ?? null) : null,
            convOld ? (convMap.get(convOld) ?? null) : null,
            todoOld ? (todoMap.get(todoOld) ?? null) : null,
            taskOld ? (taskMap.get(taskOld) ?? null) : null,
            agentOld ? (agentMap.get(agentOld) ?? null) : null,
            typeof a.agent_name_snapshot === 'string' ? a.agent_name_snapshot.slice(0, 30) : null,
            name,
            typeof a.summary === 'string' ? a.summary.slice(0, 200) : null,
            content,
          ],
        )
        const newArtifactId = res.rows[0]!.id
        artifactMap.set(oldId, newArtifactId)
        add('artifacts')
        const versions = Array.isArray(a.versions) ? a.versions : []
        const seenRev = new Set<number>()
        for (const v of versions) {
          const row = v as Row
          const revision = num(row.revision, 0)
          if (revision < 1 || seenRev.has(revision)) continue
          seenRev.add(revision)
          const sourceRaw = str(row.source, 'create')
          const source = ['create', 'edit', 'restore', 'import'].includes(sourceRaw)
            ? sourceRaw
            : 'import'
          await client.query(
            `INSERT INTO artifact_versions
               (artifact_id, user_id, revision, content, summary, source, created_at)
             VALUES ($1, $2, $3, $4, $5, $6::artifact_version_source, $7)`,
            [
              newArtifactId,
              userId,
              revision,
              str(row.content, '').slice(0, 200000),
              typeof row.summary === 'string' ? row.summary.slice(0, 200) : null,
              source,
              validDate(row.created_at) ?? new Date().toISOString(),
            ],
          )
          add('artifact_versions')
        }
        await client.query('UPDATE artifacts SET revision = $2 WHERE id = $1', [
          newArtifactId,
          Math.max(1, seenRev.size),
        ])
      }

      // task run links to imported conversations/artifacts
      for (const link of runLinks) {
        const convId = link.oldConv ? (convMap.get(link.oldConv) ?? null) : null
        const artifactId = link.oldArtifact ? (artifactMap.get(link.oldArtifact) ?? null) : null
        if (convId || artifactId) {
          await client.query(
            'UPDATE task_runs SET conversation_id = $2, artifact_id = $3 WHERE id = $1 AND user_id = $4',
            [link.newRunId, convId, artifactId, userId],
          )
        }
      }

      const importedAt = new Date()
      const summary: ImportSummary = {
        bundle_id: archive.manifest.bundle_id,
        duplicate_bundle: duplicateBundle,
        imported_counts: imported,
        skipped_duplicates: skippedDuplicates,
        skipped,
        warnings: [...new Set(warnings)],
        imported_at: importedAt.toISOString(),
        notes: [
          ...new Set(notes),
          '不导入供应商/模型密钥、工具/MCP 凭据、审计日志、用量账本、通知与账号设置',
        ],
      }
      const updated = await client.query(
        `UPDATE async_jobs
         SET status = 'succeeded', progress = 100, result = $2::jsonb,
             error_code = NULL, error_message = NULL, finished_at = now(), updated_at = now()
         WHERE id = $1 AND user_id = $3 AND status = 'running'`,
        [jobId, JSON.stringify(summary), userId],
      )
      if (updated.rowCount !== 1) throw new Error('import job state changed before completion')
      await client.query(
        `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
         VALUES ($1, '账号', 'import_completed', $2, 'success', $3, $4::jsonb)`,
        [
          userId,
          fileId,
          `job:${jobId}`.slice(0, 64),
          JSON.stringify({
            job_type: 'backup_import',
            bundle_id: archive.manifest.bundle_id,
            duplicate_bundle: duplicateBundle,
            imported_counts: imported,
            skipped_duplicates: skippedDuplicates,
            skipped,
          }),
        ],
      )
      return summary
    })
    return summary
  } catch (err) {
    for (const key of uploadedKeys) {
      await storage.deleteObject(key).catch(() => undefined)
    }
    throw err
  }
}

function sameResourceName(rawName: string, seen: Set<string>, type: string): string {
  const lower = new Set<string>()
  for (const entry of seen) {
    if (entry.startsWith(`${type}:`)) lower.add(entry.slice(type.length + 1))
  }
  const name = nextUniqueName(rawName, 30, lower, 1)
  for (const entry of lower) seen.add(`${type}:${entry}`)
  return name
}

export interface ClearSummary {
  job_id: string
  completed_at: string
  deleted_counts: Record<string, number>
  queued_object_deletions: number
  retained: string[]
}

export async function clearBusinessData(input: {
  pool: Pool
  userId: string
  jobId: string
}): Promise<ClearSummary> {
  const { pool, userId, jobId } = input
  return withUserContext(pool, userId, async (client) => {
    const userRes = await client.query<{ status: string }>(
      'SELECT status FROM users WHERE id = $1 FOR UPDATE',
      [userId],
    )
    const user = userRes.rows[0]
    if (!user || user.status !== 'active') {
      throw new ArchiveOpError('DATA_CLEAR_ACCOUNT_STATE', '账号状态不允许清空业务数据')
    }
    const deleted: Record<string, number> = {}
    const del = async (
      table: string,
      sql = `DELETE FROM ${table} WHERE user_id = $1`,
    ): Promise<void> => {
      const res = await client.query(sql, [userId])
      deleted[table] = res.rowCount ?? 0
    }

    // queue object cleanup before deleting file metadata
    const fileRows = await client.query<{ id: string; object_key: string }>(
      'SELECT id, object_key FROM files WHERE user_id = $1',
      [userId],
    )
    let queuedObjects = 0
    for (const file of fileRows.rows) {
      await client.query(
        `INSERT INTO cleanup_jobs (user_id, resource_type, resource_id, object_key, status, attempt, next_run_at)
         VALUES ($1, 'file', $2, $3, 'pending', 0, now())`,
        [userId, file.id, file.object_key],
      )
      queuedObjects += 1
    }

    const docIdsRes = await client.query<{ id: string }>(
      'SELECT id FROM kb_documents WHERE user_id = $1',
      [userId],
    )
    const docIds = docIdsRes.rows.map((r) => r.id)
    if (docIds.length > 0) {
      const outboxDel = await client.query(
        `DELETE FROM outbox WHERE aggregate_type = 'kb_document' AND aggregate_id = ANY($1::uuid[])`,
        [docIds],
      )
      deleted.outbox = outboxDel.rowCount ?? 0
    } else {
      deleted.outbox = 0
    }

    for (const table of [
      'message_citations',
      'tool_calls',
      'messages',
      'kb_test_history',
      'kb_document_staging',
      'project_kbs',
      'kb_chunks',
      'kb_documents',
      'knowledge_bases',
      'kb_folders',
      'project_files',
      'project_memories',
      'todo_subtasks',
      'task_runs',
      'artifact_versions',
      'artifacts',
      'scheduled_tasks',
      'conversations',
      'todos',
      'agents',
      'resources',
      'projects',
      'assistant_memories',
      'notifications',
      'usage_events',
      'usage_monthly_budget_counters',
      'request_idempotency',
      'files',
    ]) {
      if (table === 'todo_subtasks') {
        const res = await client.query(
          `DELETE FROM todo_subtasks ts USING todos t
           WHERE ts.todo_id = t.id AND t.user_id = $1`,
          [userId],
        )
        deleted.todo_subtasks = res.rowCount ?? 0
        continue
      }
      await del(table)
    }

    const jobsDel = await client.query('DELETE FROM async_jobs WHERE user_id = $1 AND id <> $2', [
      userId,
      jobId,
    ])
    deleted.async_jobs = jobsDel.rowCount ?? 0

    const nowRes = await client.query<{ now: Date }>('SELECT now() AS now')
    const completedAt = nowRes.rows[0]!.now
    const retained = [
      'users',
      'user_settings',
      'providers',
      'models',
      'auth_sessions',
      'audit_logs',
      'cleanup_jobs',
    ]
    const result: ClearSummary = {
      job_id: jobId,
      completed_at: new Date(completedAt).toISOString(),
      deleted_counts: deleted,
      queued_object_deletions: queuedObjects,
      retained,
    }
    const updated = await client.query(
      `UPDATE async_jobs
       SET status = 'succeeded', progress = 100, result = $2::jsonb,
           error_code = NULL, error_message = NULL, finished_at = $3, updated_at = now()
       WHERE id = $1 AND user_id = $4 AND status = 'running'`,
      [jobId, JSON.stringify(result), completedAt, userId],
    )
    if (updated.rowCount !== 1) throw new Error('data clear job state changed before completion')
    await client.query(
      `INSERT INTO audit_logs (user_id, category, action, target, result, request_id, metadata)
       VALUES ($1, '账号', 'data_cleared', NULL, 'success', $2, $3::jsonb)`,
      [
        userId,
        `data_clear:${jobId}`.slice(0, 64),
        JSON.stringify({
          job_type: 'data_clear',
          job_id: jobId,
          deleted_counts: deleted,
          queued_object_deletions: queuedObjects,
          retained,
        }),
      ],
    )
    return result
  })
}
