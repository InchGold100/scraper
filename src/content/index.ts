import { MAIN_WORLD_CHANNEL, MSG } from '../shared/constants'
import type { CaptureRule, Step } from '../shared/types'
import { checkElementExists, runSteps, waitForNetworkIdle } from './steps'
import { startRecording, stopRecording } from './recorder'

// 隔离世界桥接：转发后台指令到 MAIN world hook，回传采集数据到后台，
// 在本页执行操作步骤，并支持录制人工操作生成步骤配置。

// 启动即主动向后台索要当前任务的采集规则：
// 任务页面（尤其 iframe）可能在规则广播到达前就发出首个请求，
// 由 frame 自己拉规则能把竞态窗口缩到最小
void chrome.runtime
  .sendMessage({ type: MSG.GET_TAB_RULES })
  .then((res) => {
    const rules = (res as { rules?: CaptureRule[] }).rules
    if (rules?.length) {
      window.postMessage({ channel: MAIN_WORLD_CHANNEL, type: 'SET_RULES', rules }, '*')
    }
  })
  .catch(() => {})

// 录制自启动：frame 加载时若本标签页正在录制，自动开启本 frame 的录制器。
// 覆盖「录制期间 SW 被回收导致录制状态丢失、新加载 iframe 收不到启动指令」的场景
void chrome.runtime
  .sendMessage({ type: MSG.GET_RECORDING_STATE })
  .then((res) => {
    if ((res as { recording?: boolean }).recording) startRecording()
  })
  .catch(() => {})

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  const m = msg as {
    type?: string
    rules?: CaptureRule[]
    steps?: Step[]
    taskId?: string
    interval?: { minSec?: number; maxSec?: number }
    trustedEvents?: boolean
  }
  switch (m.type) {
    case MSG.INJECT_HOOK: {
      window.postMessage(
        { channel: MAIN_WORLD_CHANNEL, type: 'SET_RULES', rules: m.rules ?? [] },
        '*',
      )
      sendResponse({ ok: true })
      return false
    }
    case MSG.RUN_STEPS: {
      const taskId = m.taskId
      void runSteps(
        m.steps ?? [],
        (p) => {
          void chrome.runtime
            .sendMessage({ type: MSG.STEP_PROGRESS, payload: { ...p, taskId } })
            .catch(() => {})
        },
        m.interval,
        m.trustedEvents ?? false,
      ).then((result) => sendResponse(result))
      return true // 步骤执行跨多个事件循环，异步响应
    }
    case MSG.WAIT_NETWORK_IDLE: {
      const timeoutSec = (m as { timeoutSec?: number }).timeoutSec ?? 20
      void waitForNetworkIdle(800, timeoutSec * 1000)
        .then(() => sendResponse({ ok: true }))
        .catch((e: unknown) =>
          sendResponse({ ok: false, error: e instanceof Error ? e.message : String(e) }),
        )
      return true // 异步响应
    }
    case MSG.CHECK_ELEMENT: {
      const selector = (m as { selector?: string }).selector ?? ''
      sendResponse({ ok: true, found: checkElementExists(selector) })
      return false
    }
    case MSG.RECORD_START: {
      startRecording()
      sendResponse({ ok: true })
      return false
    }
    case MSG.RECORD_STOP: {
      sendResponse({ ok: true, actions: stopRecording() })
      return false
    }
    case MSG.PULL_HOOK_STATS: {
      // 向 MAIN world 请求统计，等 hook 回复后异步响应
      let timer: number | undefined
      const onMsg = (ev: MessageEvent) => {
        const d = ev.data as { channel?: string; type?: string; payload?: unknown }
        if (!d || d.channel !== MAIN_WORLD_CHANNEL || d.type !== 'HOOK_STATS') return
        window.removeEventListener('message', onMsg)
        if (timer !== undefined) clearTimeout(timer)
        sendResponse({ ok: true, stats: d.payload })
      }
      timer = window.setTimeout(() => {
        window.removeEventListener('message', onMsg)
        sendResponse({ ok: false })
      }, 1500)
      window.addEventListener('message', onMsg)
      window.postMessage({ channel: MAIN_WORLD_CHANNEL, type: 'PULL_STATS' }, '*')
      return true // 异步响应
    }
    default:
      return false
  }
})

window.addEventListener('message', (ev) => {
  if (ev.source !== window) return
  const d = ev.data as { channel?: string; type?: string; payload?: unknown }
  if (!d || d.channel !== MAIN_WORLD_CHANNEL) return
  if (d.type === 'CAPTURE') {
    void chrome.runtime.sendMessage({ type: MSG.CAPTURE, payload: d.payload }).catch(() => {})
  } else if (d.type === 'UNMATCHED') {
    void chrome.runtime
      .sendMessage({ type: MSG.CAPTURE_UNMATCHED, payload: d.payload })
      .catch(() => {})
  } else if (d.type === 'HOOK_ACK') {
    void chrome.runtime.sendMessage({ type: MSG.HOOK_ACK, payload: d.payload }).catch(() => {})
  }
})
