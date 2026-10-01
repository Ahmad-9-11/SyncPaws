/**
 * Minimal levelled logger for the main process. Kept dependency-free; verbosity
 * is controlled by `SYNCPAWS_LOG_LEVEL` (error | warn | info | debug).
 */
export type LogLevel = 'error' | 'warn' | 'info' | 'debug'

const ORDER: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 }

function currentLevel(): LogLevel {
  const raw = (process.env.SYNCPAWS_LOG_LEVEL ?? 'info').toLowerCase()
  return (['error', 'warn', 'info', 'debug'] as const).includes(raw as LogLevel)
    ? (raw as LogLevel)
    : 'info'
}

const threshold = ORDER[currentLevel()]

export interface Logger {
  error: (msg: string, ...args: unknown[]) => void
  warn: (msg: string, ...args: unknown[]) => void
  info: (msg: string, ...args: unknown[]) => void
  debug: (msg: string, ...args: unknown[]) => void
  /** Create a child logger that prefixes every line with `[scope]`. */
  scoped: (scope: string) => Logger
}

function make(prefix: string): Logger {
  const emit = (level: LogLevel, msg: string, args: unknown[]): void => {
    if (ORDER[level] > threshold) return
    const line = `${new Date().toISOString()} ${level.toUpperCase()} ${prefix}${msg}`
    // eslint-disable-next-line no-console
    const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log
    sink(line, ...args)
  }
  return {
    error: (msg, ...args) => emit('error', msg, args),
    warn: (msg, ...args) => emit('warn', msg, args),
    info: (msg, ...args) => emit('info', msg, args),
    debug: (msg, ...args) => emit('debug', msg, args),
    scoped: (scope) => make(`${prefix}[${scope}] `)
  }
}

export const logger: Logger = make('')
