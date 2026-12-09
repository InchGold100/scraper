<script setup lang="ts">
import { computed, onMounted, reactive } from 'vue'
import { ElMessage } from 'element-plus'
import { MSG } from '../../shared/constants'
import { send } from '../api'
import type { GlobalSettings } from '../../shared/types'

const form = reactive<GlobalSettings>({
  clientId: '',
  server: {
    baseUrl: '',
    token: '',
    dataEndpoint: '/api/collect/data',
    logsEndpoint: '/api/collect/logs',
    filesEndpoint: '/api/collect/files',
    timeoutMs: 15000,
    maxRetries: 3,
    maxBodySize: 2 * 1024 * 1024,
  },
  concurrency: 3,
  batchSize: 20,
  batchIntervalSec: 30,
})

const maxBodyMb = computed({
  get: () => Math.round((form.server.maxBodySize / 1048576) * 10) / 10,
  set: (v: number | undefined) => {
    form.server.maxBodySize = Math.round((v ?? 2) * 1048576)
  },
})

onMounted(async () => {
  const stored = await chrome.storage.local.get('settings')
  const s = stored.settings as GlobalSettings | undefined
  if (s) {
    Object.assign(form, s)
    Object.assign(form.server, s.server)
  }
  form.logUploadLevel = form.logUploadLevel ?? 'all'
})

async function save() {
  if (!form.server.baseUrl.trim()) {
    ElMessage.warning('请填写服务器地址')
    return
  }
  const settings = JSON.parse(JSON.stringify(form)) as GlobalSettings
  const res = await send(MSG.SAVE_SETTINGS, { settings })
  if (res?.ok) ElMessage.success('配置已保存')
  else ElMessage.error(String(res?.error ?? '保存失败'))
}
</script>

<template>
  <h2>服务器配置</h2>
  <el-form :model="form" label-width="160px" style="max-width: 680px">
    <el-form-item label="服务器地址">
      <el-input v-model="form.server.baseUrl" placeholder="https://your-server.com（无需末尾斜杠）" />
    </el-form-item>
    <el-form-item label="鉴权 Token">
      <el-input v-model="form.server.token" type="password" show-password placeholder="Bearer Token" />
    </el-form-item>
    <el-divider content-position="left">接口端点</el-divider>
    <el-form-item label="数据上报端点">
      <el-input v-model="form.server.dataEndpoint" />
    </el-form-item>
    <el-form-item label="日志上报端点">
      <el-input v-model="form.server.logsEndpoint" />
    </el-form-item>
    <el-form-item label="文件上传端点">
      <el-input v-model="form.server.filesEndpoint" />
    </el-form-item>
    <el-divider content-position="left">上报策略</el-divider>
    <el-form-item label="请求超时(毫秒)">
      <el-input-number v-model="form.server.timeoutMs" :min="1000" :max="300000" :step="1000" />
    </el-form-item>
    <el-form-item label="单条响应体上限(MB)">
      <el-input-number v-model="maxBodyMb" :min="0.1" :max="50" :step="0.5" />
      <span class="hint">超过截断后上报</span>
    </el-form-item>
    <el-form-item label="攒批条数">
      <el-input-number v-model="form.batchSize" :min="1" :max="200" />
    </el-form-item>
    <el-form-item label="攒批间隔(秒)">
      <el-input-number v-model="form.batchIntervalSec" :min="5" :max="600" />
    </el-form-item>
    <el-form-item label="并发任务上限">
      <el-input-number v-model="form.concurrency" :min="1" :max="10" />
    </el-form-item>
    <el-divider content-position="left">日志上报</el-divider>
    <el-form-item label="日志上报范围">
      <el-radio-group v-model="form.logUploadLevel">
        <el-radio value="all">全部日志</el-radio>
        <el-radio value="task-alerts">任务事件 + 告警</el-radio>
        <el-radio value="alerts">仅告警</el-radio>
      </el-radio-group>
      <div class="hint-block">本地操作日志不受影响；范围越小推送越少（上报日志本身不会再次上报）</div>
    </el-form-item>
    <el-form-item>
      <el-button type="primary" @click="save">保存配置</el-button>
    </el-form-item>
  </el-form>
</template>

<style scoped>
.hint {
  margin-left: 10px;
  color: #909399;
  font-size: 12px;
}
.hint-block {
  margin-top: 6px;
  color: #909399;
  font-size: 12px;
}
</style>
