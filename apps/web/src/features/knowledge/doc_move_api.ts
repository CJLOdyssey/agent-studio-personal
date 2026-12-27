import { apiRequest } from '../../auth_store'
import type { operations } from '../../api/api_types'
import type { KbDocument } from '../../api/endpoints'

export type DocMoveBody = operations['POST /documents/{id}/move']['body']
export type DocMoveResponse = operations['POST /documents/{id}/move']['response']

/**
 * 文档移动到另一个知识库。
 * 单独封装而不改 `api/endpoints.ts`：该文件处于已验收状态，本批按约定不触碰。
 */
export function moveDocument(id: string, body: DocMoveBody): Promise<DocMoveResponse> {
  return apiRequest<DocMoveResponse>(`/v1/documents/${encodeURIComponent(id)}/move`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** 移动成功后回写的目标归属，供调用方更新本地列表。 */
export type MovedDocument = KbDocument
