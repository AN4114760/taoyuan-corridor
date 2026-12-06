<script setup lang="ts">
// 後台：一筆實地走訪的紀錄——走完的時間、距離、步數、停留位置，點開看 GPS 軌跡地圖
import { nextTick, onBeforeUnmount, ref } from 'vue'

import { api } from '@/lib/api'
import L from '@/lib/leaflet'
import { formatDuration, type WalkPoint } from '@/lib/walklog'
import type { Feedback, Segment } from '@/types'

const props = defineProps<{ f: Feedback; seg?: Segment | null }>()
const w = props.f.walk!
const open = ref(false)
const loading = ref(false)
const err = ref<string | null>(null)
const mapEl = ref<HTMLDivElement>()
let map: L.Map | null = null

const clock = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–')
const at = (s: number) => clock(new Date(Date.parse(w.startedAt) + s * 1000).toISOString())

async function toggle() {
  open.value = !open.value
  if (!open.value || map) return
  loading.value = true
  err.value = null
  try {
    const track = await api<WalkPoint[]>(`feedback/${props.f.id}/track`, { admin: true })
    await nextTick()
    draw(track)
  } catch (e) {
    err.value = (e as Error).message
  } finally {
    loading.value = false
  }
}

function draw(track: WalkPoint[]) {
  if (!mapEl.value) return
  map = L.map(mapEl.value, { attributionControl: false })
  // 先設定視野（畫以公尺為單位的停留圈需要）
  const c0 = track[0] ?? { lat: w.startLat, lng: w.startLng }
  map.setView([c0.lat, c0.lng], 18)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 20, maxNativeZoom: 19 }).addTo(map)
  const group = L.featureGroup().addTo(map)
  if (props.seg) L.geoJSON(JSON.parse(props.seg.geometry), { style: { color: '#9ca3af', weight: 8, opacity: 0.6, fillOpacity: 0.3 } }).addTo(group)
  const good = track.filter((p) => p.acc <= 30)
  const poor = track.filter((p) => p.acc > 30)
  if (good.length) {
    L.polyline(good.map((p) => [p.lat, p.lng]), { color: '#2563eb', weight: 4 }).addTo(group)
    L.circleMarker([good[0].lat, good[0].lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#16a34a', fillOpacity: 1 }).bindTooltip('起點').addTo(group)
    const last = good[good.length - 1]
    L.circleMarker([last.lat, last.lng], { radius: 7, color: '#fff', weight: 2, fillColor: '#111827', fillOpacity: 1 }).bindTooltip('終點').addTo(group)
  }
  // 每個 GPS 點：滑過看時間與精度
  for (const p of track) {
    L.circleMarker([p.lat, p.lng], { radius: 2.5, color: p.acc > 30 ? '#f59e0b' : '#1d4ed8', weight: 0, fillOpacity: 0.8 })
      .bindTooltip(`${at(p.t / 1000)}・精度 ${p.acc} m${p.s != null ? `・沿路 ${Math.round(p.s)} m` : ''}`).addTo(group)
  }
  for (const s of w.stops ?? []) {
    L.circle([s.lat, s.lng], { radius: 8, color: '#dc2626', weight: 2, fillColor: '#dc2626', fillOpacity: 0.2 })
      .bindTooltip(`停留 ${formatDuration(s.durationS)}（${at(s.startS)}–${at(s.endS)}）`).addTo(group)
  }
  for (const m of props.f.moments ?? []) {
    L.circleMarker([m.lat, m.lng], { radius: 6, color: '#fff', weight: 2, fillColor: ['#b91c1c', '#ea580c', '#ca8a04', '#65a30d', '#15803d'][m.safety - 1], fillOpacity: 1 })
      .bindTooltip(`感受 ${m.safety}${m.note ? `：${m.note}` : ''}`).addTo(group)
  }
  if (poor.length) err.value = `${poor.length} 個點精度較差（> 30 m，以橘色標示，不列入距離與停留計算）`
  const b = group.getBounds()
  if (b.isValid()) map.fitBounds(b, { padding: [20, 20], maxZoom: 19 })
}
onBeforeUnmount(() => map?.remove())
</script>

<template>
  <div class="walk">
    <div class="row">
      <b>實地走訪</b>
      <span>{{ clock(w.startedAt) }} → {{ clock(w.finishedAt) }}</span>
      <span v-if="w.durationS != null">歷時 <b>{{ formatDuration(w.durationS) }}</b></span>
      <span v-if="w.distanceM != null">走了 <b>{{ w.distanceM }} m</b></span>
      <span v-if="w.steps != null">{{ w.steps }} 步</span>
      <span>停留 <b>{{ w.stops?.length ?? 0 }}</b> 處</span>
      <span v-if="w.reachedEnd === false" class="chip warn">未走到終點</span>
      <span class="grow"></span>
      <button v-if="w.trackPoints" @click="toggle">{{ open ? '收起軌跡' : `看 GPS 軌跡（${w.trackPoints} 點）` }}</button>
      <span v-else class="muted">（舊版 App，沒有軌跡）</span>
    </div>
    <ul v-if="w.stops?.length" class="stops">
      <li v-for="(s, i) in w.stops" :key="i">
        停留 {{ i + 1 }}：{{ at(s.startS) }} 起 {{ formatDuration(s.durationS) }}<template v-if="s.along != null">・距起點 {{ Math.round(s.along) }} m</template>
        <small class="muted">（{{ s.lat.toFixed(6) }}, {{ s.lng.toFixed(6) }}）</small>
      </li>
    </ul>
    <p v-if="loading" class="muted">載入軌跡…</p>
    <p v-if="err" class="muted">{{ err }}</p>
    <div v-show="open" ref="mapEl" class="map"></div>
  </div>
</template>

<style scoped>
.walk { background: #f0f6ff; border-radius: 8px; padding: 8px 10px; display: flex; flex-direction: column; gap: 6px; font-size: 14px; }
.row { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.stops { margin: 0; padding-left: 18px; }
.map { height: 320px; border-radius: 8px; overflow: hidden; }
.chip.warn { background: #fff4d6; color: #8a5a00; }
</style>
