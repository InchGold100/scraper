// 全局配置与任务数据模型 —— 所有模块共享的结构定义

export type StepType =
  | 'waitElement'
  | 'input'
  | 'click'
  | 'select'
  | 'wait'
  | 'scroll'
  | 'waitNetworkIdle'
  | 'waitUrlChange'
  | 'pickDate'

export interface Step {
  id: string
  type: StepType
  /** CSS 选择器，或 XPath（以 xpath:: 前缀标识） */
  selector?: string
  /** input 文本 / select 值 / wait 秒数 / scroll 距离(px) */
  value?: string
  timeoutSec?: number
  /** 动作所在 frame 的 URL（录制生成）；为空表示主 frame */
  frameUrl?: string
  /** 步骤分组名称（管理用，不影响执行顺序） */
  group?: string
}

export interface CaptureRule {
  id: string
  /** 接口名称（展示用，随采集记录上报） */
  name?: string
  /** 接口标识：稳定编码，随采集记录上报（ruleCode），后端据此识别接口做解析 */
  code?: string
  /** 通配符 * 匹配，或以 /pattern/flags 形式写正则 */
  urlPattern: string
  /** 留空匹配所有方法 */
  method?: string
  responseType: 'json' | 'text' | 'blob'
  /** 超过该大小的响应体截断（字节），0 表示不限制 */
  maxSizeBytes: number
  enabled: boolean
}

export interface PageConfig {
  id: string
  name: string
  url: string
  /** 页面加载完成后的固定停留采集时间（秒） */
  waitAfterLoadSec: number
  /** 首次加载完成后 N 秒自动刷新一次（部分站点首次加载 token 失效需刷新），0/空表示不刷新 */
  reloadAfterLoadSec?: number
  steps: Step[]
  /** 步骤分组名称（有序，用于编辑器分组展示） */
  stepGroups?: string[]
  /** 分组执行顺序：sequential 顺序 / random 乱序（每次随机打乱分组顺序） */
  stepGroupMode?: 'sequential' | 'random'
  captureRules: CaptureRule[]
  /** 依赖页面可见性的站点需要前台执行 */
  needForeground?: boolean
}

export interface ScheduleConfig {
  mode: 'manual' | 'daily-random' | 'interval'
  /** daily-random：每日在该窗口内随机触发一次，格式 HH:mm */
  timeWindow?: { start: string; end: string }
  /** interval：间隔分钟数 */
  intervalMinutes?: number
  /** 仅允许执行时段（错峰），如 23:00-06:00，格式 HH:mm */
  allowedHours?: { start: string; end: string }
}

export interface SessionConfig {
  checkEnabled: boolean
  checkType: 'url-contains' | 'element-exists' | 'probe-api'
  /** url 特征 / 选择器 / 探针接口路径 */
  checkValue: string
  recovery: 'wait-manual' | 'auto-relogin' | 'retry-only'
  /** auto-relogin 时重放的登录步骤（录制生成） */
  reloginSteps?: Step[]
  retryCount?: number
  retryIntervalMin?: number
}

export interface Task {
  id: string
  name: string
  /** 站点标识，用于同站串行调度 */
  siteKey: string
  enabled: boolean
  schedule: ScheduleConfig
  pages: PageConfig[]
  session: SessionConfig
  /** 步骤间随机停顿区间（秒），未配置默认 1~5 */
  stepInterval?: { minSec: number; maxSec: number }
  /** 真实事件模式：通过 CDP 派发真实鼠标事件（对合成事件不响应的组件使用） */
  trustedEvents?: boolean
}

export interface ServerConfig {
  baseUrl: string
  token: string
  dataEndpoint: string
  logsEndpoint: string
  filesEndpoint: string
  timeoutMs: number
  maxRetries: number
  /** 单条响应体上报上限（字节） */
  maxBodySize: number
}

export interface GlobalSettings {
  clientId: string
  server: ServerConfig
  /** 同时执行的任务数上限 */
  concurrency: number
  /** 上报攒批条数 */
  batchSize: number
  /** 上报攒批间隔（秒） */
  batchIntervalSec: number
  /** 日志上报范围：all 全部 / task-alerts 任务事件+告警 / alerts 仅告警 */
  logUploadLevel?: 'all' | 'task-alerts' | 'alerts'
}

export interface CaptureRecord {
  recordId: string
  taskId: string
  taskName: string
  siteKey: string
  pageUrl: string
  apiUrl: string
  method: string
  statusCode: number
  responseBody: string
  responseType: 'json' | 'text' | 'blob'
  /** 请求入参（POST body 等），超上限截断 */
  requestBody?: string
  /** 命中的接口名称（规则配置的 name） */
  ruleName?: string
  /** 命中的接口标识（规则配置的 code），后端据此识别接口 */
  ruleCode?: string
  capturedAt: string
}

export type LogLevel = 'info' | 'warn' | 'error'
export type LogCategory = 'task' | 'page' | 'capture' | 'upload' | 'session' | 'system'

export interface LogEntry {
  logId: string
  level: LogLevel
  category: LogCategory
  taskId?: string
  message: string
  detail?: string
  loggedAt: string
}
