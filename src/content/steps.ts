import { resolveDateTemplates, sleep } from '../shared/utils'
import type { Step } from '../shared/types'

export interface StepProgress {
  stepIndex: number
  stepType: string
  ok: boolean
  message?: string
}

export interface StepRunResult {
  ok: boolean
  error?: string
  failedStepIndex?: number
}

type ProgressCallback = (p: StepProgress) => void

const DEFAULT_TIMEOUT_SEC = 15

// 默认步骤间随机操作间隔（秒），任务可配置覆盖
const DEFAULT_INTERVAL = { minSec: 1, maxSec: 5 }

// 展开菜单/树容器内的元素优先（解决重复文本：如「信息披露」既是子项又是顶层菜单）
function expandedContextBonus(el: Element): number {
  return el.closest(
    '[role="treeitem"][aria-expanded="true"], .el-sub-menu.is-opened, [class*="menu"][class*="open"]',
  )
    ? -1000
    : 0
}

function resolveElement(selector: string): Element | null {
  if (selector.startsWith('text::')) {
    return resolveByText(selector.slice('text::'.length))
  }
  if (selector.startsWith('xpath::')) {
    const xpath = selector.slice('xpath::'.length)
    try {
      const isTextXpath = selector.includes('text()')
      if (!isTextXpath) {
        return document.evaluate(
          xpath,
          document,
          null,
          XPathResult.FIRST_ORDERED_NODE_TYPE,
          null,
        ).singleNodeValue as Element | null
      }
      // 文本 XPath：逐个候选打分——可见优先、展开菜单内的优先，解决重复文本误配
      const snapshot = document.evaluate(
        xpath,
        document,
        null,
        XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
        null,
      )
      let best: Element | null = null
      let bestScore = Infinity
      for (let i = 0; i < snapshot.snapshotLength; i++) {
        const el = snapshot.snapshotItem(i) as Element
        let score = expandedContextBonus(el)
        if (!isVisible(el)) score += 5000
        if (score < bestScore) {
          best = el
          bestScore = score
        }
      }
      return best
    } catch {
      return null
    }
  }
  try {
    return document.querySelector(selector)
  } catch {
    return null
  }
}

// 按可见文本定位元素（text:: 选择器）：优先文本完全一致，其次包含；
// 优先子元素少的节点（菜单项等），隐藏元素（如未展开的弹层）自动排除
function resolveByText(query: string): Element | null {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
  const q = norm(query)
  if (!q) return null
  let best: Element | null = null
  let bestScore = Infinity
  const candidates = document.querySelectorAll('span, a, li, div, button, label, td')
  const limit = Math.min(candidates.length, 4000)
  for (let i = 0; i < limit; i++) {
    const el = candidates[i]
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) continue
    const t = norm(el.textContent ?? '')
    if (!t || t.length > 40 || !t.includes(q)) continue
    let score = el.children.length * 10
    if (t !== q) score += 100
    score += expandedContextBonus(el)
    if (score < bestScore) {
      best = el
      bestScore = score
    }
  }
  return best
}

function isVisible(el: Element | null): boolean {
  if (!el) return false
  const r = el.getBoundingClientRect()
  return r.width > 0 && r.height > 0
}

// 菜单/树容器内的元素（用于判断点击是否为展开型切换）
function isMenuToggle(el: Element): boolean {
  return !!el.closest('[role="treeitem"], .el-menu, .el-sub-menu, [class*="menu"], [class*="tree"]')
}

// 含标题与子项的子菜单/树容器（点击项与下一步目标共同的祖先）
function submenuContainerOf(el: Element): Element | null {
  return el.closest(
    '[role="treeitem"], .el-sub-menu, .el-submenu, li[class*="menu"], li[class*="tree"]',
  )
}

