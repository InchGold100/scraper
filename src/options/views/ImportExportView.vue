<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage } from 'element-plus'
import { MSG } from '../../shared/constants'
import { send } from '../api'
import type { GlobalSettings, Task } from '../../shared/types'

const fileInput = ref<HTMLInputElement>()

async function doExport() {
  const res = await send(MSG.GET_TASKS)
  const settings = (await chrome.storage.local.get('settings')).settings as GlobalSettings | undefined
  const data = {
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    tasks: (res?.tasks as Task[] | undefined) ?? [],
  }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `zngh-scraper-config-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(url)
  ElMessage.success('配置已导出')
}

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    const data = JSON.parse(text) as { tasks?: unknown; settings?: unknown }
    if (!Array.isArray(data.tasks) || !data.settings || typeof data.settings !== 'object') {
      throw new Error('文件格式不正确（缺少 tasks/settings）')
    }
    await send(MSG.SAVE_TASKS, { tasks: data.tasks as Task[] })
    await send(MSG.SAVE_SETTINGS, { settings: data.settings as GlobalSettings })
    ElMessage.success('导入成功，任务与配置已生效')
  } catch (err) {
    ElMessage.error(`导入失败: ${err instanceof Error ? err.message : String(err)}`)
  } finally {
    input.value = ''
  }
}
</script>

<template>
  <h2>导入 / 导出</h2>
  <el-card style="max-width: 560px">
    <p>导出全部任务与服务器配置为 JSON 文件，用于备份或迁移到其他电脑。</p>
    <el-button type="primary" @click="doExport">导出配置</el-button>
    <el-divider />
    <p>导入 JSON 配置文件（将覆盖当前任务与服务器配置）。</p>
    <el-button @click="fileInput?.click()">选择文件导入</el-button>
    <input ref="fileInput" type="file" accept=".json" style="display: none" @change="onFile" />
  </el-card>
</template>
