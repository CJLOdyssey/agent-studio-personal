#!/usr/bin/env node
/**
 * 最小 PNG 读写与逐像素比对（零第三方依赖）。
 *
 * 为什么自己写：仓库不引图片处理依赖，而像素差分只需要「解码 RGBA → 逐点比 → 画差异图」
 * 三件事。PNG 的 IDAT 本来就是 zlib 流，node 自带 zlib 能直接吃，滤镜只有 5 种。
 *
 * 支持范围与截图的实际情况一致：8 位深、无隔行、颜色类型 2(RGB)/6(RGBA)。
 * 遇到其它组合直接抛错，不做静默降级——静默降级会让差分结果变成假的。
 */
import { inflateSync, deflateSync } from 'node:zlib'

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buffer) {
  let c = 0xffffffff
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const typeBuffer = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

/** 解码 8 位 PNG → { width, height, data: Buffer(RGBA) } */
export function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw new Error('不是 PNG 文件')
  let offset = 8
  let width = 0
  let height = 0
  let colorType = 0
  let bitDepth = 0
  let interlace = 0
  const idat = []
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset)
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buffer.subarray(offset + 8, offset + 8 + length)
    offset += length + 12
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') {
      break
    }
  }
  if (bitDepth !== 8) throw new Error(`只支持 8 位深，实际 ${bitDepth}`)
  if (interlace !== 0) throw new Error('不支持隔行 PNG')
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0
  if (!channels) throw new Error(`只支持 RGB/RGBA，实际颜色类型 ${colorType}`)

  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(width * height * 4)
  const prior = Buffer.alloc(stride)
  const line = Buffer.alloc(stride)
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)]
    raw.copy(line, 0, y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
    for (let i = 0; i < stride; i += 1) {
      const left = i >= channels ? line[i - channels] : 0
      const up = prior[i]
      const upLeft = i >= channels ? prior[i - channels] : 0
      let value = line[i]
      if (filter === 1) value += left
      else if (filter === 2) value += up
      else if (filter === 3) value += (left + up) >> 1
      else if (filter === 4) {
        const p = left + up - upLeft
        const pa = Math.abs(p - left)
        const pb = Math.abs(p - up)
        const pc = Math.abs(p - upLeft)
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft
      } else if (filter !== 0) {
        throw new Error(`未知滤镜类型 ${filter}`)
      }
      line[i] = value & 0xff
    }
    for (let x = 0; x < width; x += 1) {
      const src = x * channels
      const dst = (y * width + x) * 4
      out[dst] = line[src]
      out[dst + 1] = line[src + 1]
      out[dst + 2] = line[src + 2]
      out[dst + 3] = channels === 4 ? line[src + 3] : 255
    }
    line.copy(prior)
  }
  return { width, height, data: out }
}

/** 编码 RGBA → PNG（无隔行、滤镜全 0） */
export function encodePng({ width, height, data }) {
  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0
    data.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/**
 * 逐像素比对。
 *
 * tolerance 是单通道允许的绝对误差：同一台机器两次采集会有 ±1~2 的编码抖动，
 * 卡死 0 会把抖动报成回归。changed 为超出容差的像素数，bbox 用来看差异落在哪块。
 */
export function diffPixels(expected, actual, { tolerance = 12, diffImage = false } = {}) {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return {
      sizeMismatch: true,
      expected: `${expected.width}x${expected.height}`,
      actual: `${actual.width}x${actual.height}`,
      total: expected.width * expected.height,
      changed: expected.width * expected.height,
      ratio: 1,
      maxDelta: 255,
      bbox: null,
      image: null,
    }
  }
  const { width, height } = expected
  const total = width * height
  let changed = 0
  let maxDelta = 0
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1
  const overlay = diffImage ? Buffer.from(actual.data) : null
  for (let i = 0; i < total; i += 1) {
    const o = i * 4
    const dr = Math.abs(expected.data[o] - actual.data[o])
    const dg = Math.abs(expected.data[o + 1] - actual.data[o + 1])
    const db = Math.abs(expected.data[o + 2] - actual.data[o + 2])
    const delta = Math.max(dr, dg, db)
    if (delta > maxDelta) maxDelta = delta
    if (delta > tolerance) {
      changed += 1
      const x = i % width
      const y = (i / width) | 0
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      if (overlay) {
        overlay[o] = 255
        overlay[o + 1] = 0
        overlay[o + 2] = 0
        overlay[o + 3] = 255
      }
    }
  }
  return {
    sizeMismatch: false,
    total,
    changed,
    ratio: total === 0 ? 0 : changed / total,
    maxDelta,
    bbox: maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
    image: overlay ? { width, height, data: overlay } : null,
  }
}

