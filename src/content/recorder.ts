import type { RawAction } from '../shared/finalize'

// 录制模式：监听人工操作（点击/输入/下拉/滚动），返回带时间戳与 frame URL 的原始动作。
// 每个 frame 的录制器独立工作；停止时由后台合并各 frame 动作并生成可重放步骤（shared/finalize.ts）。

const IGNORE_ATTR = 'data-zngh-ignore'
const INPUT_DEBOUNCE_MS = 800
const SCROLL_DEBOUNCE_MS = 600
const SCROLL_THRESHOLD = 200

let recording = false
let raw: RawAction[] = []
let badge: HTMLDivElement | null = null
let pendingInput: { el: Element; value: string; timer: number } | null = null
let scrollState: { lastY: number; acc: number; timer: number; bottom: boolean } | null = null

export function isRecording(): boolean {
  return recording
}

export function startRecording() {
  if (recording) return
  recording = true
  raw = []
  document.addEventListener('click', onClick, true)
  document.addEventListener('input', onInput, true)
  document.addEventListener('change', onChange, true)
  window.addEventListener('scroll', onScroll, true)
  showBadge()
}

export function stopRecording(): RawAction[] {
  if (!recording) return []
  recording = false
  document.removeEventListener('click', onClick, true)
  document.removeEventListener('input', onInput, true)
  document.removeEventListener('change', onChange, true)
  window.removeEventListener('scroll', onScroll, true)
  flushPendingInput()
  flushScroll()
  hideBadge()
  const actions = [...raw]
  raw = []
  return actions
}

function isIgnored(el: Element): boolean {
  return !!el.closest(`[${IGNORE_ATTR}]`)
}

function onClick(e: MouseEvent) {
  if (!recording) return
  const el = e.target as Element
  if (!(el instanceof Element) || isIgnored(el)) return
  raw.push({ kind: 'click', selector: generateSelector(el), at: Date.now(), frameUrl: location.href })
  updateBadge()
}

function onInput(e: Event) {
  if (!recording) return
  const el = e.target as Element
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return
  if (isIgnored(el)) return
  if (pendingInput) clearTimeout(pendingInput.timer)
  pendingInput = {
    el,
    value: el.value,
    timer: window.setTimeout(flushPendingInput, INPUT_DEBOUNCE_MS),
  }
}

function flushPendingInput() {
  if (!pendingInput) return
  const { el, value } = pendingInput
  pendingInput = null
  if (el.isConnected) {
    raw.push({
      kind: 'input',
      selector: generateSelector(el),
      value,
      at: Date.now(),
      frameUrl: location.href,
    })
    updateBadge()
  }
}

function onChange(e: Event) {
  if (!recording) return
  const el = e.target as Element
  if (!(el instanceof HTMLSelectElement)) return // checkbox/radio 由 click 覆盖
  if (isIgnored(el)) return
  raw.push({
    kind: 'select',
    selector: generateSelector(el),
    value: el.value,
    at: Date.now(),
    frameUrl: location.href,
  })
  updateBadge()
}

function onScroll() {
  if (!recording) return
  const y = window.scrollY
  if (!scrollState) scrollState = { lastY: y, acc: 0, timer: 0, bottom: false }
  scrollState.acc += y - scrollState.lastY
  scrollState.lastY = y
  scrollState.bottom = y + window.innerHeight >= document.documentElement.scrollHeight - 80
  clearTimeout(scrollState.timer)
  scrollState.timer = window.setTimeout(flushScroll, SCROLL_DEBOUNCE_MS)
}

function flushScroll() {
  if (!scrollState) return
  const { acc, bottom } = scrollState
  scrollState = null
  if (bottom) {
    raw.push({ kind: 'scroll', value: 'bottom', at: Date.now(), frameUrl: location.href })
    updateBadge()
  } else if (Math.abs(acc) > SCROLL_THRESHOLD) {
    raw.push({
      kind: 'scroll',
      value: String(Math.round(acc)),
      at: Date.now(),
      frameUrl: location.href,
    })
    updateBadge()
  }
}

// ---- 选择器生成：id → 稳定 class 组合 → 文本 XPath → 层级路径 ----

