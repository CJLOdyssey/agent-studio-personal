import pino from 'pino'
import type { DestinationStream, Logger, LoggerOptions } from 'pino'

export const REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.cookie',
  'authorization',
  'cookie',
  'apiKey',
  'api_key',
  'token',
  'access_token',
  'refresh_token',
  'password',
  'secret',
  '*.authorization',
  '*.cookie',
  '*.apiKey',
  '*.api_key',
  '*.token',
  '*.access_token',
  '*.refresh_token',
  '*.password',
  '*.secret',
]

export interface CreateLoggerOptions {
  service: string
  env: string
  level?: LoggerOptions['level']
  destination?: DestinationStream
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const { destination, ...rest } = options
  const pinoOptions: LoggerOptions = {
    level: rest.level ?? 'info',
    base: { service: rest.service, env: rest.env },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
  }
  return destination ? pino(pinoOptions, destination) : pino(pinoOptions)
}
