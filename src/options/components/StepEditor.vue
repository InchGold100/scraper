<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowDown, ArrowRight, ArrowUp } from '@element-plus/icons-vue'
import { MSG } from '../../shared/constants'
import type { Step, StepType } from '../../shared/types'
import { uid } from '../../shared/utils'
import { send } from '../api'

// 步骤编辑器（支持分组）：步骤序列可拆成多个分组（如「日前查询」「周查询」），
// 每组独立添加/录制/清空，执行时仍按整体顺序重放，修改只动对应分组。

const props = defineProps<{
  steps: Step[]
  stepGroups?: string[]
  recordable?: boolean
  recordUrl?: string
}>()

const STEP_META: Record<StepType, { label: string; selector?: boolean; value?: boolean; valueLabel?: string }> = {
  waitElement: { label: '等待元素', selector: true },
  input: { label: '输入文本', selector: true, value: true, valueLabel: '输入内容' },
  click: { label: '点击', selector: true },
  select: { label: '下拉选择', selector: true, value: true, valueLabel: '选中值' },
  pickDate: { label: '日期选择(点日历)', selector: true, value: true, valueLabel: '日期模板，如 {{D+1}} 或 {{D+1}}~{{D+10}}' },
  wait: { label: '固定等待', value: true, valueLabel: '秒数' },
  scroll: { label: '滚动', value: true, valueLabel: '距离px 或 bottom' },
  waitNetworkIdle: { label: '等待网络空闲' },
  waitUrlChange: { label: '等待URL变化' },
}

const STEP_TYPE_OPTIONS = Object.entries(STEP_META).map(([value, m]) => ({ value, label: m.label }))

const recording = ref(false)
const recordingGroup = ref<string | undefined>(undefined)
let recordingTabId: number | undefined

// 相对日期模板示例（含 {{ }} 的字面量，避免直接在模板中嵌套插值语法）
const ex = { D: '{{D}}', D1: '{{D+1}}', Dm1: '{{D-1}}', DN: '{{D±N}}', D10: '{{D+10}}' }

// ---- 分组管理 ----

const groups = computed<(string | undefined)[]>(() => {
  const names: (string | undefined)[] = [...(props.stepGroups ?? [])]
  for (const s of props.steps) {
    if (!names.includes(s.group)) names.push(s.group)
  }
  if (!names.includes(undefined)) names.push(undefined)
  return names
})

function stepsOf(name: string | undefined): Step[] {
  return props.steps.filter((s) => s.group === name)
}

// 分组顺序调整（执行时按此顺序）
function moveGroup(name: string | undefined, dir: -1 | 1) {
  if (name === undefined || !props.stepGroups) return
  const list = props.stepGroups
  const i = list.indexOf(name)
  const j = i + dir
  if (i < 0 || j < 0 || j >= list.length) return
  ;[list[i], list[j]] = [list[j], list[i]]
  ElMessage.success(`分组顺序已调整：执行时将按此顺序`)
}

// 分组收起/展开状态（默认全部收起；新建分组与录制完成的分组自动展开）
const collapsed = reactive(new Set<string>())

function keyOf(name: string | undefined): string {
  return name ?? '__none__'
}

function isCollapsed(name: string | undefined): boolean {
  return collapsed.has(keyOf(name))
}

function toggle(name: string | undefined) {
  const k = keyOf(name)
  if (collapsed.has(k)) collapsed.delete(k)
  else collapsed.add(k)
}

function expand(name: string | undefined) {
  collapsed.delete(keyOf(name))
}

// 编辑器载入新步骤序列时默认全部收起（打开任务编辑框时触发）
watch(
  () => [props.steps, props.stepGroups] as const,
  () => {
    for (const name of groups.value) collapsed.add(keyOf(name))
  },
  { immediate: true },
)

async function addGroup() {
  try {
    const { value } = await ElMessageBox.prompt('分组名称（如：日前查询）', '新建分组', {
      confirmButtonText: '创建',
      cancelButtonText: '取消',
    })
    const name = value.trim()
    if (!name) return
    if ((props.stepGroups ?? []).includes(name)) {
      ElMessage.warning('分组已存在')
      return
    }
    props.stepGroups?.push(name)
    ElMessage.success('分组已创建')
  } catch {
    // 取消
  }
}