// 后台标签页的 setTimeout 会被节流，等待类步骤用 MutationObserver 驱动 + 间隔兜底 + 截止时间判断
function waitForElement(selector: string, timeoutMs: number): Promise<Element> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    let done = false
    let hiddenSince = 0
    const mo = new MutationObserver(check)
    const iv = setInterval(check, 500)
    function check() {
      if (done) return
      const now = Date.now()
      const el = resolveElement(selector)
      // 必须可见才算找到：折叠菜单里的隐藏项存在但不可交互
      if (el && isVisible(el)) {
        done = true
        mo.disconnect()
        clearInterval(iv)
        resolve(el)
        return
      }
      if (el) {
        // 元素存在但隐藏（如被点收起的菜单项）：快速失败，交给上层自愈/重试，不干等整个超时
        if (hiddenSince === 0) hiddenSince = now
        else if (now - hiddenSince > 5000) {
          done = true
          mo.disconnect()
          clearInterval(iv)
          reject(new Error(`元素存在但不可见: ${selector} | 执行frame=${location.href}`))
          return
        }
      } else {
        hiddenSince = 0
      }
      if (now >= deadline) {
        done = true
        mo.disconnect()
        clearInterval(iv)
        reject(
          new Error(
            `等待元素超时: ${selector} | 执行frame=${location.href} | 页面可见文本: ${textSnapshot()} | 输入框: ${inputSnapshot()}`,
          ),
        )
      }
    }
    mo.observe(document.documentElement, { childList: true, subtree: true })
    check()
  })
}

// 超时诊断：收集页面可见的短文本，判断目标区域是否已渲染
function textSnapshot(): string {
  try {
    const texts = new Set<string>()
    const candidates = document.querySelectorAll('body *')
    const limit = Math.min(candidates.length, 3000)
    for (let i = 0; i < limit && texts.size < 20; i++) {
      const el = candidates[i]
      if (el.children.length > 0) continue
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) continue
      const t = (el.textContent ?? '').trim()
      if (t && t.length < 30) texts.add(t)
    }
    return [...texts].join(' | ')
  } catch {
    return '(快照不可用)'
  }
}

// 超时诊断：列出页面实际存在的表单控件（含 placeholder），用于定位日期输入框等
function inputSnapshot(): string {
  try {
    const list = Array.from(
      document.querySelectorAll('input, select, textarea'),
    ).slice(0, 15)
    const parts = list
      .map((el) => {
        const i = el as HTMLInputElement
        const tag = el.tagName.toLowerCase()
        const type = (i.type || '').trim()
        const ph = (i.placeholder || '').trim()
        const name = (i.name || '').trim()
        return `${tag}${type ? `[type=${type}]` : ''}${ph ? `[placeholder="${ph}"]` : ''}${name ? `[name="${name}"]` : ''}`
      })
      .filter((s) => s.length > 0)
    return parts.length ? parts.join(' , ') : '(无输入框)'
  } catch {
    return '(不可用)'
  }
}

// SPA 站点的 URL 变化不触发导航事件，只能轮询 href
function waitForUrlChange(timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const original = location.href
    const deadline = Date.now() + timeoutMs
    const iv = setInterval(() => {
      if (location.href !== original) {
        clearInterval(iv)
        resolve()
      } else if (Date.now() >= deadline) {
        clearInterval(iv)
        reject(new Error('等待URL变化超时'))
      }
    }, 500)
  })
}

// 通过 PerformanceObserver 监听资源请求，静默 quietMs 视为网络空闲
export function waitForNetworkIdle(quietMs: number, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = performance.now()
    const deadline = start + timeoutMs
    let timer: number | undefined
    let settled = false

    function cleanup() {
      po.disconnect()
      clearInterval(iv)
      if (timer !== undefined) clearTimeout(timer)
    }
    function finish(fn: () => void) {
      if (settled) return
      settled = true
      cleanup()
      fn()
    }
    function resetTimer() {
      if (timer !== undefined) clearTimeout(timer)
      timer = window.setTimeout(() => finish(resolve), quietMs)
    }
    const po = new PerformanceObserver(() => {
      resetTimer()
    })
    const iv = setInterval(() => {
      if (performance.now() >= deadline) finish(() => reject(new Error('等待网络空闲超时')))
    }, 500)
    po.observe({ type: 'resource', buffered: false })
    resetTimer()
  })
}

// React/Vue 受控组件需要用原生 setter 写入才能被框架感知
function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype
  const desc = Object.getOwnPropertyDescriptor(proto, 'value')
  desc?.set?.call(el, value)
}

