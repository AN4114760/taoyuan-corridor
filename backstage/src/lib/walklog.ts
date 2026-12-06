// 實地走訪紀錄：GPS 軌跡、走完路段的時間、距離、停留位置。送出回饋時一起送到後台。

/** 軌跡點：t 為距開始走訪的毫秒數；s 為投影到路段上的距離（公尺） */
export interface WalkPoint { t: number; lat: number; lng: number; acc: number; s?: number }

export interface WalkStop {
  lat: number
  lng: number
  /** 距開始走訪的秒數 */
  startS: number
  endS: number
  durationS: number
  /** 沿路位置（公尺） */
  along?: number
}

export interface WalkSummary {
  durationS: number
  distanceM: number
  stops: WalkStop[]
}

/** 兩點至少隔多久才記錄（毫秒） */
export const LOG_EVERY_MS = 1000
/** 最多記錄幾點（每秒一點約 2 小時） */
export const MAX_WALK_POINTS = 7200
/** 精度比這差的點不拿來算距離與停留 */
const GOOD_ACC_M = 30
/** 停留：在這個半徑內 */
export const STOP_RADIUS_M = 8
/** 停留：至少這麼久（秒） */
export const STOP_MIN_S = 20

export function distM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000, rad = Math.PI / 180
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

/** 加入一點：太密（< LOG_EVERY_MS）或超過上限就不加。回傳是否有加入 */
export function addPoint(track: WalkPoint[], p: WalkPoint): boolean {
  const last = track[track.length - 1]
  if (track.length >= MAX_WALK_POINTS || (last && p.t - last.t < LOG_EVERY_MS)) return false
  track.push({ t: Math.round(p.t), lat: +p.lat.toFixed(7), lng: +p.lng.toFixed(7), acc: Math.round(p.acc), s: p.s == null ? undefined : Math.round(p.s * 10) / 10 })
  return true
}

/** 停留位置：連續的點都落在中心 STOP_RADIUS_M 內、持續 STOP_MIN_S 秒以上 */
export function detectStops(track: WalkPoint[], radiusM = STOP_RADIUS_M, minS = STOP_MIN_S): WalkStop[] {
  const pts = track.filter((p) => p.acc <= GOOD_ACC_M)
  const stops: WalkStop[] = []
  let i = 0
  while (i < pts.length) {
    let j = i + 1
    let c = { lat: pts[i].lat, lng: pts[i].lng }
    while (j < pts.length && distM(c, pts[j]) <= radiusM) {
      const n = j - i + 1
      c = { lat: c.lat + (pts[j].lat - c.lat) / n, lng: c.lng + (pts[j].lng - c.lng) / n }
      j++
    }
    const dur = (pts[j - 1].t - pts[i].t) / 1000
    if (dur >= minS) {
      const ss = pts.slice(i, j).map((p) => p.s).filter((s): s is number => s != null)
      stops.push({
        lat: +c.lat.toFixed(7), lng: +c.lng.toFixed(7),
        startS: Math.round(pts[i].t / 1000), endS: Math.round(pts[j - 1].t / 1000), durationS: Math.round(dur),
        along: ss.length ? Math.round((ss.reduce((a, b) => a + b, 0) / ss.length) * 10) / 10 : undefined,
      })
      i = j
    } else i++
  }
  return stops
}

/** 走過的距離：只用精度夠的點，忽略小於精度的抖動 */
export function walkedDistance(track: WalkPoint[]): number {
  const pts = track.filter((p) => p.acc <= GOOD_ACC_M)
  let d = 0
  let prev = pts[0]
  for (const p of pts.slice(1)) {
    const step = distM(prev, p)
    if (step < Math.max(3, (prev.acc + p.acc) / 4)) continue // 抖動
    if (step / Math.max(1, (p.t - prev.t) / 1000) > 4) { prev = p; continue } // 跳點（> 4 m/s）
    d += step
    prev = p
  }
  return Math.round(d)
}

export function summarize(track: WalkPoint[], startedAt: string, finishedAt: string): WalkSummary {
  return {
    durationS: Math.max(0, Math.round((Date.parse(finishedAt) - Date.parse(startedAt)) / 1000)),
    distanceM: walkedDistance(track),
    stops: detectStops(track),
  }
}

export const formatDuration = (s: number) => {
  const m = Math.floor(s / 60), r = Math.round(s % 60)
  return m ? `${m} 分 ${r} 秒` : `${r} 秒`
}
