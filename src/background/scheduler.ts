import { ALARMS } from '../shared/constants'
import type { Task } from '../shared/types'
import { logger } from './logger'

// 调度器：daily-random 在窗口内随机触发（自动叠加错峰时段），interval 周期触发。
// chrome.alarms 不跨浏览器重启持久化，因此 onInstalled/onStartup/配置变更时全量重排。

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number)
  return (h || 0) * 60 + (m || 0)
}

/** 处理跨零点窗口（如 23:00-06:00） */
function toRanges(start: string, end: string): [number, number][] {
  const s = toMinutes(start)
  const e = toMinutes(end)
  if (e > s) return [[s, e]]
  if (e === s) return [[0, 1440]]
  return [
    [s, 1440],
    [0, e],
  ]
}

function intersectRanges(
  a: [number, number][],
  b: [number, number][],
): [number, number][] {
  const out: [number, number][] = []
  for (const [a1, a2] of a) {
    for (const [b1, b2] of b) {
      const lo = Math.max(a1, b1)
      const hi = Math.min(a2, b2)
      if (hi > lo) out.push([lo, hi])
    }
  }
  return out
}

function pickRandomInRanges(ranges: [number, number][]): number {
  const total = ranges.reduce((sum, [a, b]) => sum + (b - a), 0)
  let pick = Math.floor(Math.random() * total)
  for (const [a, b] of ranges) {
    if (pick < b - a) return a + pick
    pick -= b - a
  }
  return ranges[0][0]
}

export function nextDailyRandomTime(task: Task): number {
  const { start, end } = task.schedule.timeWindow ?? { start: '09:00', end: '11:00' }
  let ranges = toRanges(start, end)
  if (task.schedule.allowedHours) {
    const allowed = toRanges(task.schedule.allowedHours.start, task.schedule.allowedHours.end)
    const overlap = intersectRanges(ranges, allowed)
    if (overlap.length) {
      ranges = overlap
    } else {
      logger.warn('task', `任务时间窗口与允许时段无交集，按时间窗口执行: ${task.name}`, undefined, task.id)
    }
  }
  const chosenMin = pickRandomInRanges(ranges)
  const now = new Date()
  const target = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    Math.floor(chosenMin / 60),
    chosenMin % 60,
    0,
    0,
  )
  if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1)
  return target.getTime()
}

export function isInAllowedHours(task: Task): boolean {
  if (!task.schedule.allowedHours) return true
  const now = new Date()
  const m = now.getHours() * 60 + now.getMinutes()
  return toRanges(task.schedule.allowedHours.start, task.schedule.allowedHours.end).some(
    ([a, b]) => m >= a && m < b,
  )
}

export function rescheduleDaily(task: Task) {
  if (!task.enabled || task.schedule.mode !== 'daily-random') return
  void chrome.alarms.create(ALARMS.TASK_PREFIX + task.id, { when: nextDailyRandomTime(task) })
}

/** 全量重排所有任务闹钟（清掉旧的 task-* 再重建） */
export async function resyncAlarms(tasks: Task[]) {
  const existing = await chrome.alarms.getAll()
  for (const alarm of existing) {
    if (alarm.name.startsWith(ALARMS.TASK_PREFIX)) await chrome.alarms.clear(alarm.name)
  }
  for (const task of tasks) {
    if (!task.enabled) continue
    if (task.schedule.mode === 'daily-random' && task.schedule.timeWindow) {
      rescheduleDaily(task)
    } else if (task.schedule.mode === 'interval' && task.schedule.intervalMinutes) {
      void chrome.alarms.create(ALARMS.TASK_PREFIX + task.id, {
        periodInMinutes: Math.max(task.schedule.intervalMinutes, 0.5),
        delayInMinutes: 1,
      })
    }
  }
}
