<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import type { PageConfig, Task } from '../../shared/types'
import { uid } from '../../shared/utils'
import StepEditor from '../components/StepEditor.vue'

const props = defineProps<{ visible: boolean; task: Task | null }>()
const emit = defineEmits<{
  (e: 'update:visible', v: boolean): void
  (e: 'saved', t: Task): void
}>()

const form = ref<Task | null>(null)
const activeTab = ref('base')

watch(
  () => props.visible,
  (v) => {
    if (v && props.task) {
      const t = JSON.parse(JSON.stringify(props.task)) as Task
      t.schedule.timeWindow = t.schedule.timeWindow ?? { start: '09:00', end: '11:00' }
      t.schedule.allowedHours = t.schedule.allowedHours ?? { start: '', end: '' }
      t.session.reloginSteps = t.session.reloginSteps ?? []
      t.stepInterval = t.stepInterval ?? { minSec: 1, maxSec: 5 }
      t.trustedEvents = t.trustedEvents ?? false
      for (const p of t.pages) {
        p.steps = p.steps ?? []
        p.stepGroups = p.stepGroups ?? []
        p.stepGroupMode = p.stepGroupMode ?? 'sequential'
        p.captureRules = p.captureRules ?? []
        p.reloadAfterLoadSec = p.reloadAfterLoadSec ?? 0
      }
      form.value = t
      activeTab.value = 'base'
    }
  },
)

function normalize(t: Task): Task {
  if (!t.schedule.timeWindow) t.schedule.timeWindow = { start: '09:00', end: '11:00' }
  if (t.schedule.allowedHours && (!t.schedule.allowedHours.start || !t.schedule.allowedHours.end)) {
    delete t.schedule.allowedHours
  }
  for (const p of t.pages) {
    p.steps = p.steps ?? []
    p.stepGroups = p.stepGroups ?? []
    p.captureRules = p.captureRules ?? []
  }
  return t
}

function save() {
  if (!form.value) return
  if (!form.value.name.trim()) {
    ElMessage.warning('请填写任务名称')
    return
  }
  if (!form.value.siteKey.trim()) {
    ElMessage.warning('请填写站点标识（用于同站串行调度）')
    return
  }
  if (!form.value.pages.length) {
    ElMessage.warning('至少配置一个页面')
    return
  }
  emit('saved', normalize(JSON.parse(JSON.stringify(form.value)) as Task))
}

function addPage() {
  form.value?.pages.push({
    id: uid('page-'),
    name: `页面${(form.value?.pages.length ?? 0) + 1}`,
    url: '',
    waitAfterLoadSec: 10,
    steps: [],
    captureRules: [],
  })
}

function removePage(i: number) {
  form.value?.pages.splice(i, 1)
}

function addRule(page: PageConfig) {
  page.captureRules.push({
    id: uid('rule-'),
    urlPattern: '',
    method: '',
    responseType: 'json',
    maxSizeBytes: 0,
    enabled: true,
  })
}

function removeRule(page: PageConfig, i: number) {
  page.captureRules.splice(i, 1)
}
</script>

