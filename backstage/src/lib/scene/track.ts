// 實地走訪：把 GPS 換算成「沿路段走了幾公尺」後再穩定化，青蛙才不會站著不動也前後晃
//   1. 精度太差（> MAX_ACCURACY_M）的定位不採用
//   2. 速度檢查：換算速度超過步行上限的跳點不採用（連續被擋 RESET_AFTER 次就當作真的移動了）
//   3. 一維卡爾曼濾波（位置＋速度），定位越不準、權重越低
//   4. 死區：估計值變動 < DEAD_BAND_M 時青蛙不動

export const MAX_ACCURACY_M = 25
export const DEAD_BAND_M = 2
export const MAX_SPEED_MPS = 3 // 約 10.8 km/h，快走／慢跑上限
const RESET_AFTER = 3
const ACCEL_NOISE = 0.5 // m/s²，步行速度變化的程度

export interface TrackResult {
  /** 青蛙要前往的位置（公尺）；null 表示還沒有可用的定位 */
  target: number | null
  /** 這次定位有沒有被採用；poor 表示精度太差或是跳點 */
  quality: 'ok' | 'poor'
}

export class AlongTracker {
  private s = 0
  private v = 0
  private p00 = 0
  private p01 = 0
  private p11 = 0
  private t = 0
  private ready = false
  private rejected = 0
  private target: number | null = null

  /** s：定位投影到路段上的距離（公尺）；accuracy：定位精度（公尺）；t：時間（毫秒） */
  update(s: number, accuracy: number, t: number): TrackResult {
    if (!(accuracy <= MAX_ACCURACY_M)) return { target: this.target, quality: 'poor' }
    const r = Math.max(accuracy, 3) ** 2
    if (!this.ready) return this.reset(s, r, t)

    const dt = Math.max(0.1, (t - this.t) / 1000)
    // 預測
    const s0 = this.s + this.v * dt
    const q = ACCEL_NOISE ** 2
    const p00 = this.p00 + dt * (2 * this.p01 + dt * this.p11) + q * dt ** 4 / 4
    const p01 = this.p01 + dt * this.p11 + q * dt ** 3 / 2
    const p11 = this.p11 + q * dt ** 2

    // 跳點：超過步行速度上限，且超出定位誤差能解釋的範圍
    const jump = Math.abs(s - this.s) - accuracy
    if (jump > MAX_SPEED_MPS * dt) {
      if (++this.rejected < RESET_AFTER) return { target: this.target, quality: 'poor' }
      return this.reset(s, r, t)
    }
    this.rejected = 0

    // 更新
    const k0 = p00 / (p00 + r), k1 = p01 / (p00 + r)
    const y = s - s0
    this.s = s0 + k0 * y
    this.v = this.v + k1 * y
    this.p00 = (1 - k0) * p00
    this.p01 = (1 - k0) * p01
    this.p11 = p11 - k1 * p01
    this.t = t
    if (this.target == null || Math.abs(this.s - this.target) >= DEAD_BAND_M) this.target = this.s
    return { target: this.target, quality: 'ok' }
  }

  private reset(s: number, r: number, t: number): TrackResult {
    Object.assign(this, { s, v: 0, p00: r, p01: 0, p11: 1, t, ready: true, rejected: 0, target: s })
    return { target: s, quality: 'ok' }
  }
}
