import { ALARMS } from '../shared/constants'
import type { CaptureRecord, GlobalSettings, LogEntry } from '../shared/types'
import { uid } from '../shared/utils'
import { STORES, dbAll, dbDelete, dbPut } from './db'
import { logger } from './logger'
import { loadSettings } from './storage'

// 上报层：数据/日志攒批（batchSize 条或 batchIntervalSec 秒）、
// 失败指数退避（5s→10s→30s→60s→300s 封顶持续重试）、
// IndexedDB 本地队列持久化（重启后补传）、Excel 等二进制文件 multipart 上传。
// 服务端约定：{code:0} 视为成功；三个端点见 ServerConfig。

interface FileUpload {
  fileId: string
  taskId: string
  taskName: string
  siteKey: string
  pageUrl: string
  apiUrl: string
  fileName: string
  contentType: string
  /** base64 内容 */
  data: string
  capturedAt: string
}

export interface CaptureEnqueue {
  taskId: string
  taskName: string
  siteKey: string
  pageUrl: string
  apiUrl: string
  method: string
  statusCode: number
  responseBody: string
  responseType: 'json' | 'text' | 'blob'
  contentType?: string
  requestBody?: string
  ruleName?: string
  ruleCode?: string
  capturedAt: string
}

const dataQueue: CaptureRecord[] = []
const logQueue: LogEntry[] = []
const fileQueue: FileUpload[] = []

const RETRY_BACKOFF_SEC = [5, 10, 30, 60, 300]
let dataAttempt = 0
let logAttempt = 0
let fileAttempt = 0
let flushing = false
let settingsCache: GlobalSettings | null = null
let logUploadLevel: 'all' | 'task-alerts' | 'alerts' = 'all'

function shouldUploadLog(entry: LogEntry): boolean {
  if (logUploadLevel === 'alerts') return entry.level === 'warn' || entry.level === 'error'
  if (logUploadLevel === 'task-alerts') {
    return entry.level === 'warn' || entry.level === 'error' || entry.category === 'task'
  }
  return true
}

export async function init() {
  logger.setSink((entry) => {
    if (entry.category === 'upload') return // 上报日志自身不再上报，避免循环
    if (!shouldUploadLog(entry)) return
    void enqueueLog(entry)
  })
  const [storedData, storedLogs, storedFiles] = await Promise.all([
    dbAll<CaptureRecord>(STORES.CAPTURES),
    dbAll<LogEntry>(STORES.LOGS),
    dbAll<FileUpload>(STORES.FILES),
  ])
  dataQueue.push(...storedData)
  logQueue.push(...storedLogs)
  fileQueue.push(...storedFiles)
  if (storedData.length || storedLogs.length || storedFiles.length) {
    logger.info(
      'upload',
      `恢复本地待传队列`,
      `data=${storedData.length} logs=${storedLogs.length} files=${storedFiles.length}`,
    )
  }
  void chrome.alarms.create(ALARMS.UPLOAD_FLUSH, { periodInMinutes: 0.5 })
  void flushAll()
}

export function refreshSettings(settings?: GlobalSettings) {
  settingsCache = settings ?? null
  if (settings) logUploadLevel = settings.logUploadLevel ?? 'all'
}

async function ensureSettings(): Promise<GlobalSettings> {
  if (!settingsCache) settingsCache = await loadSettings()
  logUploadLevel = settingsCache.logUploadLevel ?? 'all'
  return settingsCache
}

export async function enqueueCapture(c: CaptureEnqueue) {
  const settings = await ensureSettings()
  if (c.responseType === 'blob') {
    const file: FileUpload = {
      fileId: uid('file-'),
      taskId: c.taskId,
      taskName: c.taskName,
      siteKey: c.siteKey,
      pageUrl: c.pageUrl,
      apiUrl: c.apiUrl,
      fileName: fileNameFrom(c.apiUrl, c.contentType ?? ''),
      contentType: c.contentType ?? 'application/octet-stream',
      data: c.responseBody,
      capturedAt: c.capturedAt,
    }
    fileQueue.push(file)
    void dbPut(STORES.FILES, file)
    void flushAll()
    return
  }
  const maxSize = settings.server.maxBodySize || 2 * 1024 * 1024
  const truncate = (s: string | undefined) =>
    s && s.length > maxSize ? s.slice(0, maxSize) : s
  const record: CaptureRecord = {
    recordId: uid('rec-'),
    taskId: c.taskId,
    taskName: c.taskName,
    siteKey: c.siteKey,
    pageUrl: c.pageUrl,
    apiUrl: c.apiUrl,
    method: c.method,
    statusCode: c.statusCode,
    responseBody: truncate(c.responseBody) ?? '',
    responseType: c.responseType,
    requestBody: truncate(c.requestBody),
    ruleName: c.ruleName,
    ruleCode: c.ruleCode,
    capturedAt: c.capturedAt,
  }
  dataQueue.push(record)
  void dbPut(STORES.CAPTURES, record)
  if (dataQueue.length >= settings.batchSize) void flushAll()
}

async function enqueueLog(entry: LogEntry) {
  const settings = await ensureSettings()
  logQueue.push(entry)
  void dbPut(STORES.LOGS, entry)
  if (logQueue.length >= settings.batchSize) void flushAll()
}