async function renameGroup(name: string) {
  try {
    const { value } = await ElMessageBox.prompt('新的分组名称', '重命名分组', {
      inputValue: name,
      confirmButtonText: '确定',
      cancelButtonText: '取消',
    })
    const newName = value.trim()
    if (!newName || newName === name) return
    if ((props.stepGroups ?? []).includes(newName)) {
      ElMessage.warning('分组已存在')
      return
    }
    const idx = (props.stepGroups ?? []).indexOf(name)
    if (idx >= 0 && props.stepGroups) props.stepGroups[idx] = newName
    for (const s of props.steps) {
      if (s.group === name) s.group = newName
    }
    ElMessage.success('已重命名')
  } catch {
    // 取消
  }
}

async function deleteGroup(name: string | undefined) {
  const list = stepsOf(name)
  const label = name ?? '未分组'
  if (!list.length) {
    if (name !== undefined) {
      const idx = (props.stepGroups ?? []).indexOf(name)
      if (idx >= 0) props.stepGroups?.splice(idx, 1)
    }
    return
  }
  try {
    await ElMessageBox.confirm(
      `确认删除分组「${label}」及其 ${list.length} 个步骤？此操作不可撤销`,
      '删除分组',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  for (const s of [...list]) {
    const idx = props.steps.indexOf(s)
    if (idx >= 0) props.steps.splice(idx, 1)
  }
  if (name !== undefined) {
    const gi = (props.stepGroups ?? []).indexOf(name)
    if (gi >= 0) props.stepGroups?.splice(gi, 1)
  }
  ElMessage.success(`分组「${label}」已删除`)
}

// ---- 步骤增删 ----

interface AddState {
  type: StepType
  selector: string
  value: string
  timeout: number
}

const addStates = reactive<Record<string, AddState>>({})

function stateOf(name: string | undefined): AddState {
  const key = name ?? '__none__'
  if (!addStates[key]) {
    addStates[key] = { type: 'click', selector: '', value: '', timeout: 8 }
  }
  return addStates[key]
}

function metaOf(name: string | undefined) {
  return STEP_META[stateOf(name).type]
}

function add(name: string | undefined) {
  const st = stateOf(name)
  const meta = STEP_META[st.type]
  props.steps.push({
    id: uid('step-'),
    type: st.type,
    selector: meta.selector ? st.selector.trim() : undefined,
    value: meta.value ? st.value : undefined,
    timeoutSec: st.timeout,
    group: name,
  })
  st.selector = ''
  st.value = ''
}

function remove(name: string | undefined, i: number) {
  const list = stepsOf(name)
  const idx = props.steps.indexOf(list[i])
  if (idx >= 0) props.steps.splice(idx, 1)
}

function move(name: string | undefined, i: number, dir: -1 | 1) {
  const list = stepsOf(name)
  const j = i + dir
  if (j < 0 || j >= list.length) return
  const a = props.steps.indexOf(list[i])
  const b = props.steps.indexOf(list[j])
  ;[props.steps[a], props.steps[b]] = [props.steps[b], props.steps[a]]
}

async function clearGroup(name: string | undefined) {
  const list = stepsOf(name)
  if (!list.length) return
  const label = name ?? '未分组'
  try {
    await ElMessageBox.confirm(
      `确认清空分组「${label}」的 ${list.length} 个步骤？此操作不可撤销`,
      '清空分组',
      { type: 'warning', confirmButtonText: '清空', cancelButtonText: '取消' },
    )
  } catch {
    return
  }
  for (const s of [...list]) {
    const idx = props.steps.indexOf(s)
    if (idx >= 0) props.steps.splice(idx, 1)
  }
  ElMessage.success(`分组「${label}」已清空`)
}

// ---- 录制（录制结果进入指定分组） ----

function waitTabComplete(tabId: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 30000
    const iv = setInterval(() => {
      void chrome.tabs
        .get(tabId)
        .then((tab) => {
          if (tab.status === 'complete') {
            clearInterval(iv)
            resolve()
          } else if (Date.now() > deadline) {
            clearInterval(iv)
            reject(new Error('页面加载超时'))
          }
        })
        .catch(() => {
          clearInterval(iv)
          reject(new Error('标签页被关闭'))
        })
    }, 500)
  })
}

