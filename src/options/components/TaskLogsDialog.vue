<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { MSG } from '../../shared/constants'
import { send } from '../api'
import { downloadText, formatDateTime } from '../format'
import type { LogEntry, LogLevel, Task } from '../../shared/types'

// 单任务日志查看对话框：从本机日志缓冲中筛选该任务的日志

const props = defineProps<{ visible: boolean; task: Task | null }>()
const emit = defineEmits<{ (e: 'update:visible', v: boolean): void }>()

const logs = ref<LogEntry[]>([])
const level = ref<LogLevel | ''>('')
let timer: number | undefined

function levelTag(l: LogLevel): 'success' | 'warning' | 'info' | 'danger' {
  if (l === 'error') return 'danger'
  if (l === 'warn') return 'warning'
  return 'info'
}

const filtered = computed(() =>
  level.value ? logs.value.filter((l) => l.level === level.value) : logs.value,
)

function exportLogs() {
  if (!filtered.value.length) {
    ElMessage.warning('没有可导出的日志')
    return
  }
  const text = filtered.value
    .map(
      (l) =>
        `[${formatDateTime(l.loggedAt)}] [${l.level}] [${l.category}] ${l.message ?? ''}${l.detail ? ' | ' + l.detail : ''}`,
    )
    .join('\n')
  downloadText(
    `任务日志-${props.task?.name ?? '未知'}-${new Date().toISOString().slice(0, 10)}.txt`,
    text,
  )
  ElMessage.success(`已导出 ${filtered.value.length} 条日志`)
}

async function refresh() {
  if (!props.task) return
  const res = await send(MSG.GET_STATUS)
  const all = (res?.logBuffer as LogEntry[] | undefined) ?? []
  logs.value = all.filter((l) => l.taskId === props.task?.id)
}

watch(
  () => props.visible,
  (v) => {
    if (v) {
      void refresh()
      timer = window.setInterval(() => void refresh(), 3000)
    } else if (timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  },
)

onUnmounted(() => {
  if (timer !== undefined) clearInterval(timer)
})
</script>

<template>
  <el-dialog
    :model-value="visible"
    :title="`任务日志 - ${task?.name ?? ''}`"
    width="920px"
    top="5vh"
    @update:model-value="(v: boolean) => emit('update:visible', v)"
  >
    <div class="toolbar">
      <span class="hint">最近 {{ logs.length }} 条（本机日志缓冲，3 秒自动刷新）</span>
      <div class="toolbar-right">
        <el-select v-model="level" clearable placeholder="全部级别" size="small" style="width: 130px">
          <el-option value="info" label="info" />
          <el-option value="warn" label="warn" />
          <el-option value="error" label="error" />
        </el-select>
        <el-button size="small" @click="exportLogs">导出文本</el-button>
      </div>
    </div>
    <el-table :data="filtered" size="small" max-height="520" empty-text="暂无该任务的日志">
      <el-table-column label="时间" width="170">
        <template #default="{ row }">{{ formatDateTime(row.loggedAt) }}</template>
      </el-table-column>
      <el-table-column label="级别" width="80">
        <template #default="{ row }">
          <el-tag :type="levelTag(row.level)" size="small">{{ row.level }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="category" label="分类" width="90" />
      <el-table-column prop="message" label="内容" min-width="220" />
      <el-table-column prop="detail" label="详情" min-width="200" show-overflow-tooltip />
    </el-table>
    <template #footer>
      <el-button @click="emit('update:visible', false)">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}
.toolbar-right {
  display: flex;
  gap: 8px;
  align-items: center;
}
.hint {
  color: #909399;
  font-size: 12px;
}
</style>
