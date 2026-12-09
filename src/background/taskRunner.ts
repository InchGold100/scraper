import { ALARMS, MSG } from '../shared/constants'
import type { CaptureRule, PageConfig, Step, Task } from '../shared/types'
import { nowIso, sleep } from '../shared/utils'
import { logger } from './logger'
import {
  clearCheckpoint,
  loadCheckpoint,
  loadSettings,
  loadTask,
  loadTasks,
  saveCheckpoint,
} from './storage'
import { enqueueCapture, flushAll } from './uploader'

// 任务编排：并发上限、同站串行、前台任务互斥、断点续跑、
// 会话检测（url-contains/element-exists/probe-api）与三种恢复策略。
// SW 存活策略：任务运行期间 30 秒心跳闹钟保活 + 断点持久化，
// 浏览器重启后由 onStartup 按断点自动续跑。

export interface CapturePayload {
  pageUrl?: string
  url?: string
  method?: string
  status?: number
  kind?: 'json' | 'text' | 'blob'
  body?: string
  contentType?: string
  requestBody?: string
  ruleName?: string
  ruleCode?: string
  capturedAt?: string
}

interface RunningTask {
  taskId: string
  taskName: string
  siteKey: string
  status: 'running' | 'waiting-session' | 'waiting-retry'
  tabId?: number
  windowId?: number
  currentPageIndex: number
  captureCount: number
  startedAt: string
  needForeground: boolean
  sessionPassed: boolean
  sessionRetries: number
  interrupts: number
  aborted: boolean
  /** 当前页面生效的采集规则（用于向新加载的 frame 下发） */
  rules: CaptureRule[]
}

const active = new Map<string, RunningTask>()
const queue: string[] = []
const siteLocks = new Set<string>()
const captureTabMap = new Map<number, string>()
let foregroundLocked = false
let dispatching = false

export function getRuntimeState() {
  return {
    activeTasks: Array.from(active.values()).map((rt) => ({
      taskId: rt.taskId,
      taskName: rt.taskName,
      siteKey: rt.siteKey,
      status: rt.status,
      currentPageIndex: rt.currentPageIndex,
      captureCount: rt.captureCount,
      startedAt: rt.startedAt,
      needForeground: rt.needForeground,
    })),
    queuedTasks: [...queue],
  }
}

export async function requestRun(taskId: string, reason: string): Promise<boolean> {
  const task = await loadTask(taskId)
  if (!task) return false
  // 停用仅停止定时自动执行；手动触发（执行按钮）不受限
  if (!task.enabled && reason !== 'manual') return false
  if (active.has(taskId) || queue.includes(taskId)) {
    logger.info('task', `任务已在执行或排队，跳过: ${task.name}`, `reason=${reason}`, task.id)
    return false
  }
  queue.push(taskId)
  logger.info('task', `任务入队: ${task.name}`, `reason=${reason} enabled=${task.enabled}`, task.id)
  void dispatch()
  return true
}

export async function stopTask(taskId: string) {
  const idx = queue.indexOf(taskId)
  if (idx >= 0) {
    queue.splice(idx, 1)
    logger.info('task', '已从队列移除任务', taskId)
  }
  const rt = active.get(taskId)
  if (!rt) return
  rt.aborted = true
  logger.info('task', `任务已停止: ${rt.taskName}`, undefined, taskId)
  cleanup(rt)
  await clearCheckpoint(taskId)
}

async function dispatch() {
  if (dispatching) return
  dispatching = true
  try {
    if (!queue.length) return
    const settings = await loadSettings()
    const tasks = await loadTasks()
    const byId = new Map(tasks.map((t) => [t.id, t]))
    let progressed = true
    while (progressed) {
      progressed = false
      for (let i = 0; i < queue.length; ) {
        const task = byId.get(queue[i])
        // 入队合法性已在 requestRun 校验（停用任务仅手动可入队），这里只处理任务被删除的情况
        if (!task) {
          queue.splice(i, 1)
          continue
        }
        if (active.size >= settings.concurrency) break
        if (siteLocks.has(task.siteKey)) {
          i++
          continue
        }
        const needForeground = task.pages.some((p) => p.needForeground)
        if (needForeground && foregroundLocked) {
          i++
          continue
        }
        queue.splice(i, 1)
        startTask(task, needForeground)
        progressed = true
      }
    }
  } finally {
    dispatching = false
  }
}

