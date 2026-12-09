import { STORAGE_KEYS } from '../shared/constants'
import type { GlobalSettings, Task } from '../shared/types'
import { uid } from '../shared/utils'

export const DEFAULT_SETTINGS: GlobalSettings = {
  clientId: uid('client-'),
  server: {
    baseUrl: 'http://localhost:8787',
    token: '',
    dataEndpoint: '/api/collect/data',
    logsEndpoint: '/api/collect/logs',
    filesEndpoint: '/api/collect/files',
    timeoutMs: 15000,
    maxRetries: 3,
    maxBodySize: 2 * 1024 * 1024,
  },
  concurrency: 3,
  batchSize: 20,
  batchIntervalSec: 30,
  logUploadLevel: 'all',
}

export async function loadSettings(): Promise<GlobalSettings> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.SETTINGS)
  const s = stored[STORAGE_KEYS.SETTINGS] as Partial<GlobalSettings> | undefined
  const server = { ...DEFAULT_SETTINGS.server, ...s?.server }
  // 历史配置里 baseUrl 为空时回落到默认值（本地接收服务）
  if (!server.baseUrl) server.baseUrl = DEFAULT_SETTINGS.server.baseUrl
  return { ...DEFAULT_SETTINGS, ...s, server }
}

export async function saveSettings(settings: GlobalSettings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.SETTINGS]: settings })
}

export async function loadTasks(): Promise<Task[]> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.TASKS)
  return (stored[STORAGE_KEYS.TASKS] as Task[] | undefined) ?? []
}

export async function saveTasks(tasks: Task[]): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.TASKS]: tasks })
}

export async function loadTask(taskId: string): Promise<Task | null> {
  const tasks = await loadTasks()
  return tasks.find((t) => t.id === taskId) ?? null
}

export interface Checkpoint {
  pageIndex: number
  startedAt: string
}

export async function loadCheckpoint(taskId: string): Promise<Checkpoint | null> {
  const stored = await chrome.storage.local.get(STORAGE_KEYS.CHECKPOINT_PREFIX + taskId)
  return (stored[STORAGE_KEYS.CHECKPOINT_PREFIX + taskId] as Checkpoint | undefined) ?? null
}

export async function saveCheckpoint(taskId: string, cp: Checkpoint): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.CHECKPOINT_PREFIX + taskId]: cp })
}

export async function clearCheckpoint(taskId: string): Promise<void> {
  await chrome.storage.local.remove(STORAGE_KEYS.CHECKPOINT_PREFIX + taskId)
}

/** 返回所有残留断点（浏览器重启/SW 回收后用于续跑） */
export async function loadAllCheckpoints(): Promise<{ taskId: string; cp: Checkpoint }[]> {
  const all = await chrome.storage.local.get(null)
  const out: { taskId: string; cp: Checkpoint }[] = []
  for (const [key, value] of Object.entries(all)) {
    if (key.startsWith(STORAGE_KEYS.CHECKPOINT_PREFIX)) {
      out.push({ taskId: key.slice(STORAGE_KEYS.CHECKPOINT_PREFIX.length), cp: value as Checkpoint })
    }
  }
  return out
}