// 真实事件点击：计算元素在视口中的绝对坐标（同源 iframe 逐层累加），
// 交给后台用 chrome.debugger 派发真实鼠标事件（isTrusted=true）
async function trustedClickAt(el: Element): Promise<void> {
  const rect = el.getBoundingClientRect()
  let x = rect.left + rect.width / 2
  let y = rect.top + rect.height / 2
  try {
    let win: Window | null = window
    while (win && win.frameElement) {
      const fr = (win.frameElement as HTMLElement).getBoundingClientRect()
      x += fr.left
      y += fr.top
      win = win.parent
    }
  } catch {
    throw new Error('跨源 frame 无法计算真实事件坐标')
  }
  const res = await chrome.runtime.sendMessage({
    type: 'zngh:trustedClick',
    payload: { x: Math.round(x), y: Math.round(y) },
  })
  if (!res?.ok) throw new Error(`真实事件点击失败: ${String(res?.error ?? '未知')}`)
}

async function clickElement(selector: string, trusted = false) {
  const el = resolveElement(selector)
  if (!el) throw new Error(`未找到元素: ${selector}`)
  el.scrollIntoView({ block: 'center', behavior: 'instant' })
  const rect = el.getBoundingClientRect()
  if (rect.width === 0 && rect.height === 0) throw new Error(`元素不可见: ${selector}`)
  if (trusted) {
    await trustedClickAt(el)
    await sleep(250)
    return
  }
  const x = rect.left + rect.width / 2
  const y = rect.top + rect.height / 2
  const opts: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX: x,
    clientY: y,
    button: 0,
  }
  // 先模拟悬停：不少菜单（如 Element UI 横向子菜单）靠 mouseenter 展开，
  // 录制时悬停打开了菜单但只录到了点击，回放必须补上悬停
  el.dispatchEvent(new PointerEvent('pointerover', opts))
  el.dispatchEvent(new MouseEvent('mouseover', opts))
  el.dispatchEvent(new MouseEvent('mouseenter', { ...opts, bubbles: false }))
  el.dispatchEvent(new MouseEvent('mousemove', opts))
  el.dispatchEvent(new PointerEvent('pointerdown', opts))
  el.dispatchEvent(new MouseEvent('mousedown', opts))
  el.dispatchEvent(new PointerEvent('pointerup', opts))
  el.dispatchEvent(new MouseEvent('mouseup', opts))
  ;(el as HTMLElement).click()
}

async function fillInput(selector: string, value: string) {
  const el = resolveElement(selector)
  if (!el) throw new Error(`未找到元素: ${selector}`)
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) {
    throw new Error(`元素不是输入框: ${selector}`)
  }
  const resolved = resolveDateTemplates(value)
  // 先直接赋值（普通输入框最快路径）
  setNativeValue(el, resolved)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
  // 再模拟人工键入一遍（日期选择器等只响应键盘输入的组件需要）
  await typeText(el, resolved)
  // 正确性校验：最终值必须包含目标值的关键内容（数字部分），否则说明组件未接受输入
  const digits = (s: string) => s.replace(/\D/g, '')
  if (!digits(el.value).includes(digits(resolved))) {
    throw new Error(`输入值未生效: 期望=${resolved} 实际=${el.value}（组件未接受程序化输入）`)
  }
}

// 模拟人工键盘录入：聚焦 → 清空 → 逐字符 keydown/input/keyup → 回车 → 失焦
async function typeText(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  try {
    el.focus()
    setNativeValue(el, '')
    el.dispatchEvent(new Event('input', { bubbles: true }))
    await sleep(50)
    for (const ch of value) {
      const keyOpts: KeyboardEventInit = { key: ch, bubbles: true, cancelable: true }
      el.dispatchEvent(new KeyboardEvent('keydown', keyOpts))
      setNativeValue(el, (el.value ?? '') + ch)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new KeyboardEvent('keyup', keyOpts))
      await sleep(30)
    }
    el.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    el.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    el.blur()
  } catch {
    // 键入失败不影响步骤结果（已尝试过直接赋值）
  }
}

