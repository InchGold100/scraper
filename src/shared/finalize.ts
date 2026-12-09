import type { Step } from './types'
import { uid } from './utils'

// 录制动作后处理：多 frame 的原始动作按时间合并后，统一生成可重放步骤。
// 规则：元素动作前插入 waitElement、点击后插入 waitNetworkIdle、
// 动作间隔超过 5 秒插入 wait（上限 10 秒）、点击后 2 秒内对同一 frame 同一元素输入视为聚焦点击而丢弃。
// 生成的步骤携带 frameUrl，执行时路由到对应 frame 重放。

export interface RawAction {
  kind: 'click' | 'input' | 'select' | 'scroll'
  selector?: string
  value?: string
  at: number
  /** 动作发生时所在 frame 的 URL */
  frameUrl: string
}

export function finalizeSteps(actions: RawAction[]): Step[] {
  const out: Step[] = []
  for (let i = 0; i < actions.length; i++) {
    const a = actions[i]
    const prev = actions[i - 1]
    const next = actions[i + 1]

    // 点击后 2 秒内对同一 frame 同一元素输入 → 该点击只是聚焦，丢弃
    if (
      a.kind === 'click' &&
      next &&
      next.kind === 'input' &&
      next.selector === a.selector &&
      next.frameUrl === a.frameUrl &&
      next.at - a.at < 2000
    ) {
      continue
    }

    // 动作前插入等待元素（同 frame 同选择器去重）
    const lastOut = out[out.length - 1]
    if (
      a.selector &&
      !(
        lastOut?.type === 'waitElement' &&
        lastOut.selector === a.selector &&
        lastOut.frameUrl === a.frameUrl
      )
    ) {
      out.push({
        id: uid('step-'),
        type: 'waitElement',
        selector: a.selector,
        timeoutSec: 8,
        frameUrl: a.frameUrl,
      })
    }

    // 动作间隔超过 5 秒插入等待（上限 10 秒）
    if (prev && a.at - prev.at > 5000) {
      out.push({
        id: uid('step-'),
        type: 'wait',
        value: String(Math.min(10, Math.round((a.at - prev.at) / 1000))),
      })
    }

    out.push({
      id: uid('step-'),
      type: a.kind === 'input' ? 'input' : a.kind,
      selector: a.selector,
      value: a.value,
      frameUrl: a.frameUrl,
    })

    // 点击后插入等待网络空闲（快速连续操作除外），跟随点击所在 frame
    if (a.kind === 'click' && (!next || next.at - a.at >= 1500)) {
      out.push({ id: uid('step-'), type: 'waitNetworkIdle', timeoutSec: 15, frameUrl: a.frameUrl })
    }
  }
  return out
}
