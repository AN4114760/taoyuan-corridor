// 實地走訪的定位穩定化：站著不動不晃、精度差不採用、跳點擋掉、真的走動會跟上
import { describe, expect, it } from 'vitest'

import { AlongTracker, DEAD_BAND_M } from '../../src/lib/scene/track'

describe('AlongTracker', () => {
  it('站著不動、GPS 在 ±4m 內跳動 → 青蛙不動', () => {
    const t = new AlongTracker()
    const jitter = [0, 3, -2, 4, -4, 1, -3, 2, 0, -1]
    const targets = jitter.map((j, i) => t.update(20 + j, 8, i * 1000).target)
    const moved = new Set(targets).size - 1
    expect(moved).toBeLessThanOrEqual(1)
    expect(Math.abs(targets.at(-1)! - 20)).toBeLessThan(DEAD_BAND_M + 1)
  })
  it('精度超過 25m 的定位不採用', () => {
    const t = new AlongTracker()
    t.update(10, 5, 0)
    const r = t.update(60, 40, 1000)
    expect(r).toEqual({ target: 10, quality: 'poor' })
  })
  it('單一跳點擋掉；連續跳到同一處就當作真的移動', () => {
    const t = new AlongTracker()
    t.update(10, 5, 0)
    expect(t.update(80, 5, 1000).quality).toBe('poor')
    expect(t.update(80, 5, 2000).quality).toBe('poor')
    expect(t.update(80, 5, 3000).target).toBe(80)
  })
  it('以 1.2 m/s 走 30 秒 → 估計位置跟上（誤差 < 5m）', () => {
    const t = new AlongTracker()
    let last = 0
    for (let i = 0; i <= 30; i++) last = t.update(1.2 * i + (i % 2 ? 2 : -2), 6, i * 1000).target!
    expect(Math.abs(last - 36)).toBeLessThan(5)
  })
})