function startTask(task: Task, needForeground: boolean) {
  const rt: RunningTask = {
    taskId: task.id,
    taskName: task.name,
    siteKey: task.siteKey,
    status: 'running',
    currentPageIndex: 0,
    captureCount: 0,
    startedAt: nowIso(),
    needForeground,
    sessionPassed: false,
    sessionRetries: 0,
    interrupts: 0,
    aborted: false,
    rules: [],
  }
  active.set(task.id, rt)
  siteLocks.add(task.siteKey)
  if (needForeground) foregroundLocked = true
  void chrome.alarms.create(ALARMS.HEARTBEAT, { periodInMinutes: 0.5 }).catch(() => {})
  void runTask(task, rt)
}

function cleanup(rt: RunningTask) {
  if (!active.has(rt.taskId)) return
  active.delete(rt.taskId)
  siteLocks.delete(rt.siteKey)
  if (rt.needForeground) foregroundLocked = false
  if (rt.tabId !== undefined) captureTabMap.delete(rt.tabId)
  if (rt.windowId !== undefined) void chrome.windows.remove(rt.windowId).catch(() => {})
  void chrome.alarms.clear(ALARMS.SESSION_WATCH_PREFIX + rt.taskId).catch(() => {})
  void chrome.alarms.clear(ALARMS.RETRY_PREFIX + rt.taskId).catch(() => {})
  if (active.size === 0 && queue.length === 0) {
    void chrome.alarms.clear(ALARMS.HEARTBEAT).catch(() => {})
  }
  void dispatch()
}

async function runTask(task: Task, rt: RunningTask) {
  const cp = await loadCheckpoint(task.id)
  rt.currentPageIndex = cp?.pageIndex ?? 0
  if (rt.currentPageIndex >= task.pages.length) {
    await clearCheckpoint(task.id)
    rt.currentPageIndex = 0
  }
  try {
    logger.info(
      'task',
      `任务开始: ${task.name}`,
      `pages=${task.pages.length} resume=${rt.currentPageIndex} foreground=${rt.needForeground}`,
      task.id,
    )
    const win = await chrome.windows.create({
      type: 'normal',
      state: rt.needForeground ? 'normal' : 'minimized',
      focused: rt.needForeground,
    })
    if (!win?.id) throw new Error('创建窗口失败')
    rt.windowId = win.id
    const tab = await chrome.tabs.create({ windowId: win.id, url: 'about:blank' })
    if (tab.id === undefined) throw new Error('创建标签页失败')
    rt.tabId = tab.id
    captureTabMap.set(tab.id, task.id)

    for (let i = rt.currentPageIndex; i < task.pages.length; i++) {
      throwIfAborted(rt)
      const page = task.pages[i]
      if (task.session.checkEnabled && !rt.sessionPassed) {
        await navigateTab(tab.id, page.url)
        const ok = await checkSession(task, tab.id)
        if (!ok) {
          const recovered = await handleSessionFailure(task, rt, tab.id)
          if (!recovered) {
            if (active.has(rt.taskId)) cleanup(rt)
            return
          }
        }
        rt.sessionPassed = true
      }
      await executePage(task, rt, tab.id, i)
      rt.currentPageIndex = i + 1
    }
    logger.info('task', `任务完成: ${task.name}`, `captures=${rt.captureCount}`, task.id)
    await clearCheckpoint(task.id)
    cleanup(rt)
    void flushAll() // 任务结束立即冲刷待传数据/日志，不必等攒批时间
  } catch (e) {
    if (rt.aborted) {
      cleanup(rt)
      return
    }
    logger.error('task', `任务异常终止: ${task.name}`, String(e), task.id)
    await saveCheckpoint(task.id, { pageIndex: rt.currentPageIndex, startedAt: rt.startedAt })
    cleanup(rt)
    void flushAll()
    if (rt.interrupts < 3) {
      rt.interrupts++
      await requestRun(task.id, 'auto-resume')
    } else {
      logger.error('task', `自动续跑次数用尽: ${task.name}`, undefined, task.id)
    }
  }
}

