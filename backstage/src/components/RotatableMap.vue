<script setup lang="ts">
// 可旋轉的地圖（App 地圖分頁用）：MapLibre 原生支援兩指旋轉；指北針按鈕在 MapTab。
// 路段畫法、設施圖標與 CorridorMap（Leaflet）相同；沒有 WebGL 的裝置由 MapTab 改用 CorridorMap。
import maplibregl, { type GeoJSONSource, type StyleSpecification } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { buildStyle } from '@/lib/basemap'
import type { FeatureType, MapFeature, Segment } from '@/types'
import { LEVEL_COLOR } from '@/types'

const props = withDefaults(defineProps<{
  segments: Segment[]
  features?: MapFeature[]
  selectedId?: string | null
  siteId: string
  userPos?: { lat: number; lng: number; accuracy: number } | null
}>(), { features: () => [], selectedId: null, userPos: null })

const emit = defineEmits<{
  (e: 'select-segment', id: string | null): void
  /** 地圖方位角改變（度，0 = 正北朝上）；userRotate 表示是使用者用手指轉的 */
  (e: 'rotate', bearing: number, userRotate: boolean): void
  /** 使用者拖曳地圖（跟隨模式要停止） */
  (e: 'user-move'): void
}>()

const el = ref<HTMLDivElement>()
let map: maplibregl.Map | null = null
let ready = false
let fitted = false
const markers: maplibregl.Marker[] = []

const ICONS = import.meta.glob('../../../icons/*.svg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>
const iconUrl = (type: string) => Object.entries(ICONS).find(([k]) => k.endsWith(`/${type}.svg`))?.[1] ?? ''
const TYPES: Record<FeatureType, { name: string; facility: boolean; show: boolean }> = {
  hospital: { name: '醫院', facility: true, show: true },
  'care-home': { name: '安養機構', facility: true, show: true },
  clinic: { name: '診所', facility: true, show: false },
  'bus-stop': { name: '公車站', facility: false, show: true },
  'accessible-pickup': { name: '無障礙上下車點', facility: false, show: true },
  'accessible-parking': { name: '身障優先車格', facility: false, show: true },
  'access-ramp': { name: '無障礙坡道', facility: false, show: true },
  'tactile-paving': { name: '導盲磚', facility: false, show: true },
  'audible-signal': { name: '有聲號誌', facility: false, show: true },
  crosswalk: { name: '行人穿越道', facility: false, show: true },
}
const ORDER: Record<string, number> = { missing: 0, good: 1, caution: 2, severe: 3 }
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

// 底圖載入失敗時的備案：OSM 點陣圖磚
const FALLBACK: StyleSpecification = {
  version: 8,
  sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap contributors' } },
  layers: [{ id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -1, 'raster-brightness-max': 0.97 } }],
}

function segmentData() {
  return {
    type: 'FeatureCollection' as const,
    features: props.segments.map((s) => ({
      type: 'Feature' as const,
      geometry: JSON.parse(s.geometry),
      properties: { id: s.id, color: LEVEL_COLOR[s.level], order: ORDER[s.level] ?? 0, sel: s.id === props.selectedId ? 1 : 0 },
    })),
  }
}

/** 以公尺為半徑的圓（精度圈） */
function circle(lat: number, lng: number, r: number) {
  const k = Math.cos((lat * Math.PI) / 180)
  const ring = Array.from({ length: 49 }, (_, i) => {
    const a = (i / 48) * 2 * Math.PI
    return [lng + (r * Math.cos(a)) / (111_320 * k), lat + (r * Math.sin(a)) / 111_320]
  })
  return { type: 'Polygon' as const, coordinates: [ring] }
}
function userData() {
  const u = props.userPos
  if (!u) return { type: 'FeatureCollection' as const, features: [] }
  return {
    type: 'FeatureCollection' as const,
    features: [
      { type: 'Feature' as const, geometry: circle(u.lat, u.lng, u.accuracy), properties: { kind: 'acc' } },
      { type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [u.lng, u.lat] }, properties: { kind: 'dot' } },
    ],
  }
}

function drawSegments() {
  if (!map || !ready) return
  ;(map.getSource('segs') as GeoJSONSource).setData(segmentData())
  if (!fitted && props.segments.length) {
    const b = new maplibregl.LngLatBounds()
    for (const s of props.segments) {
      const g = JSON.parse(s.geometry)
      const walk = (c: unknown): void => { if (typeof (c as number[])[0] === 'number') b.extend(c as [number, number]); else (c as unknown[]).forEach(walk) }
      walk(g.coordinates)
    }
    map.fitBounds(b, { padding: 20, duration: 0 })
    fitted = true
  }
}
function drawUser() {
  if (map && ready) (map.getSource('me') as GeoJSONSource).setData(userData())
}
function featureCard(f: MapFeature) {
  const t = TYPES[f.type]
  const badge = f.verified ? '<span class="badge ok">已現勘</span>' : '<span class="badge todo">待現勘</span>'
  return `<div class="card"><h4>${esc(f.name || t.name)}${badge}</h4><div class="muted">${t.name}</div>
    ${f.address ? `<div>地址：${esc(f.address)}</div>` : ''}
    <div class="muted">來源：${esc(f.source ?? '–')}${f.verified ? '' : '｜資料未經本研究現地確認'}</div></div>`
}
function drawFeatures() {
  markers.forEach((m) => m.remove())
  markers.length = 0
  if (!map) return
  for (const f of props.features) {
    const t = TYPES[f.type]
    if (!t?.show) continue
    const size = t.facility ? 48 : 38
    const img = Object.assign(document.createElement('img'), { src: iconUrl(f.type), alt: t.name, className: 'feat-icon' })
    img.style.width = img.style.height = `${size}px`
    if (t.facility) img.style.zIndex = '2'
    const m = new maplibregl.Marker({ element: img, anchor: 'center' })
      .setLngLat([f.lng, f.lat])
      .setPopup(new maplibregl.Popup({ offset: size / 2, maxWidth: '280px' }).setHTML(featureCard(f)))
      .addTo(map)
    markers.push(m)
  }
}

