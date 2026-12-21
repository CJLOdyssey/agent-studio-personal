import { z } from 'zod'

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.string(),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
})
export type HealthResponse = z.infer<typeof healthResponseSchema>

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  request_id: z.string().optional(),
})
export type ApiError = z.infer<typeof apiErrorSchema>

export const SERVICE_NAME = 'agentstudio-api' as const
