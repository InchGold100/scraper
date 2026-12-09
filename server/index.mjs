// 数据采集助手 - 接收推送数据的简单服务（打印收到的内容）
// 用法:
//   cd server && npm install && npm start
// 环境变量:
//   PORT=8787   监听端口（默认 8787）
//   TOKEN=xxx   设置后所有请求需带 Authorization: Bearer xxx
import express from 'express'
import multer from 'multer'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const PORT = Number(process.env.PORT || 8787)
const TOKEN = process.env.TOKEN || ''

const app = express()
app.use(express.json({ limit: '50mb' }))

function auth(req, res, next) {
  if (!TOKEN) return next()
  if (req.headers.authorization === `Bearer ${TOKEN}`) return next()
  res.status(401).json({ code: 1, message: 'token 校验失败' })
}

function ts() {
  return new Date().toLocaleString('zh-CN', { hour12: false })
}

app.get('/', (_req, res) => {
  res.json({ code: 0, message: 'ok' })
})

// 采集数据批量上报
app.post('/api/collect/data', auth, (req, res) => {
  const { clientId, records } = req.body ?? {}
  const list = Array.isArray(records) ? records : []
  console.log(`\n[${ts()}] 收到数据上报 clientId=${clientId} 条数=${list.length}`)
  for (const r of list) {
    console.log(`  - ${r.method} ${r.apiUrl} (status=${r.statusCode}, type=${r.responseType})`)
    console.log(JSON.stringify(r, null, 2))
  }
  res.json({ code: 0, message: 'ok' })
})

// 操作日志批量上报
app.post('/api/collect/logs', auth, (req, res) => {
  const { clientId, logs } = req.body ?? {}
  const list = Array.isArray(logs) ? logs : []
  console.log(`\n[${ts()}] 收到日志上报 clientId=${clientId} 条数=${list.length}`)
  for (const l of list) {
    console.log(
      `  [${l.level}] [${l.category}] ${l.taskId ?? ''} ${l.loggedAt ?? ''} ${l.message}${l.detail ? ' | ' + l.detail : ''}`,
    )
  }
  res.json({ code: 0, message: 'ok' })
})

// Excel 等文件上传
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 100 * 1024 * 1024 } })
const uploadsDir = path.join(import.meta.dirname, 'uploads')
mkdirSync(uploadsDir, { recursive: true })

app.post('/api/collect/files', auth, upload.single('file'), (req, res) => {
  if (!req.file) {
    res.json({ code: 1, message: '缺少文件' })
    return
  }
  const safeName = path.basename(req.file.originalname)
  writeFileSync(path.join(uploadsDir, safeName), req.file.buffer)
  console.log(
    `\n[${ts()}] 收到文件 clientId=${req.body.clientId} fileName=${safeName} 大小=${req.file.size}字节`,
  )
  console.log(`  元信息: ${JSON.stringify(req.body, null, 2)}`)
  console.log(`  已保存: uploads/${safeName}`)
  res.json({ code: 0, message: 'ok' })
})

// 统一错误处理（JSON 解析失败等）
app.use((err, _req, res, _next) => {
  console.error('[error]', err.message)
  res.status(400).json({ code: 1, message: err.message })
})

app.listen(PORT, () => {
  console.log(`数据采集接收服务已启动: http://localhost:${PORT}`)
  console.log(`  数据端点 POST /api/collect/data`)
  console.log(`  日志端点 POST /api/collect/logs`)
  console.log(`  文件端点 POST /api/collect/files`)
  console.log(TOKEN ? 'Token 校验已启用' : 'Token 校验未启用（可用环境变量 TOKEN 开启）')
})