export async function flushAll() {
  if (flushing) return
  flushing = true
  try {
    const settings = await ensureSettings()
    await flushData(settings)
    await flushLogs(settings)
    await flushFiles(settings)
  } catch (e) {
    logger.error('upload', '上报流程异常', String(e))
  } finally {
    flushing = false
  }
}

async function flushData(settings: GlobalSettings) {
  while (dataQueue.length) {
    if (!settings.server.baseUrl) return
    const oldest = Date.parse(dataQueue[0].capturedAt)
    const batchReady =
      dataQueue.length >= settings.batchSize ||
      (Number.isFinite(oldest) && Date.now() - oldest >= settings.batchIntervalSec * 1000)
    if (!batchReady) return
    const batch = dataQueue.splice(0, Math.min(dataQueue.length, settings.batchSize))
    try {
      await postJson(
        settings.server.dataEndpoint,
        { clientId: settings.clientId, records: batch },
        settings,
      )
      for (const r of batch) void dbDelete(STORES.CAPTURES, r.recordId)
      dataAttempt = 0
      logger.info('upload', `数据上报成功 ${batch.length} 条`)
    } catch (e) {
      dataQueue.unshift(...batch)
      scheduleRetry(dataAttempt++, '数据', e)
      return
    }
  }
}

async function flushLogs(settings: GlobalSettings) {
  while (logQueue.length) {
    if (!settings.server.baseUrl) return
    const oldest = Date.parse(logQueue[0].loggedAt)
    const batchReady =
      logQueue.length >= settings.batchSize ||
      (Number.isFinite(oldest) && Date.now() - oldest >= settings.batchIntervalSec * 1000)
    if (!batchReady) return
    const batch = logQueue.splice(0, Math.min(logQueue.length, settings.batchSize))
    try {
      await postJson(
        settings.server.logsEndpoint,
        { clientId: settings.clientId, logs: batch },
        settings,
      )
      for (const l of batch) void dbDelete(STORES.LOGS, l.logId)
      logAttempt = 0
      logger.info('upload', `日志上报成功 ${batch.length} 条`)
    } catch (e) {
      logQueue.unshift(...batch)
      scheduleRetry(logAttempt++, '日志', e)
      return
    }
  }
}

async function flushFiles(settings: GlobalSettings) {
  while (fileQueue.length) {
    if (!settings.server.baseUrl) return
    const item = fileQueue[0]
    try {
      const form = new FormData()
      form.append('file', new Blob([base64ToBytes(item.data)], { type: item.contentType }), item.fileName)
      form.append('clientId', settings.clientId)
      form.append('taskId', item.taskId)
      form.append('taskName', item.taskName)
      form.append('siteKey', item.siteKey)
      form.append('pageUrl', item.pageUrl)
      form.append('fileName', item.fileName)
      form.append('capturedAt', item.capturedAt)
      await postForm(settings.server.filesEndpoint, form, settings)
      fileQueue.shift()
      void dbDelete(STORES.FILES, item.fileId)
      fileAttempt = 0
      logger.info('upload', `文件上传成功: ${item.fileName}`, `${item.data.length}字符(base64)`)
    } catch (e) {
      scheduleRetry(fileAttempt++, `文件 ${item.fileName}`, e)
      return
    }
  }
}

function scheduleRetry(attempt: number, label: string, error: unknown) {
  const delay = RETRY_BACKOFF_SEC[Math.min(attempt, RETRY_BACKOFF_SEC.length - 1)]
  logger.warn('upload', `${label}上报失败，${delay}s 后重试`, String(error))
  void chrome.alarms.create(ALARMS.UPLOAD_RETRY, { when: Date.now() + delay * 1000 })
}

async function postJson(endpoint: string, body: unknown, settings: GlobalSettings) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), settings.server.timeoutMs)
  try {
    const resp = await fetch(settings.server.baseUrl + endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.server.token}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    await assertOk(resp)
  } finally {
    clearTimeout(timer)
  }
}

async function postForm(endpoint: string, form: FormData, settings: GlobalSettings) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), settings.server.timeoutMs * 3)
  try {
    const resp = await fetch(settings.server.baseUrl + endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${settings.server.token}` },
      body: form,
      signal: controller.signal,
    })
    await assertOk(resp)
  } finally {
    clearTimeout(timer)
  }
}

async function assertOk(resp: Response) {
  const text = await resp.text()
  let code: number | undefined
  let message = ''
  try {
    const json = JSON.parse(text) as { code?: number; message?: string }
    code = json.code
    message = json.message ?? ''
  } catch {
    // 非 JSON 响应按 HTTP 状态判断
  }
  if (!resp.ok || (code !== undefined && code !== 0)) {
    throw new Error(`HTTP ${resp.status} ${message || text.slice(0, 200)}`)
  }
}

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function fileNameFrom(url: string, contentType: string): string {
  try {
    const segment = new URL(url).pathname.split('/').pop() ?? ''
    if (segment && segment.includes('.')) return segment
  } catch {
    // 非完整 URL 时按类型兜底
  }
  const mime = contentType.split(';')[0].trim()
  const map: Record<string, string> = {
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'download.xlsx',
    'application/vnd.ms-excel': 'download.xls',
    'application/zip': 'download.zip',
    'application/pdf': 'download.pdf',
    'application/octet-stream': 'download.bin',
  }
  return map[mime] ?? 'download.xlsx'
}

// 供调试/状态页使用
export function queueSizes() {
  return { data: dataQueue.length, logs: logQueue.length, files: fileQueue.length }
}
