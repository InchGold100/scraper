// 后台消息通信封装

export function send(
  type: string,
  payload?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return chrome.runtime.sendMessage({ type, payload }) as Promise<Record<string, unknown>>
}