async function executePage(task: Task, rt: RunningTask, tabId: number, index: number) {
  const page = task.pages[index]
  rt.rules = page.captureRules
  const tab = await chrome.tabs.get(tabId)
  if (tab.url !== page.url) {
    const finalUrl = await navigateTab(tabId, page.url)
    if (finalUrl !== page.url) {
      logger.info(
        'page',
        `页面发生跳转: ${page.name}`,
        `配置=${page.url} 实际=${finalUrl}（站点自身重定向）`,
        task.id,
      )
    }
  }
  // 部分站点只有从入口地址进入才走登录态引导（直接访问/刷新 #hash 页面会 token 无效），
  // 等待后经 about:blank 强制重进配置地址（等价于人工访问）
  if (page.reloadAfterLoadSec && page.reloadAfterLoadSec > 0) {
    logger.info(
      'page',
      `首次加载 ${page.reloadAfterLoadSec}s 后重新进入页面: ${page.name}`,
      page.url,
      task.id,
    )
    await sleep(page.reloadAfterLoadSec * 1000)
    const finalUrl = await navigateTab(tabId, page.url)
    if (finalUrl !== page.url) {
      logger.info(
        'page',
        `页面发生跳转: ${page.name}`,
        `配置=${page.url} 实际=${finalUrl}（站点自身重定向）`,
        task.id,
      )
    }
    await waitPageIdle(tabId, 20, task.id)
  }
  await ensureHook(tabId, page.captureRules)
  const before = rt.captureCount
  if (page.steps?.length) {
    // 按分组单元排序（顺序/乱序），再按所属 frame 分组路由执行
    const ordered = orderStepsByGroup(
      page.steps,
      page.stepGroupMode ?? 'sequential',
      page.stepGroups,
    )
    for (const group of groupStepsByFrame(ordered.steps)) {
      const frameId = group.frameUrl ? await waitForFrame(tabId, group.frameUrl, 15000) : 0
      if (frameId === undefined) {
        let available: string[] = []
        try {
          available = ((await chrome.webNavigation.getAllFrames({ tabId })) ?? []).map(
            (f) => f.url,
          )
        } catch {
          // 忽略
        }
        logger.warn(
          'page',
          `未找到步骤目标 frame，跳过 ${group.steps.length} 个步骤: ${page.name}`,
          `目标=${group.frameUrl} 现有=[${available.slice(0, 6).join(' | ')}]`,
          task.id,
        )
        continue
      }
      const beforeGroup = rt.captureCount
      const res = await sendToFrame<{ ok?: boolean; error?: string; failedStepIndex?: number }>(
        tabId,
        frameId,
        {
          type: MSG.RUN_STEPS,
          steps: group.steps,
          taskId: task.id,
          interval: task.stepInterval,
          trustedEvents: !!task.trustedEvents,
        },
      )
      if (!res?.ok) {
        const healed = await retryGroupInOtherFrame(
          task,
          tabId,
          page,
          group.steps,
          res ?? {},
          frameId,
        )
        let ok = healed
        if (!ok) {
          // 同 frame 重试（最多 3 次）：点击类步骤可能切换了菜单状态（如把已展开的菜单点收起），
          // 每次重试会把所有切换点击翻转一次，N 层菜单错位最多 N 次重试即可自愈
          for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
            logger.info(
              'page',
              `步骤执行失败，同 frame 重试（${attempt}/3）: ${page.name}`,
              res?.error,
              task.id,
            )
            const retryRes = await sendToFrame<{ ok?: boolean; error?: string }>(
              tabId,
              frameId,
              {
                type: MSG.RUN_STEPS,
                steps: group.steps,
                taskId: task.id,
                interval: task.stepInterval,
                trustedEvents: !!task.trustedEvents,
              },
            )
            ok = !!retryRes?.ok
          }
        }
        if (!ok) logger.warn('page', `页面步骤失败: ${page.name}`, res?.error, task.id)
      }
      // 正确性检查：组内有点击步骤但未触发任何新接口请求 → 条件很可能未生效
      if (group.steps.some((s) => s.type === 'click')) {
        const delta = rt.captureCount - beforeGroup
        if (delta === 0) {
          logger.warn(
            'capture',
            `点击步骤未触发新的接口请求（查询条件可能未生效）: ${page.name}`,
            `组内步骤=${group.steps.length} frame=${frameId}`,
            task.id,
          )
        }
      }
    }
    if (page.stepGroupMode === 'random' && ordered.order.length > 1) {
      logger.info(
        'page',
        `分组乱序执行完成: ${page.name}`,
        `顺序=[${ordered.order.map((g) => g ?? '未分组').join(' → ')}]`,
        task.id,
      )
    }
  }
  await sleep(page.waitAfterLoadSec * 1000)
  const hits = rt.captureCount - before
  if (hits === 0 && page.captureRules.some((r) => r.enabled)) {
    logger.warn(
      'capture',
      `页面 0 命中: ${page.name}`,
      `规则${page.captureRules.filter((r) => r.enabled).length}条。若有「未匹配规则」日志请核对实际接口 URL 与规则；若无则说明步骤未触发请求`,
      task.id,
    )
  }
  await collectFrameStats(task, tabId)
  await saveCheckpoint(task.id, { pageIndex: index + 1, startedAt: rt.startedAt })
}

