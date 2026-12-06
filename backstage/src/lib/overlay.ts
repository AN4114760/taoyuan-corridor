// 錄影畫面左上角的小地圖＋座標：直接畫進影片（像行車記錄器的 GPS 浮水印），每一格都看得出拍攝位置。
// 小地圖北朝上、以目前位置為中心，畫出路段、走過的軌跡、目前位置與比例尺；不用底圖圖磚（避免跨網域與載入延遲）。

export interface OverlayInput {
  pos: { lat: number; lng: number; accuracy: number } | null
  /** 路段的 GeoJSON geometry */
  geometry?: { type: string; coordinates: unknown } | null
  segColor?: string
  track: { lat: number; lng: number; acc: number }[]
  title?: string
  now: Date
  recording: boolean
}

/** 小地圖半徑（公尺） */
const RADIUS_M = 60

type Ring = [number, number][]
function rings(g: OverlayInput['geometry']): { rings: Ring[]; closed: boolean } {
  if (!g) return { rings: [], closed: false }
  const c = g.coordinates as unknown
  switch (g.type) {
    case 'LineString': return { rings: [c as Ring], closed: false }
    case 'MultiLineString': return { rings: c as Ring[], closed: false }
    case 'Polygon': return { rings: c as Ring[], closed: true }
    case 'MultiPolygon': return { rings: (c as Ring[][]).flat(), closed: true }
    default: return { rings: [], closed: false }
  }
}

export function drawOverlay(ctx: CanvasRenderingContext2D, W: number, H: number, o: OverlayInput) {
  const u = H / 720 // 以 720p 為基準等比例縮放
  const pad = 16 * u
  const size = Math.round(220 * u)
  const x0 = pad, y0 = pad

  // ---- 小地圖 ----
  ctx.save()
  ctx.beginPath()
  ctx.roundRect(x0, y0, size, size, 14 * u)
  ctx.fillStyle = 'rgba(245, 247, 242, 0.92)'
  ctx.fill()
  ctx.clip()
  if (o.pos) {
    const lat0 = o.pos.lat, lng0 = o.pos.lng
    const kx = Math.cos((lat0 * Math.PI) / 180) * 111320, ky = 110540
    const px = (size / 2) / RADIUS_M
    const P = (lng: number, lat: number): [number, number] => [x0 + size / 2 + (lng - lng0) * kx * px, y0 + size / 2 - (lat - lat0) * ky * px]
    const g = rings(o.geometry)
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    for (const r of g.rings) {
      ctx.beginPath()
      r.forEach(([lng, lat], i) => { const [x, y] = P(lng, lat); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y) })
      if (g.closed) { ctx.closePath(); ctx.fillStyle = hexA(o.segColor ?? '#2563eb', 0.35); ctx.fill() }
      ctx.strokeStyle = o.segColor ?? '#2563eb'
      ctx.lineWidth = (g.closed ? 3 : 8) * u
      ctx.stroke()
    }
    // 走過的軌跡
    const tr = o.track.filter((p) => p.acc <= 30)
    if (tr.length > 1) {
      ctx.beginPath()
      tr.forEach((p, i) => { const [x, y] = P(p.lng, p.lat); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y) })
      ctx.strokeStyle = '#1d4ed8'
      ctx.lineWidth = 4 * u
      ctx.stroke()
    }
    // 目前位置（含精度圈）
    const cx = x0 + size / 2, cy = y0 + size / 2
    ctx.beginPath()
    ctx.arc(cx, cy, Math.min(size / 2, o.pos.accuracy * px), 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(37, 99, 235, 0.15)'
    ctx.fill()
    ctx.beginPath()
    ctx.arc(cx, cy, 8 * u, 0, Math.PI * 2)
    ctx.fillStyle = '#2563eb'
    ctx.fill()
    ctx.lineWidth = 3 * u
    ctx.strokeStyle = '#fff'
    ctx.stroke()
    // 比例尺 20 m
    const bar = 20 * px
    ctx.fillStyle = '#111'
    ctx.fillRect(x0 + size - 14 * u - bar, y0 + size - 16 * u, bar, 3 * u)
    ctx.font = `600 ${13 * u}px -apple-system, "PingFang TC", sans-serif`
    ctx.textAlign = 'right'
    ctx.fillText('20 m', x0 + size - 14 * u, y0 + size - 22 * u)
  } else {
    ctx.fillStyle = '#555'
    ctx.font = `600 ${18 * u}px -apple-system, "PingFang TC", sans-serif`
    ctx.textAlign = 'center'
    ctx.fillText('定位中…', x0 + size / 2, y0 + size / 2)
  }
  // 北
  ctx.textAlign = 'center'
  ctx.fillStyle = '#b91c1c'
  ctx.font = `700 ${15 * u}px -apple-system, sans-serif`
  ctx.fillText('N ▲', x0 + 26 * u, y0 + 24 * u)
  ctx.restore()
  ctx.lineWidth = 2 * u
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'
  ctx.beginPath()
  ctx.roundRect(x0, y0, size, size, 14 * u)
  ctx.stroke()

  // ---- 座標與時間 ----
  const lines = [
    o.pos ? `${o.pos.lat.toFixed(6)}, ${o.pos.lng.toFixed(6)}` : '—, —',
    `${o.pos ? `±${Math.round(o.pos.accuracy)} m・` : ''}${o.now.toLocaleString('zh-TW', { hour12: false })}`,
  ]
  if (o.title) lines.push(o.title)
  ctx.font = `600 ${17 * u}px ui-monospace, Menlo, monospace`
  const lh = 24 * u
  const bw = Math.max(size, ...lines.map((l) => ctx.measureText(l).width + 20 * u))
  const by = y0 + size + 8 * u
  ctx.fillStyle = 'rgba(0, 0, 0, 0.6)'
  ctx.beginPath()
  ctx.roundRect(x0, by, bw, lines.length * lh + 12 * u, 10 * u)
  ctx.fill()
  ctx.fillStyle = '#fff'
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  lines.forEach((l, i) => {
    ctx.font = i === 2 ? `600 ${16 * u}px -apple-system, "PingFang TC", sans-serif` : `600 ${17 * u}px ui-monospace, Menlo, monospace`
    ctx.fillText(l, x0 + 10 * u, by + 6 * u + lh * (i + 0.5))
  })
  ctx.textBaseline = 'alphabetic'
  if (o.recording) {
    ctx.fillStyle = '#ef4444'
    ctx.beginPath()
    ctx.arc(x0 + size - 18 * u, y0 + 20 * u, 7 * u, 0, Math.PI * 2)
    ctx.fill()
  }
}

function hexA(hex: string, a: number) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return `rgba(37,99,235,${a})`
  const n = parseInt(m[1], 16)
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`
}
