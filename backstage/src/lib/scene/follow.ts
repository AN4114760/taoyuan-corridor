// 青蛙怎麼跟著使用者：有腳步感測時，腳步決定「走／停」與速度，GPS（已濾波）只負責校正位置；
// 沒有腳步感測（桌機、使用者拒絕）時，維持原本的做法：直接追 GPS。

/** 青蛙最多可以比 GPS 估計位置超前多少公尺（GPS 有延遲，腳步比較即時） */
export const LEAD_M = 6
/** GPS 落後青蛙超過這個距離，表示使用者往回走或青蛙跑太快，青蛙往回追 */
export const BACK_M = 8
/** 站著不動時，GPS 與青蛙相差超過這個距離才校正（GPS 已濾波＋2m 死區，站著時的飄移通常在這之內） */
export const SNAP_M = 5
/** 走路時每落後 GPS 1 公尺，速度加快多少（m/s）：步長估得偏短時也能跟上 */
const CATCH_UP = 0.25
/** 只追 GPS 時的速度上限（m/s） */
export const GPS_ONLY_VMAX = 1.6

export interface FollowInput {
  along: number              // 青蛙目前位置（公尺）
  gps: number | null         // GPS 濾波後的沿路位置；null 表示還沒有可用定位
  dt: number                 // 秒
  length: number             // 路段長（公尺）
  /** 腳步感測：null 表示沒有感測器，改為只追 GPS */
  steps: { walking: boolean; speed: number } | null
}

export interface FollowResult { along: number; moving: boolean }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
const toward = (from: number, to: number, maxStep: number) => from + clamp(to - from, -maxStep, maxStep)

export function follow({ along, gps, dt, length, steps }: FollowInput): FollowResult {
  let next = along
  if (!steps) {
    if (gps != null) next = toward(along, gps, GPS_ONLY_VMAX * dt)
  } else if (steps.walking) {
    // 速度＝步頻估計＋依落後 GPS 的距離加速（超前時放慢），所以不會越走越落後
    const v = gps != null ? clamp(steps.speed + CATCH_UP * (gps - along), 0.3, 2.5) : steps.speed
    if (gps != null && gps < along - BACK_M) next = toward(along, gps, steps.speed * dt) // 往回走
    else {
      next = along + v * dt
      if (gps != null) next = Math.min(next, Math.max(along, gps + LEAD_M))
    }
  } else if (gps != null && Math.abs(gps - along) > SNAP_M) {
    // 停下來但青蛙與 GPS 差距明顯（例如走路時落後了一些）：慢慢補上
    next = toward(along, gps, 0.8 * dt)
  }
  next = clamp(next, 0, length)
  const moved = Math.abs(next - along)
  return { along: next, moving: steps ? steps.walking && moved > 0.001 : moved > 0.2 * dt }
}
