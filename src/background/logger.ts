import type { LogCategory, LogEntry, LogLevel } from '../shared/types'
import { nowIso, uid } from '../shared/utils'

type LogSink = (entry: LogEntry) => void

const MAX_BUFFER = 500
const buffer: LogEntry[] = []
let sink: LogSink | null = null

function add(level: LogLevel, category: LogCategory, message: string, detail?: string, taskId?: string) {
  const entry: LogEntry = {
    logId: uid('log-'),
    level,
    category,
    taskId,
    message,
    detail,
    loggedAt: nowIso(),
  }
  buffer.push(entry)
  if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER)
  const line = `[${entry.loggedAt}] [${level}] [${category}] ${message}${detail ? ' | ' + detail : ''}`
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
  sink?.(entry)
}

// 批量推送服务器由上报模块（uploader）通过 setSink 接入
export const logger = {
  info: (category: LogCategory, message: string, detail?: string, taskId?: string) =>
    add('info', category, message, detail, taskId),
  warn: (category: LogCategory, message: string, detail?: string, taskId?: string) =>
    add('warn', category, message, detail, taskId),
  error: (category: LogCategory, message: string, detail?: string, taskId?: string) =>
    add('error', category, message, detail, taskId),
  recent: (n: number) => buffer.slice(-n),
  all: () => [...buffer],
  setSink: (fn: LogSink | null) => {
    sink = fn
  },
}
