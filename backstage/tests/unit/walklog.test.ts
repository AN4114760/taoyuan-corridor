import { describe, expect, it } from 'vitest'

import { StepDetector } from '@/lib/motion'
import { BACK_M, follow, LEAD_M } from '@/lib/scene/follow'
import { addPoint, detectStops, summarize, walkedDistance, type WalkPoint } from '@/lib/walklog'

// 沿著經度方向每秒走 v 公尺（緯度 25 度附近，經度 1 度約 100.9 km）
const M_PER_DEG_LNG = 100900
const pt = (t: number, x: number, acc = 5): WalkPoint => ({ t: t * 1000, lat: 25, lng: 121 + x / M_PER_DEG_LNG, acc, s: x })

describe('腳步偵測', () => {
  it('每 0.55 秒一次的加速度尖峰算一步，站著不動不算', () => {
    const d = new StepDetector()
    let steps = 0
    for (let t = 0; t < 3000; t += 20) d.push(9.81, t) // 先穩定（重力）
    for (let t = 3000; t < 8500; t += 20) {
      const phase = (t - 3000) % 550
      if (d.push(9.81 + (phase < 120 ? 3.5 : -0.8), t)) steps++
    }
    expect(steps).toBeGreaterThanOrEqual(9)
    expect(steps).toBeLessThanOrEqual(11)
    expect(d.walking(8500)).toBe(true)
    expect(d.speed()).toBeCloseTo(0.65 / 0.55, 1)
    for (let t = 8500; t < 11000; t += 20) d.push(9.81, t)
    expect(d.walking(11000)).toBe(false)
  })
})

describe('青蛙跟著使用者', () => {
  const base = { dt: 0.1, length: 100 }
  it('有腳步：走的時候前進，停下來就不動（即使 GPS 飄移）', () => {
    expect(follow({ ...base, along: 10, gps: 10, steps: { walking: true, speed: 1.2 } })).toEqual({ along: 10.12, moving: true })
    expect(follow({ ...base, along: 10, gps: 13, steps: { walking: false, speed: 1.2 } })).toEqual({ along: 10, moving: false })
  })
  it('走路時落後 GPS 會加速追上；停下來後差距明顯就慢慢補上', () => {
    expect(follow({ ...base, along: 10, gps: 20, steps: { walking: true, speed: 1.2 } }).along).toBeCloseTo(10.25)
    expect(follow({ ...base, along: 90, gps: 100, steps: { walking: false, speed: 1.2 } }).along).toBeCloseTo(90.08)
  })
  it('不會超前 GPS 太多；GPS 遠落後時往回追', () => {
    const r = follow({ ...base, along: 10 + LEAD_M, gps: 10, steps: { walking: true, speed: 1.2 } })
    expect(r.along).toBe(10 + LEAD_M)
    expect(follow({ ...base, along: 30, gps: 30 - BACK_M - 5, steps: { walking: true, speed: 1 } }).along).toBeCloseTo(29.9)
  })
  it('沒有腳步感測：直接追 GPS', () => {
    expect(follow({ ...base, along: 10, gps: 20, steps: null }).along).toBeCloseTo(10.16)
  })
  it('不超出路段', () => {
    expect(follow({ ...base, along: 99.95, gps: 100, steps: { walking: true, speed: 2 } }).along).toBe(100)
  })
})

describe('走訪紀錄', () => {
  it('每秒最多記一點', () => {
    const tr: WalkPoint[] = []
    expect(addPoint(tr, pt(0, 0))).toBe(true)
    expect(addPoint(tr, { ...pt(0, 1), t: 500 })).toBe(false)
    expect(addPoint(tr, pt(1, 1))).toBe(true)
    expect(tr).toHaveLength(2)
  })
  it('找出停留位置：走 20 秒 → 停 40 秒 → 再走', () => {
    const tr: WalkPoint[] = []
    for (let t = 0; t <= 20; t++) tr.push(pt(t, t * 1.2))
    for (let t = 21; t <= 60; t++) tr.push(pt(t, 24 + ((t % 3) - 1) * 1.5)) // 原地抖動
    for (let t = 61; t <= 80; t++) tr.push(pt(t, 24 + (t - 60) * 1.2))
    const stops = detectStops(tr)
    expect(stops).toHaveLength(1)
    expect(stops[0].durationS).toBeGreaterThanOrEqual(38)
    expect(Math.abs(stops[0].along! - 24)).toBeLessThan(2)
  })
  it('距離：忽略原地抖動與跳點、精度差的點', () => {
    const tr: WalkPoint[] = []
    for (let t = 0; t <= 50; t++) tr.push(pt(t, t * 1.2))
    tr.splice(25, 0, { ...pt(25.5, 400), t: 25500 }) // 跳點
    tr.push({ ...pt(51, 300), acc: 80 }) // 精度差
    expect(walkedDistance(tr)).toBeGreaterThan(55)
    expect(walkedDistance(tr)).toBeLessThan(65)
  })
  it('總結：時間依開始與走完時間', () => {
    const s = summarize([pt(0, 0), pt(10, 12)], '2026-12-06T10:00:00Z', '2026-12-06T10:02:05Z')
    expect(s.durationS).toBe(125)
  })
})
