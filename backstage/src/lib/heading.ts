// 手機朝向（指南針）：給地圖「跟著手機方向旋轉」用。
// iPhone 要在使用者點按時呼叫 requestPermission；Android 用 deviceorientationabsolute（相對正北）。
import { ref } from 'vue'

type OrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number }
type PermissionCtor = { requestPermission?: () => Promise<'granted' | 'denied'> }

/** 目前朝向（度，0 = 正北、順時針）；沒有資料時為 null */
export const heading = ref<number | null>(null)
let listening = false
let evName: 'deviceorientationabsolute' | 'deviceorientation' = 'deviceorientation'

/** 角度的低通濾波：處理 359° → 1° 的跳躍，讓旋轉平順 */
export function smoothAngle(prev: number | null, next: number, k = 0.25) {
  if (prev == null) return next
  const diff = ((next - prev + 540) % 360) - 180
  return (prev + diff * k + 360) % 360
}

function onOrientation(e: Event) {
  const o = e as OrientationEvent
  let h: number | null = null
  if (typeof o.webkitCompassHeading === 'number') h = o.webkitCompassHeading // iPhone：已是相對正北
  else if (o.alpha != null && (o.absolute || e.type === 'deviceorientationabsolute')) h = 360 - o.alpha
  if (h == null || Number.isNaN(h)) return
  // 螢幕橫放時補上螢幕轉角
  const screenAngle = (screen.orientation?.angle ?? 0)
  heading.value = smoothAngle(heading.value, (h + screenAngle) % 360)
}

/** 開始讀取朝向；回傳 false 表示這台裝置不支援或使用者拒絕 */
export async function startHeading(): Promise<boolean> {
  if (listening) return true
  if (typeof DeviceOrientationEvent === 'undefined') return false
  const req = (DeviceOrientationEvent as unknown as PermissionCtor).requestPermission
  if (req) {
    try { if ((await req()) !== 'granted') return false } catch { return false }
  }
  evName = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation'
  window.addEventListener(evName, onOrientation)
  listening = true
  // 桌機等沒有感測器的裝置：等一下仍沒有資料就當作不支援
  await new Promise((r) => setTimeout(r, 1200))
  if (heading.value == null) { stopHeading(); return false }
  return true
}

export function stopHeading() {
  window.removeEventListener(evName, onOrientation)
  listening = false
  heading.value = null
}