function selectOption(selector: string, value: string) {
  const el = resolveElement(selector)
  if (!el) throw new Error(`未找到元素: ${selector}`)
  if (!(el instanceof HTMLSelectElement)) throw new Error(`元素不是下拉框: ${selector}`)
  setNativeValue(el, resolveDateTemplates(value))
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function scrollStep(value?: string) {
  if (value === 'bottom') {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
  } else {
    const px = Number(value) || 500
    window.scrollBy({ top: px, behavior: 'instant' })
  }
}

async function executeStep(step: Step, timeoutMs: number, trusted = false) {
  switch (step.type) {
    case 'waitElement':
      await waitForElement(step.selector ?? '', timeoutMs)
      break
    case 'wait':
      await sleep((Number(step.value) || 0) * 1000)
      break
    case 'click':
      await clickElement(step.selector ?? '', trusted)
      break
    case 'input':
      await fillInput(step.selector ?? '', step.value ?? '')
      break
    case 'select':
      selectOption(step.selector ?? '', step.value ?? '')
      break
    case 'scroll':
      scrollStep(step.value)
      break
    case 'waitNetworkIdle':
      await waitForNetworkIdle(800, timeoutMs)
      break
    case 'waitUrlChange':
      await waitForUrlChange(timeoutMs)
      break
    case 'pickDate':
      await pickDate(step.selector ?? '', step.value ?? '', trusted)
      break
  }
}

// 日期选择：打开日历面板 → 翻到目标月份 → 点击日期格。
// 单日期选择器的输入框不接受程序化输入（模型不提交），点日历走组件自身提交逻辑最可靠。
// 值支持范围写法：{{D+1}}~{{D+10}}（依次点击起止两个日期格，适用于范围选择器）
function visiblePickerPanel(): HTMLElement | null {
  const panels = document.querySelectorAll<HTMLElement>(
    '.el-picker-panel, .el-date-picker, [class*="picker-panel"]',
  )
  for (const p of Array.from(panels)) {
    if (p.getBoundingClientRect().width > 0 && p.getBoundingClientRect().height > 0) return p
  }
  return null
}

// 面板未打开时的诊断：列出页面上所有疑似面板/弹层类元素的实际类名
function panelDiagnostics(): string {
  try {
    const list: string[] = []
    const candidates = document.querySelectorAll<HTMLElement>(
      '[class*="picker"], [class*="panel"], [class*="popper"], [class*="calendar"], [class*="date-picker"], [class*="dropdown"]',
    )
    for (const c of Array.from(candidates)) {
      const r = c.getBoundingClientRect()
      if (r.width > 0 && r.height > 0 && list.length < 10) {
        const cls = typeof c.className === 'string' ? c.className : ''
        list.push(cls.slice(0, 60))
      }
    }
    return list.length ? list.join(' | ') : '(无)'
  } catch {
    return '(不可用)'
  }
}

async function pickDate(selector: string, value: string, trusted = false) {
  const el = resolveElement(selector)
  if (!el) throw new Error(`未找到元素: ${selector}`)
  const resolved = resolveDateTemplates(value)
  const targets: Date[] = []
  for (const p of resolved.split('~').map((s) => s.trim())) {
    const m = p.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!m) throw new Error(`日期格式应为 yyyy-MM-dd: ${p}`)
    targets.push(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  }

  let panel = visiblePickerPanel()
  if (!panel) {
    if (trusted) {
      await trustedClickAt(el)
      await sleep(400)
    } else {
      // 完整事件序列打开：focus + mousedown/mouseup/click
      el.scrollIntoView({ block: 'center', behavior: 'instant' })
      const rect = el.getBoundingClientRect()
      const opts: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
        button: 0,
      }
      ;(el as HTMLElement).focus()
      el.dispatchEvent(new MouseEvent('mousedown', opts))
      el.dispatchEvent(new MouseEvent('mouseup', opts))
      el.dispatchEvent(new MouseEvent('click', opts))
      await sleep(400)
      panel = visiblePickerPanel()
      // 兜底：点击包裹的日期编辑器容器
      if (!panel) {
        const wrapper = el.closest('.el-date-editor')
        if (wrapper) {
          wrapper.dispatchEvent(new MouseEvent('mousedown', opts))
          wrapper.dispatchEvent(new MouseEvent('mouseup', opts))
          wrapper.dispatchEvent(new MouseEvent('click', opts))
        }
      }
    }
  }
  const deadline = Date.now() + 5000
  while (!panel && Date.now() < deadline) {
    await sleep(300)
    panel = visiblePickerPanel()
  }
  if (!panel) {
    throw new Error(`日期面板未打开 | 疑似面板元素: ${panelDiagnostics()}`)
  }

  // 面板当前视图从今天起算；每选完一个日期更新视图基准（范围跨月时按上一个日期推算）
  let viewDate = new Date()
  for (const target of targets) {
    const monthsDiff =
      (target.getFullYear() - viewDate.getFullYear()) * 12 +
      (target.getMonth() - viewDate.getMonth())
    const btn =
      monthsDiff >= 0
        ? panel.querySelector<HTMLElement>('.el-icon-arrow-right')
        : panel.querySelector<HTMLElement>('.el-icon-arrow-left')
    for (let i = 0; i < Math.abs(monthsDiff); i++) {
      if (!btn) break
      if (trusted) await trustedClickAt(btn)
      else btn.click()
      await sleep(250)
    }

    const dayStr = String(target.getDate())
    const cell = Array.from(panel.querySelectorAll<HTMLElement>('td.available')).find(
      (td) => td.querySelector('span')?.textContent?.trim() === dayStr,
    )
    if (!cell) {
      throw new Error(
        `面板中未找到日期格: ${target.getFullYear()}-${target.getMonth() + 1}-${dayStr}`,
      )
    }
    const span = cell.querySelector('span') ?? cell
    if (trusted) {
      await trustedClickAt(span)
    } else {
      span.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      span.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      span.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    }
    await sleep(300)
    viewDate = target
  }
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  await sleep(200)
}