function isUnique(sel: string, el: Element): boolean {
  try {
    if (sel.startsWith('xpath::')) {
      const result = document.evaluate(
        sel.slice('xpath::'.length),
        document,
        null,
        XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
        null,
      )
      return result.snapshotLength === 1 && result.snapshotItem(0) === el
    }
    const matches = document.querySelectorAll(sel)
    return matches.length === 1 && matches[0] === el
  } catch {
    return false
  }
}

function isDynamicClass(c: string): boolean {
  return (
    /^(is|has)-/.test(c) ||
    /(^|-)(active|focus(ed)?|hover|selected|disabled|checked|open|show|hide|visible)$/.test(c) ||
    c.length > 50
  )
}

function stableClasses(el: Element): string[] {
  return Array.from(el.classList).filter((c) => !isDynamicClass(c))
}

function textXPath(el: Element): string | null {
  const text = (el.textContent ?? '').trim().slice(0, 30)
  if (!text) return null
  const tag = el.tagName.toLowerCase()
  if (text.includes("'") && text.includes('"')) return null
  const literal = text.includes("'") ? `"${text}"` : `'${text}'`
  return `xpath:://${tag}[contains(normalize-space(text()), ${literal})]`
}

function hierarchicalPath(el: Element): string {
  const parts: string[] = []
  let cur: Element | null = el
  let depth = 0
  while (cur && cur !== document.body && depth < 6) {
    if (cur.id) {
      parts.unshift(`#${CSS.escape(cur.id)}`)
      break
    }
    let part = cur.tagName.toLowerCase()
    const parent: Element | null = cur.parentElement
    if (parent) {
      const siblings = Array.from(parent.children).filter(
        (s) => s.tagName === (cur as Element).tagName,
      )
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(cur as Element) + 1})`
    }
    parts.unshift(part)
    cur = parent
    depth++
  }
  return parts.join(' > ')
}

function generateSelector(el: Element): string {
  if (el.id) return `#${CSS.escape(el.id)}`
  // 表单控件优先用 placeholder/name 属性定位（日期选择器等常用且稳定）
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  ) {
    const attrSel = (attr: string) => {
      const v = (el.getAttribute(attr) ?? '').replace(/"/g, '\\"')
      return `${el.tagName.toLowerCase()}[${attr}="${v}"]`
    }
    const ph = (el as HTMLInputElement).placeholder
    if (ph) {
      const sel = attrSel('placeholder')
      if (isUnique(sel, el)) return sel
    }
    const name = (el as HTMLInputElement).name
    if (name) {
      const sel = attrSel('name')
      if (isUnique(sel, el)) return sel
    }
  }
  const classes = stableClasses(el)
  if (classes.length) {
    const classSel = classes.map((c) => `.${CSS.escape(c)}`).join('')
    if (isUnique(classSel, el)) return classSel
    const tagSel = `${el.tagName.toLowerCase()}${classSel}`
    if (isUnique(tagSel, el)) return tagSel
  }
  const xpath = textXPath(el)
  if (xpath && isUnique(xpath, el)) return xpath
  // 弹层/下拉/树节点/菜单项内的元素：层级路径对动态渲染的结构不可靠，优先用可见文本定位
  if (
    el.closest(
      '.el-popper, .el-select-dropdown, .el-dropdown-menu, .el-menu--popup, [class*="dropdown"], [role="treeitem"], .el-menu-item, .el-sub-menu, [role="menuitem"]',
    )
  ) {
    const text = (el.textContent ?? '').trim().slice(0, 30)
    if (text) return `text::${text}`
  }
  return hierarchicalPath(el)
}

// ---- 录制指示浮标 ----

function showBadge() {
  badge = document.createElement('div')
  badge.setAttribute(IGNORE_ATTR, '')
  badge.textContent = '录制中 · 0 步'
  Object.assign(badge.style, {
    position: 'fixed',
    top: '12px',
    right: '12px',
    zIndex: '2147483647',
    background: '#f56c6c',
    color: '#fff',
    padding: '6px 12px',
    borderRadius: '4px',
    fontSize: '13px',
    pointerEvents: 'none',
    boxShadow: '0 2px 8px rgba(0,0,0,.3)',
  })
  document.documentElement.appendChild(badge)
}

function updateBadge() {
  if (badge) badge.textContent = `录制中 · ${raw.length} 步`
}

function hideBadge() {
  badge?.remove()
  badge = null
}
