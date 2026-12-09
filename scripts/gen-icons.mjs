// 零依赖生成扩展图标（蓝色圆角方块 + 白色下载箭头），输出到 public/icons/
// 用法: node scripts/gen-icons.mjs
import { deflateSync } from 'node:zlib'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outDir = join(root, 'public', 'icons')

const CRC_TABLE = (() => {
  const t = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c
  }
  return t
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])))
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0
    rgba.copy(raw, y * (1 + width * 4) + 1, y * width * 4, (y + 1) * width * 4)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function inGlyph(x, y, s) {
  if (x >= 0.45 * s && x <= 0.55 * s && y >= 0.3 * s && y <= 0.6 * s) return true
  const tipY = 0.78 * s
  if (y >= 0.52 * s && y <= tipY) {
    const half = (0.2 * s * (y - 0.52 * s)) / (tipY - 0.52 * s)
    if (Math.abs(x - 0.5 * s) <= half) return true
  }
  if (y >= 0.6 * s && y <= 0.68 * s && Math.abs(x - 0.5 * s) <= 0.13 * s) return true
  return false
}

function insideRoundRect(x, y, s) {
  const m = 0.06 * s
  const r = 0.22 * s
  const cx = Math.min(Math.max(x, m + r), s - m - r)
  const cy = Math.min(Math.max(y, m + r), s - m - r)
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= r * r
}

function renderIcon(size) {
  const SS = 4
  const SUB = 4
  const s = size * SS
  const px = new Float64Array(s * s * 3)
  const alpha = new Float64Array(s * s)
  const bg = [47, 107, 255]
  for (let y = 0; y < s; y++) {
    for (let x = 0; x < s; x++) {
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const fx = x + (sx + 0.5) / SUB
          const fy = y + (sy + 0.5) / SUB
          if (!insideRoundRect(fx, fy, s)) continue
          const i = (y * s + x) * 3
          const [r, g, b] = inGlyph(fx, fy, s) ? [255, 255, 255] : bg
          px[i] += r
          px[i + 1] += g
          px[i + 2] += b
          alpha[y * s + x] += 1
        }
      }
    }
  }
  const out = Buffer.alloc(size * size * 4)
  const N = SS * SS * SUB * SUB
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let dy = 0; dy < SS; dy++) {
        for (let dx = 0; dx < SS; dx++) {
          const i = ((y * SS + dy) * s + (x * SS + dx)) * 3
          r += px[i]
          g += px[i + 1]
          b += px[i + 2]
          a += alpha[(y * SS + dy) * s + (x * SS + dx)]
        }
      }
      const oi = (y * size + x) * 4
      if (a > 0) {
        out[oi] = Math.round(r / a)
        out[oi + 1] = Math.round(g / a)
        out[oi + 2] = Math.round(b / a)
        out[oi + 3] = Math.round((a / N) * 255)
      }
    }
  }
  return out
}

mkdirSync(outDir, { recursive: true })
for (const size of [16, 32, 48, 128]) {
  const png = encodePNG(size, size, renderIcon(size))
  writeFileSync(join(outDir, `icon${size}.png`), png)
  console.log(`生成 icons/icon${size}.png`)
}
