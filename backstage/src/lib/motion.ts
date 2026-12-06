// 手機動態感測（加速度計）偵測腳步：讓青蛙跟著使用者「走」或「停」，GPS 只負責校正位置。
// iPhone 要在使用者點按時呼叫 DeviceMotionEvent.requestPermission（見 startMotion）。
import { ref } from 'vue'

/** 加速度合力（扣掉重力後）超過這個值才算一步（m/s²） */
const STEP_THRESHOLD = 1.1
/** 兩步之間至少隔多久（毫秒）；約每秒 3.3 步的上限 */
const MIN_STEP_GAP_MS = 300
/** 超過這麼久沒有腳步就當作停下來（毫秒） */
export const STILL_AFTER_MS = 1500
/** 平均步長（公尺），用來把步頻換成速度 */
export const STRIDE_M = 0.65

/** 腳步偵測：加速度合力先低通、再扣掉慢速平均（重力），越過門檻往上時算一步 */
export class StepDetector {
  private fast = 0
  private slow = 9.81
  private armed = true
  private gaps: number[] = []
  lastStepAt = -Infinity
  steps = 0

  /** a：含重力的加速度合力（m/s²）；t：毫秒。回傳這次是不是一步 */
  push(a: number, t: number): boolean {
    this.slow += (a - this.slow) * 0.02
    this.fast += (a - this.slow - this.fast) * 0.35
    if (this.fast < STEP_THRESHOLD * 0.4) this.armed = true
    if (!this.armed || this.fast < STEP_THRESHOLD || t - this.lastStepAt < MIN_STEP_GAP_MS) return false
    this.armed = false
    const gap = t - this.lastStepAt
    if (gap < 2000) this.gaps = [...this.gaps.slice(-5), gap]
    else this.gaps = []
    this.lastStepAt = t
    this.steps++
    return true
  }

  walking(t: number) { return t - this.lastStepAt < STILL_AFTER_MS }

  /** 依最近幾步的步頻估計步行速度（m/s）；資料不足時回傳一般步速 */
  speed(): number {
    if (this.gaps.length < 2) return 1.1
    const mean = this.gaps.reduce((s, g) => s + g, 0) / this.gaps.length
    return Math.max(0.5, Math.min(2.2, (STRIDE_M * 1000) / mean))
  }
}

/** 'off' 還沒開始、'on' 有收到感測資料、'denied' 被拒絕、'unsupported' 裝置沒有感測器 */
export const motionStatus = ref<'off' | 'on' | 'denied' | 'unsupported'>('off')
export const detector = new StepDetector()
/** 每偵測到一步就 +1（給畫面用） */
export const stepCount = ref(0)

type PermissionCtor = { requestPermission?: () => Promise<'granted' | 'denied'> }
let listening = false

function onMotion(e: DeviceMotionEvent) {
  const g = e.accelerationIncludingGravity
  if (!g || g.x == null || g.y == null || g.z == null) return
  if (motionStatus.value !== 'on') motionStatus.value = 'on'
  if (detector.push(Math.hypot(g.x, g.y, g.z), performance.now())) stepCount.value = detector.steps
}

/** 開始偵測腳步。必須在使用者點按的處理函式裡「第一個」呼叫（iPhone 的權限規定） */
export async function startMotion(): Promise<boolean> {
  if (listening) return motionStatus.value !== 'denied'
  if (typeof DeviceMotionEvent === 'undefined') { motionStatus.value = 'unsupported'; return false }
  const req = (DeviceMotionEvent as unknown as PermissionCtor).requestPermission
  if (req) {
    try {
      if ((await req()) !== 'granted') { motionStatus.value = 'denied'; return false }
    } catch { motionStatus.value = 'denied'; return false }
  }
  window.addEventListener('devicemotion', onMotion)
  listening = true
  // 桌機等沒有感測器的裝置：等一下仍沒有資料就當作不支援
  setTimeout(() => { if (motionStatus.value === 'off') motionStatus.value = 'unsupported' }, 2000)
  return true
}

/** 開始新的走訪時把腳步數歸零 */
export function resetSteps() {
  detector.steps = 0
  stepCount.value = 0
}

/** 現在是否在走（有感測器時才有意義） */
export const isWalking = () => detector.walking(performance.now())
