// 目前正在走的路段：按下「開始走這段」時記錄定位檢查結果，送出回饋時一起送。
// 走訪期間持續記錄 GPS 軌跡（每秒最多一點），不論目前在哪個畫面；
// 都存在 sessionStorage，走到一半重新整理頁面不會遺失。
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'

import { useGeo } from '@/lib/geolocation'
import { resetSteps } from '@/lib/motion'
import { addPoint, type WalkPoint } from '@/lib/walklog'

export interface WalkStart {
  segId: string
  startedAt: string
  startLat: number
  startLng: number
  startDistanceM: number
  startAccuracyM: number
  /** 青蛙走到路段終點的時間 */
  finishedAt?: string
}

/** 開始走一段路時，與路段的距離上限（公尺；伺服器也會檢查） */
export const WALK_START_RADIUS_M = 50
/** 本機測試用：backstage/.env.local 設 VITE_SKIP_WALK_CHECK=1 時不檢查距離，青蛙改為自動前進（伺服器另設 SKIP_WALK_CHECK=1） */
export const SKIP_WALK_CHECK = import.meta.env.VITE_SKIP_WALK_CHECK === '1'

const KEY = 'currentWalk'
const TRACK_KEY = 'currentWalkTrack'
function load<T>(k: string, d: T): T {
  try { return JSON.parse(sessionStorage.getItem(k) ?? 'null') ?? d } catch { return d }
}
function save(k: string, v: unknown) {
  try { if (v == null) sessionStorage.removeItem(k); else sessionStorage.setItem(k, JSON.stringify(v)) } catch { /* 無痕模式、容量滿 */ }
}

export const useWalk = defineStore('walk', () => {
  const current = ref<WalkStart | null>(load<WalkStart | null>(KEY, null))
  const track = ref<WalkPoint[]>(current.value ? load<WalkPoint[]>(TRACK_KEY, []) : [])
  watch(current, (v) => save(KEY, v), { deep: true })

  // 走訪中：每筆新定位都記進軌跡（不論在哪個畫面）
  const { pos } = useGeo()
  let unsaved = 0
  watch(pos, (p) => {
    const w = current.value
    if (!w || !p) return
    const t = (p.t ?? Date.now()) - Date.parse(w.startedAt)
    if (t < 0) return
    if (addPoint(track.value, { t, lat: p.lat, lng: p.lng, acc: p.accuracy }) && ++unsaved >= 5) {
      save(TRACK_KEY, track.value)
      unsaved = 0
    }
  })

  function start(w: WalkStart) {
    current.value = w
    track.value = [{ t: 0, lat: w.startLat, lng: w.startLng, acc: Math.round(w.startAccuracyM) }]
    resetSteps()
    save(TRACK_KEY, track.value)
  }
  /** 走到終點的時間（只記第一次） */
  function markFinished() {
    if (current.value && !current.value.finishedAt) current.value = { ...current.value, finishedAt: new Date().toISOString() }
  }
  function finish() {
    current.value = null
    track.value = []
    save(TRACK_KEY, null)
  }
  return { current, track, start, markFinished, finish }
})
