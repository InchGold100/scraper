<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { MSG } from '../../shared/constants'
import { send } from '../api'
import { formatDateTime } from '../format'
import type { LogEntry } from '../../shared/types'

interface ActiveTask {
  taskId: string
  taskName: string
  siteKey: string
  status: string
  currentPageIndex: number
  captureCount: number
  startedAt: string
  needForeground: boolean
}

const state = ref<{
  activeTasks?: ActiveTask[]
  queuedTasks?: string[]
  queueSizes?: { data: number; logs: number; files: number }
  serverConfigured?: boolean
  logBuffer?: LogEntry[]
} | null>(null)
let timer: number | undefined

function statusTag(s: string): 'success' | 'warning' | 'info' | 'danger' {
  if (s === 'running') return 'success'
  if (s === 'waiting-session') return 'warning'
  if (s === 'waiting-retry') return 'info'
  return 'danger'
}

async function refresh() {
  state.value = (await send(MSG.GET_STATUS)) as typeof state.value
}

onMounted(() => {
  void refresh()
  timer = window.setInterval(() => void refresh(), 3000)
})
onUnmounted(() => {
  if (timer !== undefined) clearInterval(timer)
})
</script>

<template>
  <h2>运行状态</h2>
  <el-descriptions :column="4" border>
    <el-descriptions-item label="服务器配置">
      <el-tag :type="state?.serverConfigured ? 'success' : 'danger'">
        {{ state?.serverConfigured ? '已配置' : '未配置' }}
      </el-tag>
    </el-descriptions-item>
    <el-descriptions-item label="活跃任务">{{ state?.activeTasks?.length ?? 0 }}</el-descriptions-item>
    <el-descriptions-item label="排队任务">{{ state?.queuedTasks?.length ?? 0 }}</el-descriptions-item>
    <el-descriptions-item label="待传队列">
      数据 {{ state?.queueSizes?.data ?? 0 }} / 日志 {{ state?.queueSizes?.logs ?? 0 }} / 文件
      {{ state?.queueSizes?.files ?? 0 }}
    </el-descriptions-item>
  </el-descriptions>

  <h3>活跃任务</h3>
  <el-table :data="state?.activeTasks ?? []" size="small" empty-text="无活跃任务">
    <el-table-column prop="taskName" label="任务" min-width="140" />
    <el-table-column label="状态" width="130">
      <template #default="{ row }">
        <el-tag :type="statusTag(row.status)">{{ row.status }}</el-tag>
      </template>
    </el-table-column>
    <el-table-column prop="currentPageIndex" label="当前页" width="80" />
    <el-table-column prop="captureCount" label="采集数" width="80" />
    <el-table-column label="前台" width="70">
      <template #default="{ row }">{{ row.needForeground ? '是' : '否' }}</template>
    </el-table-column>
    <el-table-column label="开始时间" width="170">
      <template #default="{ row }">{{ formatDateTime(row.startedAt) }}</template>
    </el-table-column>
  </el-table>

  <h3>最近日志</h3>
  <el-table :data="state?.logBuffer ?? []" size="small" max-height="360">
    <el-table-column label="时间" width="170">
      <template #default="{ row }">{{ formatDateTime(row.loggedAt) }}</template>
    </el-table-column>
    <el-table-column prop="level" label="级别" width="70" />
    <el-table-column prop="category" label="分类" width="90" />
    <el-table-column prop="message" label="内容" />
  </el-table>
</template>
