// 注入页面 MAIN world 的接口响应拦截脚本。
// 约束：必须零运行时依赖自包含（主世界注入不能 import 共享模块），
// 与隔离世界桥接仅通过 window.postMessage。
// matchUrlPattern 与 shared/utils.ts 中的实现保持同步。
import type { CaptureRule } from '../shared/types'

;(() => {
  const CHANNEL = '__zngh_scraper__'
  const FLAG = '__znghHookInstalled'
  const w = window as unknown as Record<string, unknown> & { [FLAG]?: boolean }
  if (w[FLAG]) return
  w[FLAG] = true

  let rules: CaptureRule[] = []

  function matchUrlPattern(pattern: string, url: string): boolean {
    if (pattern.startsWith('/') && pattern.lastIndexOf('/') > 0) {
      const m = pattern.match(/^\/(.+)\/([a-z]*)$/)
      if (m) {
        try {
          return new RegExp(m[1], m[2]).test(url)
        } catch {
          return false
        }
      }
    }
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')
    try {
      return new RegExp(`^${escaped}$`).test(url)
    } catch {
      return false
    }
  }

  function matchedRule(url: string, method: string): CaptureRule | undefined {
    return rules.find(
      (r) =>
        r.enabled &&
        (!r.method || r.method.toUpperCase() === method.toUpperCase()) &&
        matchUrlPattern(r.urlPattern, url),
    )
  }

  type Kind = 'json' | 'text' | 'blob'

  function kindFromContentType(ct: string): Kind {
    if (/json/i.test(ct)) return 'json'
    if (/excel|spreadsheet|octet-stream|zip|pdf/i.test(ct)) return 'blob'
    return 'text'
  }

  function post(payload: unknown) {
    window.postMessage({ channel: CHANNEL, type: 'CAPTURE', payload }, '*')
  }

  // 请求入参序列化（同步）：GET 查询参数已含在 URL 中，这里主要处理 POST body
  function serializeRequestBody(body: unknown): string | undefined {
    if (body === undefined || body === null) return undefined
    if (typeof body === 'string') return body
    if (body instanceof URLSearchParams) return body.toString()
    if (body instanceof FormData) {
      const parts: string[] = []
      body.forEach((v, k) => parts.push(`${k}=${typeof v === 'string' ? v : '[二进制]'}`))
      return parts.join('&')
    }
    if (body instanceof Blob) return `[二进制 ${body.size} 字节]`
    if (body instanceof ArrayBuffer) return `[二进制 ${body.byteLength} 字节]`
    try {
      return JSON.stringify(body)
    } catch {
      return String(body)
    }
  }

  function emit(
    url: string,
    method: string,
    status: number,
    kind: Kind,
    body: string,
    contentType: string,
    requestBody?: string,
  ) {
    interceptedTotal++
    const abs = absoluteUrl(url)
    const rule = matchedRule(abs, method)
    recentRequests.push(`${method} ${abs} ${rule ? '命中' : '未匹配'}`)
    if (recentRequests.length > 5) recentRequests.shift()
    if (rule) {
      matchedTotal++
      post({
        pageUrl: location.href,
        url: abs,
        method,
        status,
        kind,
        body,
        contentType,
        requestBody,
        ruleName: rule.name,
        ruleCode: rule.code,
        capturedAt: new Date().toISOString(),
      })
      return
    }
    if (rules.length === 0) {
      // 规则尚未下发（iframe 刚加载的窗口期）：缓冲请求，规则到达后补判补发
      if (buffered.length < MAX_BUFFERED) {
        buffered.push({
          pageUrl: location.href,
          url: abs,
          method,
          status,
          kind,
          body: body.length > MAX_BUFFER_BODY ? body.slice(0, MAX_BUFFER_BODY) : body,
          contentType,
          requestBody,
          capturedAt: new Date().toISOString(),
        })
      }
      return
    }
    reportUnmatched(abs, method, contentType)
  }

  // 规则下发前的请求缓冲（补判用）
  const MAX_BUFFERED = 10
  const MAX_BUFFER_BODY = 512 * 1024
  interface BufferedRequest {
    pageUrl: string
    url: string
    method: string
    status: number
    kind: Kind
    body: string
    contentType: string
    requestBody?: string
    capturedAt: string
  }
  let buffered: BufferedRequest[] = []

  // 页面可能以相对路径调用接口（如 /px-xxx/getData），统一解析为绝对 URL 再匹配
  function absoluteUrl(url: string): string {
    try {
      return new URL(url, location.href).href
    } catch {
      return url
    }
  }

  // 诊断：报告被拦截但未匹配任何规则的请求（每页最多 8 条去重，供后台日志排查规则配置）
  const MAX_UNMATCHED = 8
  let unmatchedCount = 0
  const reportedUnmatched = new Set<string>()
  // 请求统计：拦截总数、命中总数、最近 5 条（含匹配状态），供页面结束时的统计日志
  let interceptedTotal = 0
  let matchedTotal = 0
  const recentRequests: string[] = []

  function reportUnmatched(url: string, method: string, contentType: string) {
    if (!rules.length || unmatchedCount >= MAX_UNMATCHED) return
    const key = `${method} ${url}`
    if (reportedUnmatched.has(key)) return
    reportedUnmatched.add(key)
    unmatchedCount++
    window.postMessage(
      { channel: CHANNEL, type: 'UNMATCHED', payload: { url, method, contentType } },
      '*',
    )
  }

  function bytesToBase64(bytes: Uint8Array): string {
    let binary = ''
    const CHUNK = 0x8000
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
    }
    return btoa(binary)
  }

  async function blobToBase64(blob: Blob): Promise<string> {
    const buf = await blob.arrayBuffer()
    return bytesToBase64(new Uint8Array(buf))
  }

  // ---- fetch 拦截 ----
  const origFetch = window.fetch
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
    const method = (init?.method || 'GET').toUpperCase()
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const requestBody = serializeRequestBody(init?.body ?? (input instanceof Request ? input.body : undefined))
    const resp = await origFetch(input, init)
    try {
      if (resp && typeof resp.clone === 'function') {
        const clone = resp.clone()
        const ct = clone.headers.get('content-type') || ''
        const kind = kindFromContentType(ct)
        if (kind === 'blob') {
          const buf = await clone.arrayBuffer()
          emit(url, method, clone.status, kind, bytesToBase64(new Uint8Array(buf)), ct, requestBody)
        } else {
          emit(url, method, clone.status, kind, await clone.text(), ct, requestBody)
        }
      }
    } catch {
      // 捕获失败不影响页面自身逻辑
    }
    return resp
  }

  // ---- XHR 拦截 ----
  const OrigXHR = w.XMLHttpRequest as typeof XMLHttpRequest

  function ZnghXHR(this: XMLHttpRequest) {
    const xhr = new OrigXHR()
    let url = ''
    let method = 'GET'
    const origOpen = xhr.open
    const origSend = xhr.send

    xhr.open = function (m: string, u: string | URL, ...rest: unknown[]) {
      method = m.toUpperCase()
      url = String(u)
      return origOpen.call(xhr, m, u, ...(rest as [boolean, string?, string?]))
    }

    xhr.send = function (...args: unknown[]) {
      const requestBody = serializeRequestBody(args[0])
      xhr.addEventListener('load', () => {
        try {
          const ct = xhr.getResponseHeader('content-type') || ''
          const kind = kindFromContentType(ct)
          if (kind === 'blob' && xhr.response instanceof Blob) {
            void blobToBase64(xhr.response).then((b64) =>
              emit(url, method, xhr.status, kind, b64, ct, requestBody),
            )
          } else {
            const body =
              xhr.responseType === 'json' ? JSON.stringify(xhr.response) : xhr.responseText
            emit(url, method, xhr.status, kind, body, ct, requestBody)
          }
        } catch {
          // 忽略捕获异常
        }
      })
      return origSend.apply(xhr, args as Parameters<typeof origSend>)
    }

    return xhr
  }
  ZnghXHR.prototype = OrigXHR.prototype
  Object.assign(ZnghXHR, OrigXHR)
  w.XMLHttpRequest = ZnghXHR as unknown as typeof XMLHttpRequest

  // ---- 采集规则下发 ----
  window.addEventListener('message', (ev) => {
    const d = ev.data as { channel?: string; type?: string; rules?: CaptureRule[] }
    if (!d || d.channel !== CHANNEL) return
    if (d.type === 'SET_RULES') {
      const nextRules = d.rules ?? []
      const rulesChanged = JSON.stringify(nextRules) !== JSON.stringify(rules)
      rules = nextRules
      if (rulesChanged) {
        unmatchedCount = 0
        reportedUnmatched.clear()
        interceptedTotal = 0
        matchedTotal = 0
        recentRequests.length = 0
        // 补判规则下发前缓冲的请求，命中则补发采集
        for (const b of buffered) {
          const rule = matchedRule(b.url, b.method)
          if (rule) {
            matchedTotal++
            post({ ...b, ruleName: rule.name, ruleCode: rule.code })
          }
        }
        buffered = []
      }
      // 激活确认：让后台日志能看到每个 frame 的 hook 状态与规则数
      window.postMessage(
        { channel: CHANNEL, type: 'HOOK_ACK', payload: { rules: rules.length, url: location.href } },
        '*',
      )
    } else if (d.type === 'PULL_STATS') {
      window.postMessage(
        {
          channel: CHANNEL,
          type: 'HOOK_STATS',
          payload: {
            intercepted: interceptedTotal,
            matched: matchedTotal,
            rules: rules.length,
            recent: [...recentRequests],
          },
        },
        '*',
      )
    }
  })
})()