async function startRecord(group: string | undefined) {
  if (!props.recordUrl) {
    ElMessage.warning('请先填写页面 URL')
    return
  }
  let tab: chrome.tabs.Tab
  try {
    tab = await chrome.tabs.create({ url: props.recordUrl })
  } catch (e) {
    ElMessage.error(`打开页面失败: ${e instanceof Error ? e.message : String(e)}`)
    return
  }
  if (tab.id === undefined) return
  recordingTabId = tab.id
  recordingGroup.value = group
  try {
    await waitTabComplete(tab.id)
  } catch (e) {
    ElMessage.warning(e instanceof Error ? e.message : String(e))
  }
  const res = await send(MSG.RECORD_START, { tabId: tab.id })
  if (res?.ok) {
    recording.value = true
    ElMessage.info(
      `录制已开始（目标分组：${group ?? '未分组'}）：请在页面上正常操作（右上角应有红色「录制中」标记），完成后回到此页点击「停止录制」`,
    )
  } else {
    recordingTabId = undefined
    recordingGroup.value = undefined
    void chrome.tabs.remove(tab.id).catch(() => {})
    ElMessage.error(`录制启动失败: ${String(res?.error ?? '未知错误')}`)
  }
}

async function stopRecord() {
  if (recordingTabId === undefined) {
    ElMessage.warning('当前没有进行中的录制')
    return
  }
  const tabId = recordingTabId
  const group = recordingGroup.value
  recordingTabId = undefined
  recordingGroup.value = undefined
  recording.value = false
  const res = await send(MSG.RECORD_STOP, { tabId })
  if (res?.ok && Array.isArray(res.steps)) {
    const steps = res.steps as Step[]
    for (const s of steps) s.group = group
    props.steps.push(...steps)
    if (steps.length) {
      expand(group) // 录制完成自动展开该分组
      const frame = steps.find((s) => s.frameUrl)?.frameUrl
      ElMessage.success(
        `录制完成，新增 ${steps.length} 个步骤到「${group ?? '未分组'}」${frame ? '（执行页面已自动填写）' : '（在主页面录制）'}`,
      )
    } else {
      ElMessage.warning('未捕获到任何操作：录制时页面右上角应显示红色「录制中」标记，若未显示说明录制未启动')
    }
  } else {
    ElMessage.error(`停止录制失败: ${String(res?.error ?? '未知错误')}`)
  }
  void chrome.tabs.remove(tabId).catch(() => {})
}

onUnmounted(() => {
  if (recordingTabId !== undefined) {
    void send(MSG.RECORD_STOP, { tabId: recordingTabId })
  }
})
</script>