// 页面结束时拉取各 frame 的请求统计，用于定位「请求少采/漏采」问题
async function collectFrameStats(task: Task, tabId: number) {
  try {
    const frames = ((await chrome.webNavigation.getAllFrames({ tabId })) ?? []).filter((f) =>
      f.url.startsWith('http'),
    )
    for (const f of frames) {
      const res = await sendToFrame<{
        ok?: boolean
        stats?: { intercepted?: number; matched?: number; rules?: number; recent?: string[] }
      }>(tabId, f.frameId, { type: MSG.PULL_HOOK_STATS })
      if (res?.ok && res.stats) {
        logger.info(
          'capture',
          `frame 请求统计: ${f.url}`,
          `frame=${f.frameId} 拦截=${res.stats.intercepted ?? 0} 命中=${res.stats.matched ?? 0} 规则=${res.stats.rules ?? 0} 最近=[${(res.stats.recent ?? []).join(' | ') || '无'}]`,
          task.id,
        )
      }
    }
  } catch {
    // 统计失败不影响任务
  }
}

async function ensureHook(tabId: number, rules: CaptureRule[]) {
  // hook-main.js 已作为 MAIN world 内容脚本静态声明（document_start 注入，先于页面脚本），
  // 这里只需向所有 frame 下发采集规则
  await sendToTab(tabId, { type: MSG.INJECT_HOOK, rules })
}

async function navigateTab(tabId: number, url: string): Promise<string> {
  // 经 about:blank 中转强制真实导航：tabs.update 到相同 URL（仅 hash 不同）只会做片段导航
  await chrome.tabs.update(tabId, { url: 'about:blank' })
  await waitForTabComplete(tabId, 10000)
  await chrome.tabs.update(tabId, { url })
  await waitForTabComplete(tabId, 45000)
  await sleep(800)
  const tab = await chrome.tabs.get(tabId)
  return tab.url ?? url
}

/** 等待页面应用启动完成（800ms 无新请求视为就绪） */
async function waitPageIdle(tabId: number, timeoutSec: number, taskId: string) {
  const res = await sendToMainFrame<{ ok?: boolean; error?: string }>(tabId, {
    type: MSG.WAIT_NETWORK_IDLE,
    timeoutSec,
  })
  if (!res?.ok) logger.warn('page', '等待页面就绪超时，继续执行步骤', res?.error, taskId)
}

function waitForTabComplete(tabId: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const iv = setInterval(() => {
      void chrome.tabs
        .get(tabId)
        .then((tab) => {
          if (tab.status === 'complete') {
            clearInterval(iv)
            resolve()
          } else if (Date.now() > deadline) {
            clearInterval(iv)
            reject(new Error('页面加载超时'))
          }
        })
        .catch(() => {
          clearInterval(iv)
          reject(new Error('标签页已关闭'))
        })
    }, 500)
  })
}

