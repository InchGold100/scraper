<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { MSG } from '../../shared/constants'
import { send } from '../api'
import type { Task } from '../../shared/types'
import { uid } from '../../shared/utils'
import TaskEditor from './TaskEditor.vue'
import TaskLogsDialog from '../components/TaskLogsDialog.vue'

const tasks = ref<Task[]>([])
const editorVisible = ref(false)
const editing = ref<Task | null>(null)
const logsVisible = ref(false)
const logTask = ref<Task | null>(null)

async function load() {
  const res = await send(MSG.GET_TASKS)
  tasks.value = (res?.tasks as Task[] | undefined) ?? []
}

function scheduleLabel(t: Task): string {
  const s = t.schedule
  if (s.mode === 'manual') return '手动'
  if (s.mode === 'daily-random') return `每日 ${s.timeWindow?.start ?? '?'}-${s.timeWindow?.end ?? '?'} 随机`
  return `每 ${s.intervalMinutes ?? 0} 分钟`
}

function newTask(): Task {
  return {
    id: uid('task-'),
    name: '新任务',
    siteKey: '',
    enabled: true,
    schedule: { mode: 'manual' },
    pages: [],
    session: { checkEnabled: false, checkType: 'url-contains', checkValue: '', recovery: 'wait-manual' },
  }
}

function openCreate() {
  editing.value = newTask()
  editorVisible.value = true
}

function openEdit(t: Task) {
  editing.value = JSON.parse(JSON.stringify(t)) as Task
  editorVisible.value = true
}

async function persist() {
  await send(MSG.SAVE_TASKS, { tasks: JSON.parse(JSON.stringify(tasks.value)) })
}

async function onSaved(t: Task) {
  const idx = tasks.value.findIndex((x) => x.id === t.id)
  if (idx >= 0) tasks.value[idx] = t
  else tasks.value.push(t)
  await persist()
  ElMessage.success('任务已保存，调度已更新')
  editorVisible.value = false
}

async function remove(t: Task) {
  await ElMessageBox.confirm(`确认删除任务「${t.name}」？`, '提示', { type: 'warning' })
  tasks.value = tasks.value.filter((x) => x.id !== t.id)
  await persist()
}

async function toggleEnabled(t: Task) {
  await persist()
  ElMessage.success(
    t.enabled ? '任务已启用（按配置自动执行）' : '任务已停用（停止定时执行，仍可手动执行）',
  )
}

async function runNow(t: Task) {
  const res = await send(MSG.START_TASK, { taskId: t.id })
  if (res?.ok) ElMessage.success('任务已入队，立即执行一次')
  else ElMessage.warning('任务已在执行或排队中')
}

async function stop(t: Task) {
  await send(MSG.STOP_TASK, { taskId: t.id })
  ElMessage.success('已发送停止指令')
}

function openLogs(t: Task) {
  logTask.value = t
  logsVisible.value = true
}

function exportTask(t: Task) {  const data = {
    version: 1,
    type: 'task',
    exportedAt: new Date().toISOString(),
    tasks: [JSON.parse(JSON.stringify(t))],
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `任务-${t.name}-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
  ElMessage.success(`任务「${t.name}」已导出`)
}

const importInput = ref<HTMLInputElement>()

async function importTasks(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    const data = JSON.parse(text) as { tasks?: unknown } | Record<string, unknown>
    let incoming: Task[]
    if (Array.isArray(data.tasks)) {
      incoming = data.tasks as Task[]
    } else if (data && typeof data === 'object' && 'id' in data && 'name' in data) {
      incoming = [data as unknown as Task]
    } else {
      throw new Error('文件格式不正确（需 tasks 数组或单个任务对象）')
    }
    const names = new Set(tasks.value.map((t) => t.name))
    const imported: Task[] = []
    for (const t of incoming) {
      if (!t?.name || !Array.isArray(t?.pages)) continue
      const copy = JSON.parse(JSON.stringify(t)) as Task
      copy.id = uid('task-')
      if (names.has(copy.name)) {
        let n = 1
        while (names.has(`${copy.name}(${n})`)) n++
        copy.name = `${copy.name}(${n})`
      }
      names.add(copy.name)
      imported.push(copy)
    }
    if (!imported.length) throw new Error('未找到有效任务')
    tasks.value.push(...imported)
    await persist()
    ElMessage.success(
      `导入 ${imported.length} 个任务（重名自动改名）${imported.length < incoming.length ? '，部分无效条目已跳过' : ''}`,
    )
  } catch (err) {
    ElMessage.error(`导入失败: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    input.value = ''
  }
}

onMounted(load)
</script>

<template>
  <div class="head">
    <h2>任务管理</h2>
    <div>
      <el-button @click="importInput?.click()">导入任务</el-button>
      <el-button type="primary" @click="openCreate">新建任务</el-button>
      <input ref="importInput" type="file" accept=".json" style="display: none" @change="importTasks" />
    </div>
  </div>
  <el-table :data="tasks" size="small" empty-text="暂无任务，点击「新建任务」创建">
    <el-table-column prop="name" label="任务名称" width="120" show-overflow-tooltip />
    <el-table-column prop="siteKey" label="站点标识" width="110" show-overflow-tooltip />
    <el-table-column label="调度" width="190">
      <template #default="{ row }">{{ scheduleLabel(row as Task) }}</template>
    </el-table-column>
    <el-table-column label="页面数" width="70">
      <template #default="{ row }">{{ row.pages?.length ?? 0 }}</template>
    </el-table-column>
    <el-table-column label="启用" width="70">
      <template #default="{ row }">
        <el-switch v-model="row.enabled" @change="toggleEnabled(row as Task)" />
      </template>
    </el-table-column>
    <el-table-column label="操作" width="380" fixed="right">
      <template #default="{ row }">
        <el-button size="small" type="primary" @click="runNow(row as Task)">执行</el-button>
        <el-button size="small" type="warning" @click="stop(row as Task)">停止</el-button>
        <el-button size="small" @click="openEdit(row as Task)">编辑</el-button>
        <el-button size="small" @click="exportTask(row as Task)">导出</el-button>
        <el-button size="small" @click="openLogs(row as Task)">日志</el-button>
        <el-button size="small" type="danger" @click="remove(row as Task)">删除</el-button>
      </template>
    </el-table-column>
  </el-table>
  <TaskEditor v-model:visible="editorVisible" :task="editing" @saved="onSaved" />
  <TaskLogsDialog v-model:visible="logsVisible" :task="logTask" />
</template>

<style scoped>
.head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
:deep(.el-table .el-button + .el-button) {
  margin-left: 4px;
}
:deep(.el-table .el-button--small) {
  padding: 5px 7px;
}
</style>
