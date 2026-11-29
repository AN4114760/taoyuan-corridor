// 即時錄影：錄影時同步記錄 GPS 軌跡，結束後用軌跡找出「人在選定路段上」的時間區間，
// 自動選出影片中對應的段落（可以提早開始錄，多錄的頭尾會被排除）。
import { distanceToGeometry } from './geo'
import type { Segment } from '@/types'

/** 軌跡點：t 為距錄影開始的毫秒數 */
export interface TrackPoint { t: number; lat: number; lng: number; acc: number }
export interface Clip { start: number; end: number } // 秒

/** 距離路段多近算「在路段上」（公尺）；人行道寬度＋GPS 誤差 */
export const ON_SEGMENT_M = 15
/** 精度比這差的軌跡點不拿來判斷 */
const MAX_ACCURACY_M = 30
/** 片段前後各多留幾秒，避免剛好切在路段端點 */
const PAD_S = 3

/**
 * 找出錄影中人在路段上的時間區間（第一次進入～最後一次離開）。
 * 沒有任何軌跡點在路段附近時回傳 null。
 */
export function clipWindow(track: TrackPoint[], seg: Pick<Segment, 'geometry'>, durationS: number): Clip | null {
  const g = JSON.parse(seg.geometry)
  const inside = track.filter((p) => p.acc <= MAX_ACCURACY_M && distanceToGeometry(p.lat, p.lng, g) <= ON_SEGMENT_M)
  if (!inside.length) return null
  const first = inside[0].t / 1000, last = inside[inside.length - 1].t / 1000
  return { start: Math.max(0, Math.floor(first - PAD_S)), end: Math.min(durationS, Math.ceil(last + PAD_S)) }
}

/** 軌跡最多每秒一點（GPS 回報可能更密） */
export function pushTrackPoint(track: TrackPoint[], p: TrackPoint) {
  const prev = track[track.length - 1]
  if (prev && Math.floor(p.t / 1000) === Math.floor(prev.t / 1000)) {
    if (p.acc < prev.acc) track[track.length - 1] = p
    return
  }
  track.push(p)
}

/** 影片播到第 tSec 秒時的位置：在前後兩個軌跡點之間內插；超出軌跡範圍時取頭尾 */
export function positionAt(track: TrackPoint[], tSec: number): { lat: number; lng: number } | null {
  if (!track.length) return null
  const t = tSec * 1000
  if (t <= track[0].t) return { lat: track[0].lat, lng: track[0].lng }
  const last = track[track.length - 1]
  if (t >= last.t) return { lat: last.lat, lng: last.lng }
  let lo = 0, hi = track.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (track[mid].t <= t) lo = mid; else hi = mid
  }
  const a = track[lo], b = track[hi]
  const k = (t - a.t) / (b.t - a.t || 1)
  return { lat: a.lat + (b.lat - a.lat) * k, lng: a.lng + (b.lng - a.lng) * k }
}

export const fmtClock = (s: number) => {
  const t = Math.max(0, Math.round(s))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}
