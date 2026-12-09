<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { MSG } from '../../shared/constants'
import { send } from '../api'
import { downloadText, formatDateTime } from '../format'
import type { LogEntry, LogLevel, Task } from '../../shared/types'

const logs = ref<LogEntry[]>([])
const tasks = ref<Task[]>([])
const level = ref<LogLevel | ''>('')
const taskFilter = ref('') // '' 全部 / 'system' 系统日志 / taskId 指定任务
const keyword = ref('')
let timer: number | undefined

function levelTag(l: LogLevel): 'success' | 'warning' | 'info' | 'danger' {
  if (l === 'error') return 'danger'
  if (l === 'warn') return 'warning'
  return 'info'
}

function taskLabel(taskId?: string): string {
  if (!taskId) return '系统'
  return tasks.value.find((t) => t.id === taskId)?.name ?? taskId
}

const filtered = computed(() =>
  logs.value.filter((l) => {
    if (level.value && l.level !== level.value) return false
    if (taskFilter.value === 'system') {
      if (l.taskId) return false
    } else if (taskFilter.value && l.taskId !== taskFilter.value) {
      return false
    }
    if (keyword.value.trim()) {
      const kw = keyword.value.trim().toLowerCase()
      const hay = `${l.message ?? ''} ${l.detail ?? ''} ${taskLabel(l.taskId)}`.toLowerCase()
      if (!hay.includes(kw)) return false
    }
    return true
  }),
)

async function refresh() {
  const res = await send(MSG.GET_STATUS)
  logs.value = (res?.logBuffer as LogEntry[] | undefined) ?? []
}

async function loadTasks() {
  const res = await send(MSG.GET_TASKS)
  tasks.value = (res?.tasks as Task[] | undefined) ?? []
}

function exportLogs() {
  if (!filtered.value.length) {
    ElMessage.warning('没有可导出的日志')
    return
  }
  const text = filtered.value
    .map(
      (l) =>
        `[${formatDateTime(l.loggedAt)}] [${l.level}] [${l.category}] [${taskLabel(l.taskId)}] ${l.message ?? ''}${l.detail ? ' | ' + l.detail : ''}`,
    )
    .join('\n')
  downloadText(`操作日志-${new Date().toISOString().slice(0, 10)}.txt`, text)
  ElMessage.success(`已导出 ${filtered.value.length} 条日志`)
}

onMounted(() => {
  void loadTasks()
  void refresh()
  timer = window.setInterval(() => void refresh(), 3000)
})
onUnmounted(() => {
  if (timer !== undefined) clearInterval(timer)
})
</script>

<template>
  <div class="head">
    <h2>操作日志</h2>
    <div class="filters">
      <el-select v-model="taskFilter" clearable placeholder="全部任务" style="width: 180px">
        <el-option v-for="t in tasks" :key="t.id" :label="t.name" :value="t.id" />
        <el-option label="系统日志（无任务）" value="system" />
      </el-select>
      <el-input v-model="keyword" placeholder="关键字搜索" clearable style="width: 180px" />
      <el-select v-model="level" clearable placeholder="全部级别" style="width: 130px">
        <el-option value="info" label="info" />
        <el-option value="warn" label="warn" />
        <el-option value="error" label="error" />
      </el-select>
      <el-button size="small" @click="exportLogs">导出文本</el-button>
    </div>
  </div>
  <p class="hint">
    显示本机最近 {{ logs.length }} 条日志（共 {{ filtered.length }} 条符合筛选）；服务器侧日志按「日志上报范围」配置推送。
  </p>
  <el-table :data="filtered" size="small" max-height="600" empty-text="暂无日志">
    <el-table-column label="时间" width="170">
      <template #default="{ row }">{{ formatDateTime(row.loggedAt) }}</template>
    </el-table-column>
    <el-table-column label="级别" width="80">
      <template #default="{ row }">
        <el-tag :type="levelTag(row.level)" size="small">{{ row.level }}</el-tag>
      </template>
    </el-table-column>
    <el-table-column prop="category" label="分类" width="90" />
    <el-table-column label="任务" width="180" show-overflow-tooltip>
      <template #default="{ row }">{{ taskLabel(row.taskId) }}</template>
    </el-table-column>
    <el-table-column prop="message" label="内容" min-width="240" />
    <el-table-column prop="detail" label="详情" min-width="180" show-overflow-tooltip />
  </el-table>
</template>

<style scoped>
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.filters {
  display: flex;
  gap: 8px;
}
.hint {
  color: #909399;
  font-size: 12px;
}
</style>