<template>
  <div>
    <div v-for="name in groups" :key="name ?? '__none__'" class="group">
      <div class="group-head">
        <el-button size="small" text class="collapse-btn" @click="toggle(name)">
          <el-icon><ArrowDown v-if="!isCollapsed(name)" /><ArrowRight v-else /></el-icon>
        </el-button>
        <span class="group-name">{{ name ?? '未分组' }}</span>
        <el-tag size="small" type="info">{{ stepsOf(name).length }} 步</el-tag>
        <template v-if="name !== undefined && stepGroups !== undefined">
          <el-button size="small" text class="order-btn" title="分组上移" @click="moveGroup(name, -1)">
            <el-icon><ArrowUp /></el-icon>
          </el-button>
          <el-button size="small" text class="order-btn" title="分组下移" @click="moveGroup(name, 1)">
            <el-icon><ArrowDown /></el-icon>
          </el-button>
        </template>
        <el-button v-if="name !== undefined" size="small" text @click="renameGroup(name)">
          重命名
        </el-button>
        <el-button
          v-if="stepsOf(name).length"
          size="small"
          text
          type="warning"
          @click="clearGroup(name)"
        >
          清空本组
        </el-button>
        <el-button
          v-if="name !== undefined || stepsOf(name).length"
          size="small"
          text
          type="danger"
          @click="deleteGroup(name)"
        >
          删除分组
        </el-button>
        <el-button
          v-if="recordable"
          size="small"
          :type="recording && recordingGroup === name ? 'danger' : 'success'"
          :disabled="recording && recordingGroup !== name"
          @click="recording && recordingGroup === name ? stopRecord() : startRecord(name)"
        >
          {{ recording && recordingGroup === name ? '停止录制' : '录制到本组' }}
        </el-button>
      </div>
      <template v-if="!isCollapsed(name)">
      <div class="add-row">
        <el-select v-model="stateOf(name).type" style="width: 150px">
          <el-option v-for="o in STEP_TYPE_OPTIONS" :key="o.value" :label="o.label" :value="o.value" />
        </el-select>
        <el-input
          v-if="metaOf(name).selector"
          v-model="stateOf(name).selector"
          placeholder="CSS 选择器，或 xpath:: 前缀"
          style="width: 230px"
        />
        <el-input
          v-if="metaOf(name).value"
          v-model="stateOf(name).value"
          :placeholder="metaOf(name).valueLabel"
          style="width: 170px"
        />
        <el-input-number v-model="stateOf(name).timeout" :min="1" :max="600" />
        <el-button size="small" type="primary" @click="add(name)">添加步骤</el-button>
      </div>
      <el-table :data="stepsOf(name)" size="small" empty-text="本组暂无步骤，可手工添加或点击「录制到本组」">
        <el-table-column type="index" label="#" width="50" />
        <el-table-column label="类型" width="120">
          <template #default="{ row }">{{ STEP_META[row.type as StepType]?.label ?? row.type }}</template>
        </el-table-column>
        <el-table-column label="选择器" min-width="200">
          <template #default="{ row }"><el-input v-model="row.selector" size="small" placeholder="—" /></template>
        </el-table-column>
        <el-table-column label="值" min-width="140">
          <template #default="{ row }"><el-input v-model="row.value" size="small" placeholder="—" /></template>
        </el-table-column>
        <el-table-column label="超时(秒)" width="100">
          <template #default="{ row }"><el-input-number v-model="row.timeoutSec" size="small" :min="1" :max="600" /></template>
        </el-table-column>
        <el-table-column label="所在页面" width="90">
          <template #default="{ row }">
            <el-tag v-if="row.frameUrl" size="small" type="warning" :title="row.frameUrl">iframe</el-tag>
            <span v-else>主页面</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="190" fixed="right">
          <template #default="{ $index }">
            <el-button size="small" @click="move(name, $index, -1)">上移</el-button>
            <el-button size="small" @click="move(name, $index, 1)">下移</el-button>
            <el-button size="small" type="danger" @click="remove(name, $index)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      </template>
    </div>
    <div class="group-actions">
      <el-button v-if="stepGroups !== undefined" size="small" plain @click="addGroup">
        新建分组
      </el-button>
    </div>
    <p class="date-hint">
      日期提示：输入/下拉步骤的值支持相对日期模板 —— {{ ex.D }} 今天、{{ ex.D1 }} 明天、{{ ex.Dm1 }} 昨天、{{ ex.DN }} 任意偏移。
      范围查询在起止两个输入框分别填 {{ ex.D1 }} 和 {{ ex.D10 }}；执行时自动换算为实际日期。
      选择器还支持 text::菜单文字（按可见文本定位，适合菜单/弹层里的元素）与 xpath:: 前缀。
    </p>
  </div>
</template>

<style scoped>
.group {
  margin-bottom: 14px;
  padding: 8px 10px;
  border: 1px solid #e4e7ed;
  border-radius: 6px;
}
.group-head {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-bottom: 8px;
}
.collapse-btn {
  padding: 0 4px;
}
.group-name {
  font-weight: 600;
  margin-right: 6px;
}
.order-btn {
  padding: 0 2px;
}
.add-row {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-bottom: 10px;
}
.group-actions {
  display: flex;
  gap: 8px;
  margin-bottom: 6px;
}
.date-hint {
  margin-top: 8px;
  color: #909399;
  font-size: 12px;
}
:deep(.el-table .el-button + .el-button) {
  margin-left: 4px;
}
</style>
