// 消息类型与存储键常量

export const MSG = {
  GET_STATUS: 'zngh:getStatus',
  START_TASK: 'zngh:startTask',
  STOP_TASK: 'zngh:stopTask',
  INJECT_HOOK: 'zngh:injectHook',
  CAPTURE: 'zngh:capture',
  CAPTURE_UNMATCHED: 'zngh:captureUnmatched',
  HOOK_ACK: 'zngh:hookAck',
  PULL_HOOK_STATS: 'zngh:pullHookStats',
  GET_TAB_RULES: 'zngh:getTabRules',
  PUSH_LOG: 'zngh:pushLog',
  RUN_STEPS: 'zngh:runSteps',
  STEP_PROGRESS: 'zngh:stepProgress',
  WAIT_NETWORK_IDLE: 'zngh:waitNetworkIdle',
  CHECK_ELEMENT: 'zngh:checkElement',
  TRUSTED_CLICK: 'zngh:trustedClick',
  RECORD_START: 'zngh:recordStart',
  RECORD_STOP: 'zngh:recordStop',
  GET_RECORDING_STATE: 'zngh:getRecordingState',
  GET_TASKS: 'zngh:getTasks',
  SAVE_TASKS: 'zngh:saveTasks',
  SAVE_SETTINGS: 'zngh:saveSettings',
} as const

export const STORAGE_KEYS = {
  SETTINGS: 'settings',
  TASKS: 'tasks',
  CHECKPOINT_PREFIX: 'ck-',
} as const

export const ALARMS = {
  HEARTBEAT: 'heartbeat',
  TASK_PREFIX: 'task-',
  RETRY_PREFIX: 'retry-',
  SESSION_WATCH_PREFIX: 'session-watch-',
  UPLOAD_FLUSH: 'upload-flush',
  UPLOAD_RETRY: 'upload-retry',
} as const

/** 主世界 hook 与隔离世界桥接的 postMessage 通道名 */
export const MAIN_WORLD_CHANNEL = '__zngh_scraper__'