// ---- 会话管理 ----

async function checkSession(task: Task, tabId: number): Promise<boolean> {
  const sc = task.session
  try {
    if (sc.checkType === 'url-contains') {
      const tab = await chrome.tabs.get(tabId)
      const isLoginPage = (tab.url ?? '').includes(sc.checkValue)
      logger.info('session', `会话检查: ${tab.url}`, `loggedIn=${!isLoginPage}`, task.id)
      return !isLoginPage
    }
    if (sc.checkType === 'element-exists') {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        func: (sel: string) => !!document.querySelector(sel),
        args: [sc.checkValue],
      })
      return !!results[0]?.result
    }
    if (sc.checkType === 'probe-api') {
      const origin = new URL(task.pages[0].url).origin
      const resp = await fetch(origin + sc.checkValue, { credentials: 'include' })
      return resp.status < 400
    }
  } catch (e) {
    logger.warn('session', `会话检查异常`, String(e), task.id)
  }
  return true
}

async function handleSessionFailure(task: Task, rt: RunningTask, tabId: number): Promise<boolean> {
  const sc = task.session
  logger.warn('session', `登录态失效: ${task.name}`, `recovery=${sc.recovery}`, task.id)

  if (sc.recovery === 'wait-manual') {
    rt.status = 'waiting-session'
    void chrome.notifications
      .create({
        type: 'basic',
        iconUrl: 'icons/icon128.png',
        title: '数据采集助手',
        message: `${task.name} 登录态失效，请在浏览器中登录，插件将自动继续`,
      })
      .catch(() => {})
    const recovered = await waitForSession(task, rt, tabId)
    rt.status = 'running'
    return recovered
  }

  if (sc.recovery === 'auto-relogin' && sc.reloginSteps?.length) {
    const res = await sendToMainFrame<{ ok?: boolean; error?: string }>(tabId, {
      type: MSG.RUN_STEPS,
      steps: sc.reloginSteps,
      taskId: task.id,
      interval: task.stepInterval,
      trustedEvents: !!task.trustedEvents,
    })
    if (res?.ok) {
      const ok = await checkSession(task, tabId)
      if (ok) {
        logger.info('session', '自动重登成功', undefined, task.id)
        return true
      }
    }
    logger.error('session', '自动重登失败', res?.error, task.id)
  }

  // retry-only 与兜底：定时重试
  const attempts = rt.sessionRetries + 1
  rt.sessionRetries = attempts
  const max = sc.retryCount ?? 3
  if (attempts < max) {
    rt.status = 'waiting-retry'
    const minutes = Math.max(sc.retryIntervalMin ?? 5, 1)
    logger.info('session', `登录态恢复重试 ${attempts}/${max}`, `interval=${minutes}min`, task.id)
    void chrome.alarms.create(ALARMS.RETRY_PREFIX + task.id, { delayInMinutes: minutes })
    cleanup(rt)
    return false
  }
  logger.error('session', `登录态恢复重试次数用尽，任务放弃: ${task.name}`, undefined, task.id)
  await clearCheckpoint(task.id)
  cleanup(rt)
  return false
}

function waitForSession(task: Task, rt: RunningTask, tabId: number): Promise<boolean> {
  return new Promise((resolve) => {
    const alarmName = ALARMS.SESSION_WATCH_PREFIX + task.id
    const finish = (result: boolean) => {
      chrome.alarms.onAlarm.removeListener(listener)
      void chrome.alarms.clear(alarmName)
      resolve(result)
    }
    const listener = (alarm: chrome.alarms.Alarm) => {
      if (alarm.name !== alarmName || rt.aborted) return
      void (async () => {
        try {
          await chrome.tabs.get(tabId)
          const ok = await checkSession(task, tabId)
          if (ok) finish(true)
        } catch {
          finish(false)
        }
      })()
    }
    chrome.alarms.onAlarm.addListener(listener)
    void chrome.alarms.create(alarmName, { periodInMinutes: 0.5 })
  })
}

