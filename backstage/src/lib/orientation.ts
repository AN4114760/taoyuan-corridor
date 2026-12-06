// 鎖定螢幕方向：iPhone App 用 Capacitor 外掛；瀏覽器盡量用 screen.orientation.lock（多數手機瀏覽器不支援，就靠畫面提示使用者轉向）
import { Capacitor } from '@capacitor/core'
import { ScreenOrientation } from '@capacitor/screen-orientation'

type Lockable = { lock?: (o: string) => Promise<void>; unlock?: () => void }

export async function lockLandscape(): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ScreenOrientation')) {
      await ScreenOrientation.lock({ orientation: 'landscape' })
      return true
    }
    const so = screen.orientation as unknown as Lockable | undefined
    if (so?.lock) { await so.lock('landscape'); return true }
  } catch { /* 不支援 */ }
  return false
}

export async function unlockOrientation() {
  try {
    if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('ScreenOrientation')) await ScreenOrientation.unlock()
    else (screen.orientation as unknown as Lockable | undefined)?.unlock?.()
  } catch { /* 不支援 */ }
}