/** 归一化 box（[x0,y0,x1,y1]，0~1）→ 像素矩形（x1/y1 为开区间）。 */
export function normalizedBoxToRect(box, width, height) {
  return [
    Math.round(box[0] * width),
    Math.round(box[1] * height),
    Math.round(box[2] * width),
    Math.round(box[3] * height),
  ]
}

/**
 * 区域契约判定：只比 regions 覆盖的矩形，每个区域用自己的容差，ignore 遮罩区内的像素跳过。
 *
 * 与 diffPixels 分开而不是加开关：区域判定没有「全页 ratio」这种产物，防止两套口径被混用。
 * 每个区域单独累计 changed/ratio/maxDelta/bbox，bbox 换算成相对区域原点的偏移，失败时能直接
 * 说出「哪个区域、偏移多少」。
 */
export function diffPixelsByRegions(
  expected,
  actual,
  { regions, ignore = [], threshold = 0.001, diffImage = false } = {},
) {
  if (expected.width !== actual.width || expected.height !== actual.height) {
    return {
      sizeMismatch: true,
      expected: `${expected.width}x${expected.height}`,
      actual: `${actual.width}x${actual.height}`,
      regions: regions.map((region) => ({
        name: region.name,
        box: region.box,
        tolerance: region.tolerance,
        judged_pixels: 0,
        changed_pixels: 0,
        ratio: 1,
        max_delta: 255,
        bbox: null,
        offset: null,
        status: 'changed',
      })),
      failed: regions.map((region) => region.name),
      image: null,
    }
  }
  const { width, height } = expected
  const ignoreRects = ignore.map((area) => normalizedBoxToRect(area.box, width, height))
  const overlay = diffImage ? Buffer.from(actual.data) : null
  const stats = []
  for (const region of regions) {
    const [rx0, ry0, rx1, ry1] = normalizedBoxToRect(region.box, width, height)
    const tolerance = region.tolerance
    let judged = 0
    let changed = 0
    let maxDelta = 0
    let minX = rx1
    let minY = ry1
    let maxX = -1
    let maxY = -1
    for (let y = ry0; y < ry1; y += 1) {
      for (let x = rx0; x < rx1; x += 1) {
        let ignored = false
        for (const [ix0, iy0, ix1, iy1] of ignoreRects) {
          if (x >= ix0 && x < ix1 && y >= iy0 && y < iy1) {
            ignored = true
            break
          }
        }
        if (ignored) continue
        judged += 1
        const o = (y * width + x) * 4
        const dr = Math.abs(expected.data[o] - actual.data[o])
        const dg = Math.abs(expected.data[o + 1] - actual.data[o + 1])
        const db = Math.abs(expected.data[o + 2] - actual.data[o + 2])
        const delta = Math.max(dr, dg, db)
        if (delta > maxDelta) maxDelta = delta
        if (delta > tolerance) {
          changed += 1
          if (x < minX) minX = x
          if (y < minY) minY = y
          if (x > maxX) maxX = x
          if (y > maxY) maxY = y
          if (overlay) {
            overlay[o] = 255
            overlay[o + 1] = 0
            overlay[o + 2] = 0
            overlay[o + 3] = 255
          }
        }
      }
    }
    const ratio = judged === 0 ? 0 : changed / judged
    const bbox =
      maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 }
    stats.push({
      name: region.name,
      box: region.box,
      tolerance,
      judged_pixels: judged,
      changed_pixels: changed,
      ratio,
      max_delta: maxDelta,
      bbox,
      offset: bbox ? { x: bbox.x - rx0, y: bbox.y - ry0 } : null,
      status: ratio > threshold ? 'changed' : 'same',
    })
  }
  return {
    sizeMismatch: false,
    regions: stats,
    failed: stats.filter((item) => item.status === 'changed').map((item) => item.name),
    image: overlay ? { width, height, data: overlay } : null,
  }
}