// 步骤失败时在其他 frame 中探测目标元素，找到则自动切换 frame 重新执行整组
async function retryGroupInOtherFrame(
  task: Task,
  tabId: number,
  page: PageConfig,
  steps: Step[],
  res: { failedStepIndex?: number },
  currentFrameId: number,
): Promise<boolean> {
  const failedIdx = res.failedStepIndex
  const selector = failedIdx !== undefined ? steps[failedIdx]?.selector : undefined
  if (!selector) return false
  try {
    const frames = ((await chrome.webNavigation.getAllFrames({ tabId })) ?? []).filter(
      (f) => f.frameId !== currentFrameId && f.url.startsWith('http'),
    )
    for (const f of frames) {
      const found = await sendToFrame<{ found?: boolean }>(tabId, f.frameId, {
        type: MSG.CHECK_ELEMENT,
        selector,
      })
      if (!found?.found) continue
      logger.info(
        'page',
        `目标元素位于其他 frame，自动切换执行: ${page.name}`,
        `frame=${f.frameId} selector=${selector}`,
        task.id,
      )
      const res2 = await sendToFrame<{ ok?: boolean }>(tabId, f.frameId, {
        type: MSG.RUN_STEPS,
        steps,
        taskId: task.id,
        interval: task.stepInterval,
        trustedEvents: !!task.trustedEvents,
      })
      if (res2?.ok) {
        logger.info('page', '切换 frame 后步骤执行成功', undefined, task.id)
        return true
      }
    }
  } catch {
    // 自愈失败不影响原失败结果
  }
  return false
}

// ---- 采集数据入口 ----

export function onCapture(
  tabId: number | undefined,
  frameId: number | undefined,
  payload: CapturePayload,
) {
  if (tabId === undefined) return
  const taskId = captureTabMap.get(tabId)
  const rt = taskId ? active.get(taskId) : undefined
  if (!rt) return
  rt.captureCount++
  const url = payload.url ?? ''
  logger.info(
    'capture',
    `[${rt.taskName}] ${payload.method ?? '?'} ${url}`,
    `status=${payload.status ?? '?'} size=${payload.body?.length ?? 0} frame=${frameId ?? 0}`,
    taskId,
  )
  void enqueueCapture({
    taskId: rt.taskId,
    taskName: rt.taskName,
    siteKey: rt.siteKey,
    pageUrl: payload.pageUrl ?? '',
    apiUrl: url,
    method: payload.method ?? 'GET',
    statusCode: payload.status ?? 0,
    responseBody: payload.body ?? '',
    responseType: payload.kind ?? 'json',
    contentType: payload.contentType,
    requestBody: payload.requestBody,
    ruleName: payload.ruleName,
    ruleCode: payload.ruleCode,
    capturedAt: payload.capturedAt ?? nowIso(),
  }).catch((e: unknown) => logger.error('upload', '采集数据入队失败', String(e), taskId))
}

export function onUnmatched(
  tabId: number | undefined,
  payload: { url?: string; method?: string; contentType?: string },
) {
  if (tabId === undefined) return
  const taskId = captureTabMap.get(tabId)
  if (!taskId) return
  logger.info(
    'capture',
    `未匹配规则: ${payload.method ?? '?'} ${payload.url ?? ''}`,
    `content-type=${payload.contentType ?? '?'}`,
    taskId,
  )
}

/** 查询任务标签页当前生效的采集规则（webNavigation 新 frame 注入 / 内容脚本主动拉取用） */
export function getTaskRulesForTab(tabId: number | undefined): CaptureRule[] | undefined {
  if (tabId === undefined) return undefined
  const taskId = captureTabMap.get(tabId)
  const rt = taskId ? active.get(taskId) : undefined
  return rt?.rules
}

// ---- 标签页关闭中断 ----

export function onTabRemoved(tabId: number) {
  const taskId = captureTabMap.get(tabId)
  if (!taskId) return
  const rt = active.get(taskId)
  if (!rt || rt.status !== 'running') return
  logger.warn('task', `采集标签页被关闭，任务中断: ${rt.taskName}`, `page=${rt.currentPageIndex}`, taskId)
  rt.aborted = true
  if (rt.interrupts < 3) {
    rt.interrupts++
    cleanup(rt)
    void requestRun(taskId, 'interrupted-resume')
  } else {
    logger.error('task', `中断恢复次数用尽: ${rt.taskName}`, undefined, taskId)
    void clearCheckpoint(taskId)
    cleanup(rt)
  }
}

