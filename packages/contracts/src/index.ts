import { z } from 'zod'

export const SERVICE_NAME = 'agentstudio-api' as const

export const dependencyCheckSchema = z.object({
  status: z.enum(['ok', 'error']),
  latencyMs: z.number().nonnegative(),
  error: z.string().optional(),
})
export type DependencyCheck = z.infer<typeof dependencyCheckSchema>

export const liveHealthSchema = z.object({ status: z.literal('ok') })
export type LiveHealth = z.infer<typeof liveHealthSchema>

export const readyHealthSchema = z.object({
  status: z.enum(['ok', 'error']),
  checks: z.object({
    postgres: dependencyCheckSchema,
    redis: dependencyCheckSchema,
    objectStorage: dependencyCheckSchema,
    kms: dependencyCheckSchema,
  }),
})
export type ReadyHealth = z.infer<typeof readyHealthSchema>

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  request_id: z.string().optional(),
})
export type ApiError = z.infer<typeof apiErrorSchema>

export * from './attachments.js'
export * from './prompt_context.js'
export * from './data_rights.js'
export * from './models.js'
export * from './kb.js'
export * from './resources.js'
export * from './scheduling.js'
export * from './sandbox.js'
