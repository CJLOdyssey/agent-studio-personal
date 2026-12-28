import type { PoolClient } from 'pg'

export interface ResourceVersionSnapshot {
  resourceId: string
  version: number
  name: string
  description: string | null
  content: string
}

/**
 * Appends an immutable prompt template version. Every write to resource_versions in runtime code
 * must go through this function so history stays append-only.
 */
export async function appendResourceVersion(
  client: PoolClient,
  userId: string,
  row: ResourceVersionSnapshot,
): Promise<void> {
  await client.query(
    `INSERT INTO resource_versions (user_id, resource_id, version, name, description, content)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [userId, row.resourceId, row.version, row.name, row.description, row.content],
  )
}