function throwIfAborted(rt: RunningTask) {
  if (rt.aborted) throw new Error('任务已停止')
}

async function sendToTab<T = unknown>(tabId: number, msg: unknown): Promise<T | undefined> {
  try {
    return (await chrome.tabs.sendMessage(tabId, msg)) as T
  } catch {
    return undefined
  }
}

// 步骤执行必须只发主 frame：iframe 里的内容脚本也会响应 RUN_STEPS，
// 竞争下 iframe 的「未找到元素」失败结果会覆盖主页面执行结果
async function sendToMainFrame<T = unknown>(tabId: number, msg: unknown): Promise<T | undefined> {
  try {
    return (await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 })) as T
  } catch {
    return undefined
  }
}

async function sendToFrame<T = unknown>(
  tabId: number,
  frameId: number,
  msg: unknown,
): Promise<T | undefined> {
  try {
    return (await chrome.tabs.sendMessage(tabId, msg, { frameId })) as T
  } catch {
    return undefined
  }
}

interface StepGroup {
  frameUrl?: string
  steps: Step[]
}

/** 按分组单元排序：优先按配置的分组显示顺序（编辑器可调），其余按首次出现顺序；random 随机打乱 */
function orderStepsByGroup(
  steps: Step[],
  mode: 'sequential' | 'random',
  groupNames?: string[],
): { steps: Step[]; order: (string | undefined)[] } {
  const remaining = new Set<string>()
  for (const s of steps) {
    if (s.group !== undefined) remaining.add(s.group)
  }
  const order: (string | undefined)[] = []
  for (const g of groupNames ?? []) {
    if (remaining.has(g)) {
      order.push(g)
      remaining.delete(g)
    }
  }
  for (const s of steps) {
    if (s.group !== undefined && remaining.has(s.group)) {
      order.push(s.group)
      remaining.delete(s.group)
    }
  }
  if (steps.some((s) => s.group === undefined)) order.push(undefined)
  if (mode === 'random') {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[order[i], order[j]] = [order[j], order[i]]
    }
  }
  return { steps: order.flatMap((g) => steps.filter((s) => s.group === g)), order }
}

// 连续同 frame 的步骤合成一组（无 frameUrl 的步骤归主 frame 组）
function groupStepsByFrame(steps: Step[]): StepGroup[] {
  const groups: StepGroup[] = []
  for (const s of steps) {
    const last = groups[groups.length - 1]
    if (last && (last.frameUrl ?? '') === (s.frameUrl ?? '')) {
      last.steps.push(s)
    } else {
      groups.push({ frameUrl: s.frameUrl, steps: [s] })
    }
  }
  return groups
}

function frameMatches(url: string, target: string): boolean {
  try {
    const a = new URL(url)
    const b = new URL(target)
    if (a.origin !== b.origin) return false
    if (a.pathname === b.pathname) return true
    // 根路径只匹配根路径：主框架（如 #/dashboard）会误配任意深层 iframe 目标
    if (a.pathname === '/' || b.pathname === '/') return false
    // 路径含动态段时允许前缀匹配（如 /pxf-spot-trade-in-province-out/ 与 /pxf-spot-trade-in-province-out/admin-a123/）
    return a.pathname.startsWith(b.pathname) || b.pathname.startsWith(a.pathname)
  } catch {
    // 目标不是完整 URL 时（如手填的地址特征串），按子串匹配
    return url.includes(target)
  }
}

// 等待录制时所在 frame 出现（iframe 可能是前序步骤点击后才加载的）
async function waitForFrame(
  tabId: number,
  frameUrl: string,
  timeoutMs: number,
): Promise<number | undefined> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? []
      const f = frames.find((fr) => frameMatches(fr.url, frameUrl))
      if (f) return f.frameId
    } catch {
      // frame 尚未加载
    }
    await sleep(500)
  }
  return undefined
}
