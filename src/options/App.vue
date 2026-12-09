<script setup lang="ts">
import { ref } from 'vue'
import StatusView from './views/StatusView.vue'
import ServerView from './views/ServerView.vue'
import TasksView from './views/TasksView.vue'
import LogsView from './views/LogsView.vue'
import ImportExportView from './views/ImportExportView.vue'

const active = ref('status')
</script>

<template>
  <el-container class="layout">
    <el-aside width="200px" class="aside">
      <div class="brand">数据采集助手</div>
      <el-menu :default-active="active" @select="(i: string) => (active = i)">
        <el-menu-item index="status">运行状态</el-menu-item>
        <el-menu-item index="server">服务器配置</el-menu-item>
        <el-menu-item index="tasks">任务管理</el-menu-item>
        <el-menu-item index="logs">操作日志</el-menu-item>
        <el-menu-item index="impexp">导入 / 导出</el-menu-item>
      </el-menu>
    </el-aside>
    <el-main>
      <StatusView v-if="active === 'status'" />
      <ServerView v-else-if="active === 'server'" />
      <TasksView v-else-if="active === 'tasks'" />
      <LogsView v-else-if="active === 'logs'" />
      <ImportExportView v-else-if="active === 'impexp'" />
    </el-main>
  </el-container>
</template>

<style>
html,
body,
#app {
  height: 100%;
  margin: 0;
}
.layout {
  height: 100%;
}
.aside {
  border-right: 1px solid #e4e7ed;
}
.brand {
  font-size: 16px;
  font-weight: 600;
  padding: 16px;
}
</style>
