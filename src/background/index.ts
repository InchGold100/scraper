import { ALARMS, MSG } from '../shared/constants'
import type { GlobalSettings, Step, Task } from '../shared/types'
import { finalizeSteps, type RawAction } from '../shared/finalize'
import { logger } from './logger'
import { isInAllowedHours, rescheduleDaily, resyncAlarms } from './scheduler'
import { DEFAULT_SETTINGS, loadAllCheckpoints, loadSettings, loadTask, loadTasks, saveSettings, saveTasks } from './storage'
import { getRuntimeState, getTaskRulesForTab, onCapture, onTabRemoved, onUnmatched, requestRun, stopTask, type CapturePayload } from './taskRunner'
import { flushAll, init as initUploader, queueSizes, refreshSettings } from './uploader'

void initUploader()

chrome.runtime.onInstalled.addListener(async (details) => {
  const existing = await chrome.storage.local.get('settings')
  if (!existing.settings) {
    await chrome.storage.local.set({ settings: DEFAULT_SETTINGS })
  }
  await resyncAlarms(await loadTasks())
  logger.info('system', '插件已安装', `reason=${details.reason}`)
})

// 浏览器重启后：重排闹钟（alarms 不跨重启持久化）+ 按残留断点续跑
chrome.runtime.onStartup.addListener(async () => {
  await resyncAlarms(await loadTasks())
  for (const { taskId, cp } of await loadAllCheckpoints()) {
    logger.info('task', `检测到未完成任务断点，自动续跑`, `page=${cp.pageIndex}`, taskId)
    await requestRun(taskId, 'startup-resume')
  }
})

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARMS.UPLOAD_FLUSH || alarm.name === ALARMS.UPLOAD_RETRY) {
    void flushAll()
    return
  }
  if (alarm.name.startsWith(ALARMS.TASK_PREFIX)) {
    const taskId = alarm.name.slice(ALARMS.TASK_PREFIX.length)
    void (async () => {
      const task = await loadTask(taskId)
      if (!task) return
      if (task.schedule.mode === 'interval' && !isInAllowedHours(task)) {
        logger.info('task', `不在允许时段内，跳过本次执行: ${task.name}`, undefined, taskId)
        return
      }
      const accepted = await requestRun(taskId, 'scheduled')
      if (accepted && task.schedule.mode === 'daily-random') rescheduleDaily(task)
    })()
  } else if (alarm.name.startsWith(ALARMS.RETRY_PREFIX)) {
    void requestRun(alarm.name.slice(ALARMS.RETRY_PREFIX.length), 'retry')
  }
  // heartbeat / session-watch 无需处理：心跳保活，登录监听由 taskRunner 内部接管
})

chrome.tabs.onRemoved.addListener((tabId) => {
  onTabRemoved(tabId)
  recordingTabs.delete(tabId)
  void chrome.debugger.detach({ tabId }).catch(() => {})
  debuggerAttached.delete(tabId)
})

// 真实事件模式：chrome.debugger 附加管理（CDP 派发真实鼠标事件）
const debuggerAttached = new Set<number>()

async function attachDebugger(tabId: number) {
  if (debuggerAttached.has(tabId)) return
  await chrome.debugger.attach({ tabId }, '1.3')
  debuggerAttached.add(tabId)
}

chrome.debugger.onDetach.addListener((source) => {
  if (source.tabId !== undefined) debuggerAttached.delete(source.tabId)
})

// 正在录制的标签页集合（持久化到 storage.session，SW 被回收重启后不丢失）
const RECORDING_KEY = 'recordingTabs'
let recordingTabs = new Set<number>()

async function loadRecordingTabs() {
  try {
    const stored = await chrome.storage.session.get(RECORDING_KEY)
    recordingTabs = new Set((stored[RECORDING_KEY] as number[] | undefined) ?? [])
  } catch {
    // 忽略
  }
}

async function saveRecordingTabs() {
  await chrome.storage.session.set({ [RECORDING_KEY]: [...recordingTabs] }).catch(() => {})
}

void loadRecordingTabs()

// 任务执行期间，新加载的 frame（延迟加载的 iframe、子页面导航等）也需要采集规则。
// hook 本体已由 manifest 静态声明在 document_start 注入每个 frame，这里只负责补发规则。
chrome.webNavigation.onCommitted.addListener((details) => {
  if (recordingTabs.has(details.tabId)) {
    const sendStart = () => {
      chrome.tabs
        .sendMessage(details.tabId, { type: MSG.RECORD_START }, { frameId: details.frameId })
        .catch(() => {})
    }
    sendStart()
    setTimeout(sendStart, 600) // 兜底：内容脚本注册晚于 commit 时重发
  }
  if (details.frameType === 'sub_frame' || details.frameId === 0) {
    ensureFrameRules(details.tabId, details.frameId)
  }
})

function ensureFrameRules(tabId: number, frameId: number) {
  const rules = getTaskRulesForTab(tabId)
  if (!rules) return
  const sendRules = () => {
    chrome.tabs
      .sendMessage(tabId, { type: MSG.INJECT_HOOK, rules }, { frameId })
      .catch(() => {})
  }
  sendRules()
  setTimeout(sendRules, 600) // 兜底：内容脚本注册晚于 commit 时重发规则
}

// 收集各 frame 录制的原始动作，按时间合并后生成可重放步骤
async function collectRecording(tabId: number): Promise<Step[]> {
  let frames: chrome.webNavigation.GetAllFrameResultDetails[] = []
  try {
    frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? []
  } catch {
    frames = []
  }
  const results = await Promise.all(
    frames.map((f) =>
      chrome.tabs
        .sendMessage(tabId, { type: MSG.RECORD_STOP }, { frameId: f.frameId })
        .catch(() => null),
    ),
  )
  const actions: RawAction[] = []
  for (const r of results) {
    if (r && Array.isArray(r.actions)) actions.push(...(r.actions as RawAction[]))
  }
  actions.sort((a, b) => a.at - b.at)
  return finalizeSteps(actions)
}

chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
  const m = msg as { type?: string; payload?: Record<string, unknown> }
  switch (m?.type) {
    case MSG.GET_STATUS: {
      void loadSettings().then((settings) => {
        const state = getRuntimeState()
        sendResponse({
          ...state,
          logBuffer: logger.recent(500),
          serverConfigured: !!settings.server.baseUrl,
          concurrency: settings.concurrency,
          queueSizes: queueSizes(),
        })
      })
      break
    }
    case MSG.START_TASK: {
      void requestRun(String(m.payload?.taskId ?? ''), 'manual').then((ok) =>
        sendResponse({ ok }),
      )
      break
    }
    case MSG.STOP_TASK: {
      void stopTask(String(m.payload?.taskId ?? '')).then(() => sendResponse({ ok: true }))
      break
    }
    case MSG.CAPTURE: {
      onCapture(sender.tab?.id, sender.frameId, m.payload as CapturePayload)
      sendResponse({ ok: true })
      break
    }
    case MSG.CAPTURE_UNMATCHED: {
      onUnmatched(sender.tab?.id, m.payload as { url?: string; method?: string; contentType?: string })
      sendResponse({ ok: true })
      break
    }
    case MSG.HOOK_ACK: {
      const p = m.payload as { rules?: number; url?: string }
      logger.info('capture', `hook 已激活（${p.rules ?? 0} 条规则）`, `frame=${sender.frameId ?? 0} url=${p.url ?? ''}`)
      sendResponse({ ok: true })
      break
    }
    case MSG.TRUSTED_CLICK: {
      const tabId = sender.tab?.id
      const p = m.payload as { x?: number; y?: number }
      if (tabId === undefined || p.x === undefined || p.y === undefined) {
        sendResponse({ ok: false, error: '参数缺失' })
        break
      }
      void (async () => {
        try {
          await attachDebugger(tabId)
          await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: p.x!,
            y: p.y!,
            button: 'none',
          })
          await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mousePressed',
            x: p.x!,
            y: p.y!,
            button: 'left',
            clickCount: 1,
          })
          await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
            type: 'mouseReleased',
            x: p.x!,
            y: p.y!,
            button: 'left',
            clickCount: 1,
          })
          sendResponse({ ok: true })
        } catch (e) {
          sendResponse({ ok: false, error: String(e) })
        }
      })()
      break
    }
    case MSG.GET_TAB_RULES: {
      // 内容脚本启动时主动拉取当前任务的采集规则
      const rules = getTaskRulesForTab(sender.tab?.id)
      sendResponse({ rules: rules ?? [] })
      break
    }
    case MSG.STEP_PROGRESS: {
      const p = m.payload as {
        taskId?: string
        stepIndex?: number
        stepType?: string
        ok?: boolean
        message?: string
      }
      const label = `步骤${(p.stepIndex ?? 0) + 1} ${p.stepType ?? ''} ${p.ok ? '成功' : '失败'}`
      if (p.ok) logger.info('page', label, p.message, p.taskId)
      else logger.warn('page', label, p.message, p.taskId)
      sendResponse({ ok: true })
      break
    }
    case MSG.GET_TASKS: {
      void loadTasks().then((tasks) => sendResponse({ ok: true, tasks }))
      break
    }
    case MSG.SAVE_TASKS: {
      const tasks = (m.payload?.tasks as Task[] | undefined) ?? []
      void saveTasks(tasks)
        .then(() => resyncAlarms(tasks))
        .then(() => sendResponse({ ok: true }))
      break
    }
    case MSG.SAVE_SETTINGS: {
      const settings = m.payload?.settings as GlobalSettings | undefined
      if (!settings) {
        sendResponse({ ok: false, error: '缺少配置' })
        break
      }
      void saveSettings(settings).then(() => {
        refreshSettings(settings)
        sendResponse({ ok: true })
      })
      break
    }
    case MSG.GET_RECORDING_STATE: {
      sendResponse({ recording: recordingTabs.has(sender.tab?.id ?? -1) })
      break
    }
    case MSG.RECORD_START: {
      const tabId = (m.payload as { tabId?: number } | undefined)?.tabId
      if (!tabId) {
        sendResponse({ ok: false, error: '缺少 tabId' })
        break
      }
      // 广播到所有 frame：录制期间用户可能在主页面或 iframe 内操作
      recordingTabs.add(tabId)
      void saveRecordingTabs()
      chrome.tabs
        .sendMessage(tabId, { type: m.type })
        .then((res) => sendResponse(res))
        .catch((e: unknown) => {
          logger.warn('system', `录制指令未送达标签页 ${tabId}: ${m.type}`, String(e))
          sendResponse({
            ok: false,
            error: '内容脚本未响应：请确认已在 chrome://extensions 中「重新加载」扩展后重试',
          })
        })
      break
    }
    case MSG.RECORD_STOP: {
      const tabId = (m.payload as { tabId?: number } | undefined)?.tabId
      if (!tabId) {
        sendResponse({ ok: false, error: '缺少 tabId' })
        break
      }
      recordingTabs.delete(tabId)
      void saveRecordingTabs()
      void collectRecording(tabId).then((steps) => sendResponse({ ok: true, steps }))
      break
    }
    default: {
      sendResponse({ ok: false, error: 'unknown message' })
    }
  }
  return true
})

logger.info('system', '后台服务已启动')
