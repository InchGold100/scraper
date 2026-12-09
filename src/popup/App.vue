<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { MSG } from '../shared/constants'

interface Status {
  activeTasks?: { taskName: string; status: string; captureCount: number }[]
  queuedTasks?: string[]
  queueSizes?: { data: number; logs: number; files: number }
  serverConfigured?: boolean
}

const status = ref<Status | null>(null)
let timer: number | undefined

async function refresh() {
  const res = (await chrome.runtime.sendMessage({ type: MSG.GET_STATUS })) as Status
  status.value = res
}

function openOptions() {
  void chrome.runtime.openOptionsPage()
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
  <div class="popup">
    <div class="title-row">
      <h3>数据采集助手</h3>
      <el-tag :type="status?.serverConfigured ? 'success' : 'danger'" size="small">
        {{ status?.serverConfigured ? '已配置' : '未配置' }}
      </el-tag>
    </div>
    <div class="stats">
      <span>活跃任务 {{ status?.activeTasks?.length ?? 0 }}</span>
      <span>排队 {{ status?.queuedTasks?.length ?? 0 }}</span>
      <span>待传 数据{{ status?.queueSizes?.data ?? 0 }}/日志{{ status?.queueSizes?.logs ?? 0 }}/文件{{ status?.queueSizes?.files ?? 0 }}</span>
    </div>
    <el-table v-if="status?.activeTasks?.length" :data="status.activeTasks" size="small" max-height="180">
      <el-table-column prop="taskName" label="任务" min-width="120" />
      <el-table-column prop="status" label="状态" width="110" />
      <el-table-column prop="captureCount" label="采集" width="60" />
    </el-table>
    <div class="actions">
      <el-button size="small" type="primary" @click="openOptions">打开配置页</el-button>
    </div>
  </div>
</template>

<style>
.popup {
  width: 360px;
  padding: 12px;
  box-sizing: border-box;
}
.title-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.title-row h3 {
  margin: 0;
}
.stats {
  display: flex;
  gap: 10px;
  margin: 8px 0;
  color: #606266;
  font-size: 12px;
  flex-wrap: wrap;
}
.actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}
</style>