<template>
  <el-dialog
    :model-value="visible"
    title="任务配置"
    width="1120px"
    top="3vh"
    @update:model-value="(v: boolean) => emit('update:visible', v)"
  >
    <div v-if="form" class="editor">
      <el-tabs v-model="activeTab">
        <!-- 基础配置 -->
        <el-tab-pane label="基础配置" name="base">
          <el-form :model="form" label-width="130px" class="base-form">
            <el-row :gutter="16">
              <el-col :span="8">
                <el-form-item label="任务名称"><el-input v-model="form.name" /></el-form-item>
              </el-col>
              <el-col :span="8">
                <el-form-item label="站点标识">
                  <el-input v-model="form.siteKey" placeholder="同站点任务将串行执行" />
                </el-form-item>
              </el-col>
              <el-col :span="8">
                <el-form-item label="启用"><el-switch v-model="form.enabled" /></el-form-item>
              </el-col>
            </el-row>

            <el-form-item label="触发方式">
              <el-radio-group v-model="form.schedule.mode">
                <el-radio value="manual">手动</el-radio>
                <el-radio value="daily-random">每日随机</el-radio>
                <el-radio value="interval">固定间隔</el-radio>
              </el-radio-group>
            </el-form-item>
            <el-form-item v-if="form.schedule.mode === 'daily-random'" label="随机时间窗口">
              <el-time-select v-model="form.schedule.timeWindow!.start" start="00:00" end="23:59" step="00:05" placeholder="开始" style="width: 120px" />
              <span style="margin: 0 8px">至</span>
              <el-time-select v-model="form.schedule.timeWindow!.end" start="00:00" end="23:59" step="00:05" placeholder="结束" style="width: 120px" />
              <span class="hint">每天在该窗口内随机时刻触发一次</span>
            </el-form-item>
            <el-form-item v-if="form.schedule.mode === 'interval'" label="间隔分钟">
              <el-input-number v-model="form.schedule.intervalMinutes" :min="1" :max="1440" />
            </el-form-item>
            <el-form-item label="仅允许时段">
              <el-time-select v-model="form.schedule.allowedHours!.start" start="00:00" end="23:59" step="00:05" placeholder="开始" clearable style="width: 120px" />
              <span style="margin: 0 8px">至</span>
              <el-time-select v-model="form.schedule.allowedHours!.end" start="00:00" end="23:59" step="00:05" placeholder="结束" clearable style="width: 120px" />
              <span class="hint">留空不限；用于错峰执行（如 23:00-06:00）</span>
            </el-form-item>
            <el-form-item label="点击后停顿(秒)">
              <el-input-number v-model="form.stepInterval!.minSec" :min="0" :max="60" />
              <span style="margin: 0 6px">~</span>
              <el-input-number v-model="form.stepInterval!.maxSec" :min="0" :max="60" />
              <span class="hint">点击类步骤（如查询）后的随机停顿区间；输入/切换条件等步骤无停顿</span>
            </el-form-item>
            <el-form-item label="真实事件模式">
              <el-switch v-model="form.trustedEvents" />
              <span class="hint">通过 CDP 派发真实鼠标事件（对合成事件不响应的日期组件等使用）；执行期间浏览器顶部会显示调试提示条</span>
            </el-form-item>
          </el-form>
        </el-tab-pane>

        <!-- 会话管理 -->
        <el-tab-pane label="会话管理" name="session">
          <el-form :model="form" label-width="150px" class="base-form">
            <el-form-item label="启用登录态检测"><el-switch v-model="form.session.checkEnabled" /></el-form-item>
            <template v-if="form.session.checkEnabled">
              <el-form-item label="检测方式">
                <el-select v-model="form.session.checkType" style="width: 220px">
                  <el-option value="url-contains" label="URL 特征（登录页跳转）" />
                  <el-option value="element-exists" label="元素存在（登录后元素）" />
                  <el-option value="probe-api" label="探针接口" />
                </el-select>
              </el-form-item>
              <el-form-item label="检测值">
                <el-input v-model="form.session.checkValue" :placeholder="form.session.checkType === 'url-contains' ? '登录页 URL 特征，如 /login' : form.session.checkType === 'element-exists' ? '登录后才有的元素选择器' : '探针接口路径，如 /api/user/me'" />
              </el-form-item>
              <el-form-item label="失效恢复策略">
                <el-select v-model="form.session.recovery" style="width: 220px">
                  <el-option value="wait-manual" label="等待人工登录" />
                  <el-option value="auto-relogin" label="自动重登（录制登录流程）" />
                  <el-option value="retry-only" label="仅定时重试" />
                </el-select>
                <span class="hint">等待人工登录会推送系统通知并每 30 秒自动检测恢复</span>
              </el-form-item>
              <template v-if="form.session.recovery === 'retry-only' || form.session.recovery === 'auto-relogin'">
                <el-form-item label="重试次数">
                  <el-input-number v-model="form.session.retryCount" :min="1" :max="10" />
                </el-form-item>
                <el-form-item label="重试间隔(分钟)">
                  <el-input-number v-model="form.session.retryIntervalMin" :min="1" :max="720" />
                </el-form-item>
              </template>
              <el-form-item v-if="form.session.recovery === 'auto-relogin'" label="登录步骤">
                <div style="width: 100%">
                  <StepEditor :steps="form.session.reloginSteps!" />
                </div>
              </el-form-item>
            </template>
            <el-empty v-if="!form.session.checkEnabled" description="未启用登录态检测（共享账号场景建议开启）" :image-size="50" />
          </el-form>
        </el-tab-pane>

        <!-- 页面流程 -->
        <el-tab-pane label="页面流程" name="pages">
          <el-collapse v-if="form.pages.length">
            <el-collapse-item v-for="(page, pi) in form.pages" :key="page.id" :name="page.id">
              <template #title>
                <b>{{ page.name || `页面${pi + 1}` }}</b>
                <span class="page-url">{{ page.url }}</span>
              </template>

              <el-form :model="page" label-width="130px">
                <el-row :gutter="16">
                  <el-col :span="8">
                    <el-form-item label="页面名称"><el-input v-model="page.name" /></el-form-item>
                  </el-col>
                  <el-col :span="10">
                    <el-form-item label="页面 URL"><el-input v-model="page.url" /></el-form-item>
                  </el-col>
                  <el-col :span="6">
                    <el-form-item label="停留采集(秒)">
                      <el-input-number v-model="page.waitAfterLoadSec" :min="0" :max="600" />
                    </el-form-item>
                  </el-col>
                </el-row>
                <el-form-item label="加载后重进页面(秒)">
                  <el-input-number v-model="page.reloadAfterLoadSec" :min="0" :max="60" />
                  <span class="hint">0 关闭；从配置地址重新进入页面（修复首次进入 token 失效），填 3~5</span>
                </el-form-item>
                <el-form-item label="需要前台执行">
                  <el-switch v-model="page.needForeground" />
                  <span class="hint">页面依赖可见性时才开启（同一时间只能有一个前台任务）</span>
                </el-form-item>
                <el-form-item label="分组执行顺序">
                  <el-radio-group v-model="page.stepGroupMode">
                    <el-radio value="sequential">顺序执行</el-radio>
                    <el-radio value="random">乱序执行（每次随机）</el-radio>
                  </el-radio-group>
                  <span class="hint">以步骤分组为单位调整执行顺序，组内步骤顺序不变</span>
                </el-form-item>
              </el-form>

              <div class="section">
                <div class="section-title">接口匹配规则</div>
                <el-table :data="page.captureRules" size="small" empty-text="暂无规则，接口响应将全部被忽略">
                  <el-table-column label="名称" min-width="150">
                    <template #default="{ row }">
                      <el-input v-model="row.name" size="small" placeholder="如：日前预测查询" />
                    </template>
                  </el-table-column>
                  <el-table-column label="标识" width="160">
                    <template #default="{ row }">
                      <el-input v-model="row.code" size="small" placeholder="后端识别用，如 preDay" />
                    </template>
                  </el-table-column>
                  <el-table-column label="URL 匹配" min-width="220">
                    <template #default="{ row }">
                      <el-input v-model="row.urlPattern" size="small" placeholder="通配符 * 或 /正则/flags" />
                    </template>
                  </el-table-column>
                  <el-table-column label="方法" width="110">
                    <template #default="{ row }">
                      <el-select v-model="row.method" size="small" clearable placeholder="全部">
                        <el-option v-for="m in ['GET', 'POST', 'PUT', 'DELETE', 'PATCH']" :key="m" :value="m" :label="m" />
                      </el-select>
                    </template>
                  </el-table-column>
                  <el-table-column label="类型" width="120">
                    <template #default="{ row }">
                      <el-select v-model="row.responseType" size="small">
                        <el-option value="json" label="JSON" />
                        <el-option value="text" label="文本" />
                        <el-option value="blob" label="文件(Excel)" />
                      </el-select>
                    </template>
                  </el-table-column>
                  <el-table-column label="大小上限" width="110">
                    <template #default="{ row }">
                      <el-input-number v-model="row.maxSizeBytes" size="small" :min="0" :max="104857600" :step="1048576" />
                    </template>
                  </el-table-column>
                  <el-table-column label="启用" width="70">
                    <template #default="{ row }"><el-switch v-model="row.enabled" /></template>
                  </el-table-column>
                  <el-table-column label="操作" width="80">
                    <template #default="{ $index }">
                      <el-button size="small" type="danger" @click="removeRule(page, $index)">删除</el-button>
                    </template>
                  </el-table-column>
                </el-table>
                <div class="section-actions">
                  <el-button size="small" @click="addRule(page)">添加规则</el-button>
                </div>
              </div>

              <div class="section">
                <div class="section-title">操作步骤</div>
                <StepEditor :steps="page.steps" :step-groups="page.stepGroups" recordable :record-url="page.url" />
              </div>

              <div class="page-footer">
                <el-button size="small" type="danger" plain @click="removePage(pi)">删除此页面</el-button>
              </div>
            </el-collapse-item>
          </el-collapse>
          <el-empty v-else description="暂无页面" :image-size="60" />
          <div class="pages-actions">
            <el-button type="primary" plain @click="addPage">添加页面</el-button>
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>
    <template #footer>
      <el-button @click="emit('update:visible', false)">取消</el-button>
      <el-button type="primary" @click="save">保存任务</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.editor {
  max-height: 72vh;
  overflow-y: auto;
  padding-right: 8px;
}
.base-form {
  max-width: 860px;
  padding-top: 8px;
}
.hint {
  margin-left: 10px;
  color: #909399;
  font-size: 12px;
}
.page-url {
  margin-left: 12px;
  color: #909399;
  font-size: 12px;
  font-weight: normal;
}
.section {
  border: 1px solid #ebeef5;
  border-radius: 6px;
  padding: 12px;
  margin-top: 4px;
  background: #fafafa;
}
.section-title {
  font-weight: 600;
  font-size: 14px;
  margin-bottom: 10px;
}
.section-actions {
  margin-top: 8px;
}
.page-footer {
  margin-top: 10px;
  display: flex;
  justify-content: flex-end;
}
.pages-actions {
  margin-top: 12px;
}
</style>