/** 供后台探测某 frame 内是否存在目标元素（frame 自愈用） */
export function checkElementExists(selector: string): boolean {
  return !!resolveElement(selector)
}

// 同一页面上的步骤序列串行执行，避免并发指令互相干扰
let stepQueue: Promise<unknown> = Promise.resolve()

export function runSteps(
  steps: Step[],
  onProgress?: ProgressCallback,
  interval?: { minSec?: number; maxSec?: number },
  trustedEvents = false,
): Promise<StepRunResult> {
  const intv = {
    minSec: interval?.minSec ?? DEFAULT_INTERVAL.minSec,
    maxSec: interval?.maxSec ?? DEFAULT_INTERVAL.maxSec,
  }
  const minMs = Math.max(0, intv.minSec) * 1000
  const maxMs = Math.max(minMs, intv.maxSec * 1000)
  const run = async (): Promise<StepRunResult> => {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]
      // 状态感知：菜单类点击若已展开（下一步等待的元素已可见），跳过点击避免切换收起。
      // 仅对文本类选择器生效——层级路径可能匹配到无关的可见元素，会造成误判
      if (step.type === 'click' && step.selector) {
        const clickEl = resolveElement(step.selector)
        const next = steps[i + 1]
        const isTextSelector = (s: string) =>
          s.startsWith('text::') || (s.startsWith('xpath::') && s.includes('text()'))
        if (
          clickEl &&
          isMenuToggle(clickEl) &&
          isTextSelector(step.selector) &&
          next?.type === 'waitElement' &&
          next.selector &&
          isTextSelector(next.selector)
        ) {
          // 仅当下一步目标确实由本次点击的展开动作揭示（位于点击项所属子菜单容器内）才跳过。
          // 只凭「目标文本可见」判断会把同名的无关元素（如顶层菜单「信息披露」）误认为子项已展开
          const nextEl = resolveElement(next.selector)
          const container = submenuContainerOf(clickEl)
          if (nextEl && isVisible(nextEl) && container && container.contains(nextEl)) {
            onProgress?.({
              stepIndex: i,
              stepType: step.type,
              ok: true,
              message: '目标已展开，跳过点击',
            })
            continue
          }
        }
      }
      const timeoutMs = (step.timeoutSec ?? DEFAULT_TIMEOUT_SEC) * 1000
      try {
        await executeStep(step, timeoutMs, trustedEvents)
        onProgress?.({ stepIndex: i, stepType: step.type, ok: true })
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e)
        onProgress?.({ stepIndex: i, stepType: step.type, ok: false, message })
        return { ok: false, error: message, failedStepIndex: i }
      }
      // 仅点击类步骤（如查询）后随机停顿：输入/切换条件等步骤无需等待
      if (i < steps.length - 1 && step.type === 'click') {
        await sleep(minMs + Math.random() * (maxMs - minMs))
      }
    }
    return { ok: true }
  }
  const result = stepQueue.then(run, run)
  stepQueue = result.catch(() => undefined)
  return result
}
