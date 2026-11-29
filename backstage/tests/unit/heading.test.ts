// 手機朝向的平滑：跨過正北（359° → 1°）時不能繞一大圈
import { describe, expect, it } from 'vitest'

import { smoothAngle } from '../../src/lib/heading'

describe('smoothAngle', () => {
  it('第一筆直接採用', () => expect(smoothAngle(null, 123)).toBe(123))
  it('跨過正北走近路', () => {
    const v = smoothAngle(359, 1, 0.5)
    expect(v).toBeCloseTo(0, 5)
  })
  it('一般情況往新值靠近', () => {
    expect(smoothAngle(90, 100, 0.25)).toBeCloseTo(92.5, 5)
  })
})
