export function uid(prefix = ''): string {
  return prefix + crypto.randomUUID()
}

export function nowIso(): string {
  return new Date().toISOString()
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 通配符(*)或正则(/pattern/flags)形式的 URL 匹配。注意：hook-main.ts 内有一份同步实现。 */
export function matchUrlPattern(pattern: string, url: string): boolean {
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

/**
 * 相对日期模板：{{D}} 今天、{{D+1}} 明天、{{D-1}} 昨天、{{D±N}} 任意偏移。
 * 执行时替换为本地日期 yyyy-MM-dd，如 "{{D+1}}~{{D+10}}" → "2026-09-23~2026-10-02"。
 */
export function resolveDateTemplates(value: string): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return value.replace(/\{\{D([+-]\d+)?\}\}/g, (_m, offset) => {
    const d = new Date()
    d.setDate(d.getDate() + Number(offset || 0))
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  })
}
