# 数据采集助手（Chrome 扩展）

多站点接口数据采集插件：定时/手动打开目标页面，执行配置好的操作步骤（点击/输入/等待），拦截页面 fetch/XHR 接口响应（含 Excel 文件下载），批量推送到指定服务器；操作日志同步上报。

## 开发

```bash
npm install        # 安装依赖
npm run dev        # 仅 UI（options/popup）热更新调试
npm run build      # 构建完整扩展到 dist/
npm run typecheck  # TS 类型检查
node scripts/gen-icons.mjs  # 重新生成图标
```

## 加载到 Chrome

1. 打开 `chrome://extensions`，右上角开启「开发者模式」
2. 点击「加载已解压的扩展程序」，选择 `dist/` 目录
3. 修改 content/background 代码后需重新 `npm run build`，再到扩展页点「重新加载」

## 使用流程

1. **服务器配置**：填写上报服务器地址与 Token（三个端点默认 `/api/collect/data`、`/api/collect/logs`、`/api/collect/files`）
2. **任务管理**：新建任务 → 配置调度（手动/每日随机窗口/固定间隔、错峰时段）→ 配置会话管理（共享账号防踢）→ 添加页面（URL、接口匹配规则、操作步骤）
3. **录制步骤**：页面配置中点「录制操作步骤」，插件打开页面后人工操作一遍，自动生成步骤
4. 手动触发（任务列表「执行」/ Popup「执行全部」）或等待定时随机触发
5. 「运行状态」页查看任务进度、采集数与待传队列；「导入/导出」备份配置

## 本地测试接收服务

`server/` 目录下有一个简单实现：接收插件推送的数据/日志/文件，打印到控制台（文件保存到 `server/uploads/`）。

```bash
cd server
npm install
npm start          # 默认 http://localhost:8787；PORT / TOKEN 环境变量可配
```

插件「服务器配置」里 baseUrl 填 `http://localhost:8787`、Token 留空（或与 `TOKEN` 环境变量一致）即可联调。

## 服务端接口约定

统一鉴权：`Authorization: Bearer <token>`；统一响应 `{"code": 0, "message": "ok"}`（code=0 成功）。

| 端点 | Content-Type | 说明 |
|---|---|---|
| POST `/api/collect/data` | application/json | `{clientId, records:[{recordId, taskId, taskName, siteKey, pageUrl, apiUrl, method, statusCode, responseBody, responseType, requestBody, ruleName, ruleCode, capturedAt}]}`，recordId 幂等 |
| POST `/api/collect/logs` | application/json | `{clientId, logs:[{logId, level, category, taskId, message, detail, loggedAt}]}`，logId 幂等 |
| POST `/api/collect/files` | multipart/form-data | `file` + `clientId/taskId/taskName/siteKey/pageUrl/fileName/capturedAt` |

客户端失败重试：指数退避（5s→10s→30s→60s→300s 封顶），本地 IndexedDB 队列持久化，重启补传。网关注意调大 `client_max_body_size`。

## 打包与静默安装（可选）

开发者模式加载每次启动 Chrome 会弹提示。长期自用可打包 CRX + 企业策略静默安装：

```bash
./scripts/pack-crx.sh   # 生成 dist.crx 与 dist.pem（或用 chrome://extensions 的「打包扩展程序」）
```

1. 妥善保存 `dist.pem`（扩展 ID 由它决定，丢失无法更新）
2. 将 `dist.crx` 放到内部 HTTP 服务器（Content-Type: `application/x-chrome-extension`）
3. macOS 策略文件 `/Library/Managed Preferences/com.google.Chrome.plist`：

```xml
<key>ExtensionSettings</key>
<dict>
  <key>你的扩展ID</key>
  <dict>
    <key>installation_mode</key><string>force_installed</string>
    <key>update_url</key><string>http://内网地址/dist.crx</string>
  </dict>
</dict>
```

扩展 ID 可在 chrome://extensions 加载 dist 后查看，或对 dist.pem 计算（与 Chrome 商店 ID 算法一致）。

## 已知限制

- 浏览器必须保持运行，电脑睡眠期间不执行（唤醒后自动补跑）
- 单文件上传约 20MB 以内；程序化点击为不可信事件，个别高对抗站点需后续加 debugger 真实事件模式
- 录制期间不要离开当前页面（导航会中断录制）
