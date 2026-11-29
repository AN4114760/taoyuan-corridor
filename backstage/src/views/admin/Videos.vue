<script setup lang="ts">
// 影片：志工／錄影人員上傳的影片（檔案在 Firebase Storage，紀錄在地端伺服器）
// 地圖標出每支影片拍攝的位置；點開看路段、GPS 軌跡（藍色為自動選出的路段片段），播放時直接跳到片段
// 影片可以左右轉 90 度（手機直拍、橫拍）；播放時地圖上的橘點跟著影片秒數移動
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import CorridorMap, { type MapLine, type Overlay } from '@/components/CorridorMap.vue'
import { api } from '@/lib/api'
import { fmtClock, positionAt, type TrackPoint } from '@/lib/clip'
import { firebaseConfigured } from '@/lib/firebase'
import { SITE_ID, useData } from '@/stores/data'
import { type Video, VIDEO_PROCESSING, type VideoProcessing } from '@/types'

const data = useData()
const videos = ref<Video[] | null>(null)
const error = ref<string | null>(null)
const filter = ref<VideoProcessing | ''>('')
const segFilter = ref('')
const q = ref('')
const selected = ref<Video | null>(null)
const form = ref<{ processing: VideoProcessing; adminNote: string }>({ processing: 'pending', adminNote: '' })
const saving = ref(false)
const saved = ref(false)