function setup(style: StyleSpecification) {
  map = new maplibregl.Map({
    container: el.value!, style, center: [121.2692, 24.9772], zoom: 16, maxZoom: 20,
    pitchWithRotate: false, dragRotate: true, touchPitch: false, attributionControl: { compact: true },
  })
  map.touchZoomRotate.enableRotation()
  map.on('load', () => {
    map!.addSource('segs', { type: 'geojson', data: segmentData() })
    map!.addSource('me', { type: 'geojson', data: userData() })
    const lineLayout: maplibregl.LineLayerSpecification['layout'] = { 'line-join': 'round', 'line-cap': 'round', 'line-sort-key': ['get', 'order'] }
    map!.addLayer({ id: 'seg-casing', type: 'line', source: 'segs', layout: lineLayout,
      paint: { 'line-color': ['case', ['==', ['get', 'sel'], 1], '#1e3a8a', '#2b2b2b'], 'line-width': ['case', ['==', ['get', 'sel'], 1], 15, 11], 'line-opacity': 0.9 } })
    map!.addLayer({ id: 'seg-line', type: 'line', source: 'segs', layout: lineLayout, paint: { 'line-color': ['get', 'color'], 'line-width': 7 } })
    map!.addLayer({ id: 'me-acc', type: 'fill', source: 'me', filter: ['==', ['get', 'kind'], 'acc'], paint: { 'fill-color': '#2563eb', 'fill-opacity': 0.12 } })
    map!.addLayer({ id: 'me-acc-line', type: 'line', source: 'me', filter: ['==', ['get', 'kind'], 'acc'], paint: { 'line-color': '#2563eb', 'line-width': 1 } })
    map!.addLayer({ id: 'me-dot', type: 'circle', source: 'me', filter: ['==', ['get', 'kind'], 'dot'],
      paint: { 'circle-radius': 7, 'circle-color': '#2563eb', 'circle-stroke-color': '#fff', 'circle-stroke-width': 3 } })
    ready = true
    drawSegments(); drawUser()
  })
  // 點路段：線很細，點擊範圍放寬 10px；同一處有多段時取嚴重程度最高的
  map.on('click', (e) => {
    const p = e.point
    const hits = map!.queryRenderedFeatures([[p.x - 10, p.y - 10], [p.x + 10, p.y + 10]], { layers: ['seg-casing'] })
    const top = hits.sort((a, b) => (b.properties.order as number) - (a.properties.order as number))[0]
    emit('select-segment', top ? String(top.properties.id) : null)
  })
  map.on('mousemove', (e) => {
    const p = e.point
    map!.getCanvas().style.cursor = map!.queryRenderedFeatures([[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]], { layers: ['seg-casing'] }).length ? 'pointer' : ''
  })
  map.on('rotate', (e) => emit('rotate', map!.getBearing(), !!(e as { originalEvent?: unknown }).originalEvent))
  map.on('dragstart', (e) => { if ((e as { originalEvent?: unknown }).originalEvent) emit('user-move') })
  drawFeatures()
}

onMounted(async () => {
  let style: StyleSpecification
  try { style = await buildStyle(props.siteId) } catch { style = FALLBACK }
  setup(style)
})
onBeforeUnmount(() => { markers.forEach((m) => m.remove()); map?.remove(); map = null })

watch(() => [props.segments, props.selectedId], drawSegments)
watch(() => props.features, drawFeatures)
watch(() => props.userPos, drawUser)

defineExpose({
  flyTo: (lat: number, lng: number, z = 18) => map?.flyTo({ center: [lng, lat], zoom: z }),
  /** 轉回正北朝上 */
  resetNorth: () => map?.easeTo({ bearing: 0, duration: 400 }),
  /** 跟隨手機方向時設定方位角；center 有值時同時把地圖中心移到該點 */
  setBearing: (bearing: number, center?: { lat: number; lng: number }) =>
    map?.easeTo({ bearing, ...(center ? { center: [center.lng, center.lat] } : {}), duration: 250, easing: (t) => t }),
})
</script>

<template>
  <div ref="el" class="rot-map"></div>
</template>

<style>
.rot-map { width: 100%; height: 100%; background: #f2f2ef; }
.rot-map .feat-icon { filter: drop-shadow(0 1px 2px rgba(0, 0, 0, .28)); cursor: pointer; }
.rot-map .maplibregl-popup-content { border-radius: 10px; padding: 10px 12px; }
.rot-map .card h4 { margin: 0 0 4px; font-size: 14px; }
.rot-map .muted { color: #888; font-size: 12px; }
</style>
