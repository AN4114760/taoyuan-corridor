// 即時錄影自動選段：依 GPS 軌跡找出人在路段上的時間
import { describe, expect, it } from 'vitest'

import { clipWindow, positionAt, pushTrackPoint, type TrackPoint } from '../../src/lib/clip'

// 東西向 100m 的路段（緯度固定、經度 121.2700 → 121.2710 約 101m）
const seg = { geometry: JSON.stringify({ type: 'LineString', coordinates: [[121.27, 24.977], [121.271, 24.977]] }) }
const M = 1 / (111_320 * Math.cos((24.977 * Math.PI) / 180)) // 1m 的經度

/** 從路段西邊 60m 外往東走，每秒 1.2m */
function walkTrack(seconds: number, acc = 6): TrackPoint[] {
  return Array.from({ length: seconds + 1 }, (_, i) => ({ t: i * 1000, lat: 24.977, lng: 121.27 + (i * 1.2 - 60) * M, acc }))
}

describe('clipWindow', () => {
  it('提早開始錄：只選出走在路段上的時間（前後各留 3 秒）', () => {
    const track = walkTrack(180) // 走 216m：前 60m 在路段外、中間 ~101m 在路段上、之後離開
    const clip = clipWindow(track, seg, 180)!
    // 進入路段 15m 範圍：走到 45m（37.5 秒）；離開：走到 176m（146.7 秒）
    expect(clip.start).toBeGreaterThanOrEqual(33)
    expect(clip.start).toBeLessThanOrEqual(36)
    expect(clip.end).toBeGreaterThanOrEqual(149)
    expect(clip.end).toBeLessThanOrEqual(152)
  })
  it('整段都沒經過路段 → null', () => {
    const far = walkTrack(30).map((p) => ({ ...p, lat: p.lat + 0.002 })) // 往北 200m
    expect(clipWindow(far, seg, 30)).toBeNull()
  })
  it('精度太差的點不採用', () => {
    expect(clipWindow(walkTrack(180, 50), seg, 180)).toBeNull()
  })
  it('片段不超出影片長度', () => {
    const clip = clipWindow(walkTrack(80), seg, 80)!
    expect(clip.end).toBeLessThanOrEqual(80)
  })
})

describe('positionAt', () => {
  const tr: TrackPoint[] = [{ t: 0, lat: 0, lng: 0, acc: 5 }, { t: 2000, lat: 2, lng: 4, acc: 5 }, { t: 4000, lat: 4, lng: 4, acc: 5 }]
  it('兩點之間內插', () => expect(positionAt(tr, 1)).toEqual({ lat: 1, lng: 2 }))
  it('剛好在軌跡點上', () => expect(positionAt(tr, 2)).toEqual({ lat: 2, lng: 4 }))
  it('超出範圍取頭尾', () => {
    expect(positionAt(tr, -3)).toEqual({ lat: 0, lng: 0 })
    expect(positionAt(tr, 99)).toEqual({ lat: 4, lng: 4 })
  })
  it('沒有軌跡 → null', () => expect(positionAt([], 1)).toBeNull())
})

describe('pushTrackPoint', () => {
  it('每秒最多一點，同一秒內留精度較好的', () => {
    const t: TrackPoint[] = []
    pushTrackPoint(t, { t: 0, lat: 1, lng: 1, acc: 10 })
    pushTrackPoint(t, { t: 400, lat: 2, lng: 2, acc: 5 })
    pushTrackPoint(t, { t: 800, lat: 3, lng: 3, acc: 8 })
    pushTrackPoint(t, { t: 1200, lat: 4, lng: 4, acc: 9 })
    expect(t.map((p) => p.lat)).toEqual([2, 4])
  })
})