const fmt = (iso: string) => new Date(iso).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })
const fmtSize = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${(b / 1024 ** 2).toFixed(1)} MB`)
const segName = (id?: string) => {
  const s = id ? data.segmentById.get(id) : null
  return s ? `${s.road_name || '未命名道路'}${s.from || s.to ? `（${s.from || '?'} → ${s.to || '?'}）` : ''}` : id ? id : '未指定路段'
}
const PROC_COLOR: Record<VideoProcessing, string> = { pending: '#f59e0b', processing: '#2563eb', processed: '#16a34a', unusable: '#9ca3af' }

async function load() {
  error.value = null
  try { videos.value = await api<Video[]>('videos', { admin: true }) } catch (e) { error.value = (e as Error).message }
}
onMounted(() => { load(); data.loadPublic().catch((e) => { error.value = e.message }) })

const rows = computed(() => (videos.value ?? []).filter((v) =>
  (!filter.value || v.processing === filter.value) && (!segFilter.value || v.segId === segFilter.value) &&
  (!q.value || `${v.fileName} ${v.recorderName} ${v.note ?? ''} ${segName(v.segId)}`.includes(q.value))))
const totalBytes = computed(() => rows.value.reduce((s, v) => s + v.sizeBytes, 0))
const segOptions = computed(() => [...new Set((videos.value ?? []).map((v) => v.segId).filter(Boolean))] as string[])

// ---- 地圖：每支影片一個點（片段中間的軌跡點；選檔上傳的沒有軌跡，用路段中心） ----
const where = (v: Video) => v.where ?? (v.segId ? data.segmentById.get(v.segId)?.centroid : undefined)
const overlays = computed<Overlay[]>(() => [{
  key: 'videos', name: '影片', color: '#2563eb',
  points: rows.value.flatMap((v) => {
    const w = where(v)
    return w ? [{ id: v.id, lat: w.lat, lng: w.lng, color: PROC_COLOR[v.processing] }] : []
  }),
}])
const track = ref<TrackPoint[]>([])
const lines = computed<MapLine[]>(() => {
  const v = selected.value
  if (!v || !track.value.length) return []
  const all = track.value.map((p) => [p.lat, p.lng] as [number, number])
  const inClip = v.clip ? track.value.filter((p) => p.t / 1000 >= v.clip!.start && p.t / 1000 <= v.clip!.end).map((p) => [p.lat, p.lng] as [number, number]) : []
  return [
    { key: 'all', points: all, color: '#6b7280', weight: 3, dash: '6 6', fit: !inClip.length },
    { key: 'clip', points: inClip, color: '#2563eb', weight: 6, fit: true },
  ]
})
const map = ref<InstanceType<typeof CorridorMap>>()

async function open(v: Video) {
  selected.value = v
  form.value = { processing: v.processing, adminNote: v.adminNote ?? '' }
  track.value = []
  if (v.trackPoints) {
    try { track.value = await api<TrackPoint[]>(`videos/${v.id}/track`, { admin: true }) } catch (e) { error.value = (e as Error).message }
  } else {
    const w = where(v)
    if (w) map.value?.flyTo(w.lat, w.lng)
  }
}
function onPoint(_key: string, id: string) {
  const v = videos.value?.find((x) => x.id === id)
  if (v) open(v)
}

// ---- 播放：直接跳到路段片段，播到片段結尾暫停 ----
const player = ref<HTMLVideoElement>()
const clipOnly = ref(true)
const rotation = ref(0) // 0／90／180／270
const playing = ref(false)
const curTime = ref(0)
const duration = ref(0)
watch(selected, () => { clipOnly.value = true; rotation.value = 0; playing.value = false; curTime.value = 0; duration.value = 0 })

// ---- 旋轉：轉 90／270 度時影片的寬高對調，塞進同一個框 ----
const stage = ref<HTMLDivElement>()
const stageSize = ref({ w: 0, h: 0 })
const ro = new ResizeObserver(([e]) => { stageSize.value = { w: e.contentRect.width, h: e.contentRect.height } })
watch(stage, (el, old) => { if (old) ro.unobserve(old); if (el) ro.observe(el) })
onBeforeUnmount(() => { ro.disconnect(); cancelAnimationFrame(raf) })
const sideways = computed(() => rotation.value % 180 !== 0)
const videoStyle = computed(() => {
  const { w, h } = stageSize.value
  return sideways.value
    ? { width: `${h}px`, height: `${w}px`, transform: `translate(-50%, -50%) rotate(${rotation.value}deg)` }
    : { width: `${w}px`, height: `${h}px`, transform: `translate(-50%, -50%) rotate(${rotation.value}deg)` }
})
const rotate = (deg: number) => { rotation.value = (rotation.value + deg + 360) % 360 }

// ---- 播放控制（旋轉後原生控制列也會跟著轉，所以用自己的控制列） ----
let raf = 0
function tickTime() {
  const v = player.value
  if (v) curTime.value = v.currentTime
  if (playing.value) raf = requestAnimationFrame(tickTime)
}
function onPlay() { playing.value = true; cancelAnimationFrame(raf); raf = requestAnimationFrame(tickTime) }
function onPause() { playing.value = false; tickTime() }
function togglePlay() { const v = player.value; if (!v) return; if (v.paused) v.play(); else v.pause() }
function seek(t: number) { const v = player.value; if (v) { v.currentTime = t; curTime.value = t } }
function onDuration() {
  const v = player.value
  if (v && Number.isFinite(v.duration)) duration.value = v.duration
  else if (selected.value?.durationS) duration.value = selected.value.durationS
}
/** 影片目前秒數在地圖上的位置（只有 App 錄影、有 GPS 軌跡的影片才有） */
const cursor = computed(() => (track.value.length && (playing.value || curTime.value > 0) ? positionAt(track.value, curTime.value) : null))

function onLoaded() {
  const v = player.value
  if (!v) return
  onDuration()
  const start = selected.value?.clip?.start ?? 0
  // Chrome 錄的 webm 沒有長度資訊，先跳到很後面讓瀏覽器算出長度，再回到片段開頭
  if (!Number.isFinite(v.duration)) {
    v.currentTime = 1e9
    v.addEventListener('durationchange', () => { onDuration(); seek(start) }, { once: true })
  } else seek(start)
}
function onTime() {
  const v = player.value, c = selected.value?.clip
  if (!v) return
  if (!playing.value) curTime.value = v.currentTime
  if (c && clipOnly.value && !v.paused && v.currentTime >= c.end) v.pause()
}
function playClip() {
  const v = player.value, c = selected.value?.clip
  if (!v || !c) return
  v.currentTime = c.start
  v.play()
}

async function save() {
  if (!selected.value) return
  saving.value = true
  try {
    Object.assign(selected.value, await api<Video>(`videos/${selected.value.id}`, { method: 'PATCH', admin: true, body: form.value }))
    saved.value = true
    setTimeout(() => { saved.value = false }, 1500)
  } catch (e) { error.value = (e as Error).message } finally { saving.value = false }
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }))
  Object.assign(document.createElement('a'), { href: url, download: name }).click()
  URL.revokeObjectURL(url)
}
/** GPS 軌跡 → GeoJSON（QGIS 可開；coordTimes 為每點在影片中的秒數，可用來替影格標位置） */
function exportTrack() {
  const v = selected.value
  if (!v || !track.value.length) return
  const fc = {
    type: 'FeatureCollection',
    features: [{
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: track.value.map((p) => [p.lng, p.lat]) },
      properties: { video_id: v.id, seg_id: v.segId, recorded_at: v.recordedAt, clip_start: v.clip?.start, clip_end: v.clip?.end,
        coordTimes: track.value.map((p) => p.t / 1000), accuracy_m: track.value.map((p) => p.acc) },
    }],
  }
  download(`${v.id}_track.geojson`, JSON.stringify(fc), 'application/geo+json')
}

function exportCsv() {
  const head = ['id', 'file_name', 'recorder', 'user_id', 'seg_id', 'source', 'recorded_at', 'uploaded_at', 'duration_s', 'clip_start', 'clip_end',
    'lat', 'lng', 'track_points', 'size_bytes', 'note', 'processing', 'admin_note', 'storage_path', 'download_url']
  const esc = (x: unknown) => { const s = x == null ? '' : String(x); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const lines = rows.value.map((v) => [v.id, v.fileName, v.recorderName, v.userId, v.segId, v.source, v.recordedAt, v.uploadedAt, v.durationS,
    v.clip?.start, v.clip?.end, v.where?.lat, v.where?.lng, v.trackPoints, v.sizeBytes, v.note, v.processing, v.adminNote, v.storagePath, v.downloadUrl].map(esc).join(','))
  download('videos.csv', '﻿' + [head.join(','), ...lines].join('\n'), 'text/csv;charset=utf-8')
}
</script>

<template>
  <div class="page">
    <div class="row">
      <h2 class="grow">影片（{{ rows.length }} 支・{{ fmtSize(totalBytes) }}）</h2>
      <select v-model="segFilter">
        <option value="">全部路段</option>
        <option v-for="id in segOptions" :key="id" :value="id">{{ segName(id) }}</option>
      </select>
      <select v-model="filter">
        <option value="">全部處理狀態</option>
        <option v-for="(label, k) in VIDEO_PROCESSING" :key="k" :value="k">{{ label }}</option>
      </select>
      <input v-model="q" placeholder="搜尋檔名、上傳者、路段、備註" />
      <button @click="load">重新整理</button>
      <button :disabled="!rows.length" @click="exportCsv">匯出 CSV</button>
    </div>
    <p v-if="!firebaseConfigured" class="muted">提醒：這台伺服器還沒設定 Firebase，目前無法上傳影片（README「錄影上傳的 Firebase 設定」）。</p>
    <p v-if="error" class="err">{{ error }}</p>

    <div class="layout" :class="{ split: selected }">
      <div class="main">
        <div class="card mapbox">
          <CorridorMap v-if="data.segments.length" ref="map" :segments="data.segments" :site-id="SITE_ID" :selected-id="selected?.segId ?? null"
            :overlays="overlays" :lines="lines" :cursor="cursor" @select-point="onPoint" />
          <div class="legend">
            <span v-for="(label, k) in VIDEO_PROCESSING" :key="k"><i :style="{ background: PROC_COLOR[k] }"></i>{{ label }}</span>
            <span><i class="line"></i>路段片段</span><span><i class="line dash"></i>其他軌跡</span><span><i class="cur"></i>影片目前位置</span>
          </div>
        </div>
        <div class="card list">
          <p v-if="!videos" class="muted">載入中…</p>
          <table v-else>
            <thead><tr><th>路段／檔名</th><th>上傳者</th><th>來源</th><th>片段</th><th>拍攝</th><th>大小</th><th>處理</th></tr></thead>
            <tbody>
              <tr v-for="v in rows" :key="v.id" :class="{ on: selected?.id === v.id }" @click="open(v)">
                <td class="name"><b>{{ segName(v.segId) }}</b><small class="muted block">{{ v.fileName }}</small><small v-if="v.note" class="muted block">{{ v.note }}</small></td>
                <td>{{ v.recorderName }}</td>
                <td>{{ v.source === 'camera' ? 'App 錄影' : '檔案' }}<small v-if="v.trackPoints" class="muted block">GPS {{ v.trackPoints }} 點</small></td>
                <td>{{ v.clip ? `${fmtClock(v.clip.start)}–${fmtClock(v.clip.end)}` : '整段' }}</td>
                <td>{{ fmt(v.recordedAt) }}</td>
                <td>{{ fmtSize(v.sizeBytes) }}</td>
                <td><span class="chip" :class="`p-${v.processing}`">{{ VIDEO_PROCESSING[v.processing] }}</span></td>
              </tr>
              <tr v-if="!rows.length"><td colspan="7" class="muted">沒有影片</td></tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="selected" class="card detail">
        <div class="row"><b class="grow name">{{ segName(selected.segId) }}</b><button @click="selected = null">×</button></div>
        <small class="muted">{{ selected.recorderName }}・{{ fmt(selected.recordedAt) }}・{{ selected.source === 'camera' ? 'App 即時錄影' : '選擇檔案上傳' }}</small>
        <div ref="stage" class="stage">
          <video ref="player" :key="selected.id" :src="selected.downloadUrl" playsinline preload="metadata" :style="videoStyle"
            @loadedmetadata="onLoaded" @durationchange="onDuration" @timeupdate="onTime" @play="onPlay" @pause="onPause" @ended="onPause" @click="togglePlay"></video>
        </div>
        <div class="ctrl">
          <button class="icon" :aria-label="playing ? '暫停' : '播放'" @click="togglePlay">{{ playing ? '❚❚' : '▶' }}</button>
          <input class="grow" type="range" min="0" :max="duration || 0" step="0.1" :value="curTime" @input="seek(Number(($event.target as HTMLInputElement).value))" />
          <span class="time">{{ fmtClock(curTime) }} / {{ fmtClock(duration) }}</span>
        </div>
        <div class="row">
          <button @click="rotate(-90)">↺ 向左轉 90°</button>
          <button @click="rotate(90)">↻ 向右轉 90°</button>
          <span v-if="rotation" class="muted">已旋轉 {{ rotation }}°</span>
          <span v-if="!track.length" class="muted grow right">（選檔上傳的影片沒有 GPS 軌跡）</span>
        </div>
        <div v-if="selected.clip" class="row">
          <span class="grow">路段片段 {{ fmtClock(selected.clip.start) }}–{{ fmtClock(selected.clip.end) }}</span>
          <button @click="playClip">▶ 播放片段</button>
        </div>
        <label v-if="selected.clip" class="check"><input v-model="clipOnly" type="checkbox" /> 播到片段結尾自動暫停</label>
        <div class="row">
          <a :href="selected.downloadUrl" target="_blank" rel="noreferrer">下載原檔</a>
          <button v-if="track.length" class="linkbtn" @click="exportTrack">下載 GPS 軌跡（GeoJSON）</button>
        </div>
        <small v-if="selected.note" class="muted">上傳者備註：{{ selected.note }}</small>
        <label>處理狀態
          <select v-model="form.processing">
            <option v-for="(label, k) in VIDEO_PROCESSING" :key="k" :value="k">{{ label }}</option>
          </select>
        </label>
        <label>備註（上傳者在 App「紀錄」看得到）<textarea v-model="form.adminNote" rows="2" maxlength="500"></textarea></label>
        <div class="row"><button class="primary" :disabled="saving" @click="save">儲存</button><span v-if="saved" class="muted">已儲存</span></div>
        <small class="muted">Storage 路徑：{{ selected.storagePath }}</small>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.page > p { margin: 0; }
.layout { display: grid; grid-template-columns: 1fr; gap: 12px; }
.layout.split { grid-template-columns: minmax(0, 1fr) 400px; }
@media (max-width: 900px) { .layout.split { grid-template-columns: 1fr; } }
.main { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.mapbox { position: relative; height: 420px; padding: 0; overflow: hidden; }
.mapbox > :first-child { position: absolute; inset: 0; }
.legend { position: absolute; z-index: 1000; left: 10px; bottom: 10px; background: rgba(255, 255, 255, .92); border-radius: 8px; padding: 6px 10px; font-size: 12px; display: flex; flex-wrap: wrap; gap: 4px 10px; max-width: calc(100% - 80px); }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 4px; vertical-align: -1px; }
.legend i.line { width: 18px; height: 4px; border-radius: 2px; background: #2563eb; }
.legend i.line.dash { background: repeating-linear-gradient(90deg, #6b7280 0 5px, transparent 5px 9px); }
.list { overflow-x: auto; padding: 0; }
tbody tr { cursor: pointer; }
tbody tr:hover, tbody tr.on { background: var(--primary-soft); }
.name { word-break: break-all; }
.block { display: block; }
.detail { display: flex; flex-direction: column; gap: 10px; align-self: start; position: sticky; top: 0; }
.stage { position: relative; width: 100%; height: 300px; background: #000; border-radius: 8px; overflow: hidden; }
.stage video { position: absolute; left: 50%; top: 50%; object-fit: contain; transition: transform .2s; cursor: pointer; }
.ctrl { display: flex; align-items: center; gap: 8px; }
.ctrl .icon { width: 38px; padding: 6px 0; }
.ctrl .time { font-variant-numeric: tabular-nums; font-size: 13px; white-space: nowrap; }
.right { text-align: right; }
.legend i.cur { background: #F08A24; border: 2px solid #fff; box-shadow: 0 0 0 1px #F08A24; }
.detail label { display: flex; flex-direction: column; gap: 4px; font-size: 14px; }
.detail label.check { flex-direction: row; align-items: center; gap: 6px; }
.linkbtn { border: 0; background: none; color: var(--primary); padding: 0; text-decoration: underline; }
.chip.p-processing { background: #dbeafe; color: #1e40af; }
.chip.p-processed { background: #e3f6e8; color: #17692f; }
.chip.p-unusable { background: #fde2e1; color: #9f1d24; }
</style>
