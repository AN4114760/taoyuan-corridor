<script setup lang="ts">
// 即時錄影：相機預覽 → 開始錄（可以提早，還沒走到路段也可以）→ 錄影中同步記錄 GPS 軌跡 →
// 停止後依軌跡自動選出「人在路段上」的片段，可預覽、微調 → 上傳到 Firebase Storage，登記路段、片段與軌跡
// 拍攝時固定橫向；畫面有導引虛線（人行道、路側設施放在右 2/3），左上角的小地圖與座標會一起錄進影片
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'

import { api } from '@/lib/api'
import { type Clip, clipWindow, fmtClock, ON_SEGMENT_M, pushTrackPoint, type TrackPoint } from '@/lib/clip'
import { firebaseConfigured } from '@/lib/firebase'
import { distanceToSegment } from '@/lib/geo'
import { formatDistance, useGeo } from '@/lib/geolocation'
import { lockLandscape, unlockOrientation } from '@/lib/orientation'
import { drawOverlay } from '@/lib/overlay'
import { sceneTitle } from '@/lib/scene/config'
import { ensureFirebaseUser, uploadVideoFile } from '@/lib/videos'
import { useData } from '@/stores/data'
import { LEVEL_COLOR, LEVEL_LABEL } from '@/types'

type Phase = 'preview' | 'recording' | 'review' | 'uploading' | 'done'
/** 手機記憶體有限：錄到這個長度自動停止 */
const MAX_MINUTES = 20

const route = useRoute()
const router = useRouter()
const data = useData()
const { pos, status: geoStatus } = useGeo()
const segId = String(route.params.segId)
const seg = computed(() => data.segmentById.get(segId) ?? null)
onMounted(() => data.loadPublic().catch((e) => { error.value = e.message }))

const phase = ref<Phase>('preview')
const error = ref<string | null>(null)
const dist = computed(() => (seg.value && pos.value ? distanceToSegment(pos.value.lat, pos.value.lng, seg.value) : null))
const onSeg = computed(() => dist.value != null && dist.value <= ON_SEGMENT_M)

// ---- 相機 ----
const live = ref<HTMLVideoElement>()
let stream: MediaStream | null = null
async function openCamera() {
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false,
    })
    if (live.value) { live.value.srcObject = stream; live.value.play().catch(() => { /* autoplay 規則：靜音影片通常允許 */ }) }
  } catch (e) {
    error.value = (e as Error).name === 'NotAllowedError' ? '相機權限被拒絕，請到手機設定允許瀏覽器使用相機' : `無法開啟相機：${(e as Error).message}`
  }
}
function closeCamera() { stream?.getTracks().forEach((t) => t.stop()); stream = null }
onMounted(() => { if (firebaseConfigured) openCamera() })

// ---- 合成畫面：相機影像＋左上角小地圖與座標（錄進影片）；導引虛線只顯示在螢幕上 ----
const frame = ref<HTMLCanvasElement>()
const frameAspect = ref(16 / 9)
let drawRaf = 0
const geom = computed(() => { try { return seg.value ? JSON.parse(seg.value.geometry) : null } catch { return null } })
function drawFrame() {
  drawRaf = requestAnimationFrame(drawFrame)
  const v = live.value, c = frame.value
  if (!v || !c || v.readyState < 2 || !v.videoWidth) return
  if (c.width !== v.videoWidth || c.height !== v.videoHeight) {
    c.width = v.videoWidth; c.height = v.videoHeight
    frameAspect.value = v.videoWidth / v.videoHeight
  }
  const ctx = c.getContext('2d')!
  ctx.drawImage(v, 0, 0, c.width, c.height)
  drawOverlay(ctx, c.width, c.height, {
    pos: pos.value, geometry: geom.value, segColor: seg.value ? LEVEL_COLOR[seg.value.level] : undefined,
    track, title: seg.value ? `${sceneTitle(seg.value.id) ?? seg.value.road_name ?? '未命名道路'}・${seg.value.id.split('-').pop()}` : undefined,
    now: new Date(), recording: phase.value === 'recording',
  })
}
onMounted(() => { drawRaf = requestAnimationFrame(drawFrame) })

// ---- 橫向：拍攝時鎖定橫向（iPhone App）；鎖不住時提示使用者轉向 ----
const portrait = ref(false)
const mq = window.matchMedia('(orientation: portrait)')
const onOrient = () => { portrait.value = mq.matches }
onOrient()
mq.addEventListener('change', onOrient)
watch(() => phase.value === 'preview' || phase.value === 'recording', (cam) => { if (cam) lockLandscape(); else unlockOrientation() }, { immediate: true })

// 錄影時不讓螢幕關閉（關閉螢幕相機會停止）
let wakeLock: { release(): Promise<void> } | null = null
async function keepAwake(on: boolean) {
  try {
    if (on) wakeLock = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<typeof wakeLock> } }).wakeLock?.request('screen') ?? null
    else { await wakeLock?.release(); wakeLock = null }
  } catch { /* 不支援就算了 */ }
}

// ---- 錄影＋GPS 軌跡 ----
const MIME = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
let recorder: MediaRecorder | null = null
let chunks: Blob[] = []
let t0 = 0
const elapsed = ref(0)
const track: TrackPoint[] = []
const visited = ref(false) // 錄影中曾經走到路段上
let timer = 0

function startRec() {
  if (!stream || portrait.value) return
  const mimeType = MIME.find((m) => MediaRecorder.isTypeSupported(m))
  // 錄合成後的畫面（含小地圖與座標）；瀏覽器不支援 captureStream 時退回錄相機原始畫面
  const c = frame.value as (HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream }) | undefined
  const src = c?.captureStream && c.width ? c.captureStream(30) : stream
  try {
    recorder = new MediaRecorder(src, { mimeType, videoBitsPerSecond: 2_500_000 })
  } catch (e) { error.value = `這個瀏覽器不支援錄影：${(e as Error).message}`; return }
  chunks = []
  track.length = 0
  visited.value = false
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
  recorder.onstop = finish
  t0 = Date.now()
  elapsed.value = 0
  recorder.start(1000)
  phase.value = 'recording'
  addPoint()
  timer = window.setInterval(() => {
    elapsed.value = (Date.now() - t0) / 1000
    if (elapsed.value >= MAX_MINUTES * 60) stopRec()
  }, 250)
  keepAwake(true)
}
function addPoint() {
  const p = pos.value
  if (phase.value !== 'recording' || !p) return
  pushTrackPoint(track, { t: Date.now() - t0, lat: p.lat, lng: p.lng, acc: p.accuracy })
  if (onSeg.value) visited.value = true
}
watch(pos, addPoint)
function stopRec() {
  clearInterval(timer)
  if (recorder?.state === 'recording') recorder.stop()
  keepAwake(false)
}

// ---- 預覽與片段 ----
const blob = ref<Blob | null>(null)
const blobUrl = ref<string | null>(null)
const durationS = ref(0)
const clip = ref<Clip | null>(null)
const autoClip = ref<Clip | null>(null)
const player = ref<HTMLVideoElement>()

function finish() {
  durationS.value = (Date.now() - t0) / 1000
  const type = recorder?.mimeType || chunks[0]?.type || 'video/webm'
  blob.value = new Blob(chunks, { type })
  blobUrl.value = URL.createObjectURL(blob.value)
  autoClip.value = seg.value ? clipWindow(track, seg.value, durationS.value) : null
  clip.value = autoClip.value ? { ...autoClip.value } : null
  closeCamera()
  phase.value = 'review'
}
function onLoaded() {
  const v = player.value
  if (!v) return
  // Chrome 錄的 webm 沒有長度資訊，先跳到很後面讓瀏覽器算出長度，再回到片段開頭
  if (!Number.isFinite(v.duration)) {
    v.currentTime = 1e9
    v.addEventListener('durationchange', () => { v.currentTime = clip.value?.start ?? 0 }, { once: true })
  } else v.currentTime = clip.value?.start ?? 0
}
function playClip() {
  const v = player.value
  if (!v || !clip.value) return
  v.currentTime = clip.value.start
  v.play()
}
function onTime() {
  const v = player.value
  if (v && clip.value && !v.paused && v.currentTime >= clip.value.end) v.pause()
}
function useWhole() { clip.value = null }
function useAuto() { clip.value = autoClip.value ? { ...autoClip.value } : null }
function setManual() { clip.value = { start: 0, end: Math.max(1, Math.round(durationS.value)) } }
function retake() {
  if (blobUrl.value) URL.revokeObjectURL(blobUrl.value)
  blob.value = null
  blobUrl.value = null
  phase.value = 'preview'
  openCamera()
}

// ---- 上傳 ----
const note = ref('')
const progress = ref(0)
async function upload() {
  if (!blob.value || !seg.value) return
  phase.value = 'uploading'
  progress.value = 0
  error.value = null
  try {
    const fbUser = await ensureFirebaseUser()
    const ext = blob.value.type.includes('mp4') ? 'mp4' : 'webm'
    const stamp = new Date(t0).toISOString().slice(0, 19).replace(/[-:T]/g, '')
    const name = `${seg.value.id}-${stamp}.${ext}`
    const h = uploadVideoFile(fbUser, blob.value, (r) => { progress.value = r }, name)
    const { storagePath, downloadUrl } = await h.done
    await api('me/videos', {
      method: 'POST', user: true,
      body: {
        fileName: name, sizeBytes: blob.value.size, contentType: blob.value.type.split(';')[0], recordedAt: new Date(t0).toISOString(),
        storagePath, downloadUrl, note: note.value.trim() || undefined, segId: seg.value.id, source: 'camera',
        durationS: durationS.value, clip: clip.value ?? undefined, track,
      },
    })
    phase.value = 'done'
  } catch (e) {
    const code = (e as { code?: string }).code
    error.value = code === 'storage/unauthorized' ? '沒有上傳權限（請確認 Firebase 規則已部署、已啟用匿名登入）' : (e as Error).message
    phase.value = 'review'
  }
}

// 錄好還沒上傳就離開 → 確認
const unsaved = computed(() => phase.value === 'recording' || phase.value === 'review' || phase.value === 'uploading')
onBeforeRouteLeave(() => (!unsaved.value || window.confirm('影片還沒有上傳，確定要離開嗎？')))
const warnLeave = (e: BeforeUnloadEvent) => { if (unsaved.value) e.preventDefault() }
window.addEventListener('beforeunload', warnLeave)
onBeforeUnmount(() => {
  window.removeEventListener('beforeunload', warnLeave)
  clearInterval(timer)
  cancelAnimationFrame(drawRaf)
  mq.removeEventListener('change', onOrient)
  unlockOrientation()
  if (recorder?.state === 'recording') { recorder.onstop = null; recorder.stop() }
  closeCamera()
  keepAwake(false)
  if (blobUrl.value) URL.revokeObjectURL(blobUrl.value)
})
</script>

<template>
  <div class="rec-page" :class="{ shooting: phase === 'preview' || phase === 'recording' }">
    <header class="bar">
      <button class="back" aria-label="返回" @click="router.push(`/app/upload?seg=${encodeURIComponent(segId)}`)">‹</button>
      <div class="grow">
        <b>{{ seg?.road_name || '未命名道路' }}</b>
        <small v-if="seg" class="block"><span class="pill" :style="{ background: LEVEL_COLOR[seg.level] }">{{ LEVEL_LABEL[seg.level] }}</span> {{ seg.from || '?' }} → {{ seg.to || '?' }}</small>
      </div>
    </header>

    <p v-if="!firebaseConfigured" class="card msg">伺服器還沒有設定影片儲存空間，暫時無法上傳。</p>
    <p v-if="error" class="err msg">{{ error }}</p>

    <!-- 相機預覽／錄影中 -->
    <section v-show="phase === 'preview' || phase === 'recording'" class="cam">
      <video ref="live" class="src" autoplay muted playsinline></video>
      <div class="frame" :style="{ aspectRatio: String(frameAspect), width: `min(100cqw, calc(100cqh * ${frameAspect}))` }">
        <canvas ref="frame"></canvas>
        <!-- 導引：人行道、路側設施盡量放在右 2/3（左 1/3 留給小地圖與座標）；只在螢幕上，不會錄進影片 -->
        <div class="guide">
          <i class="v"></i>
          <i class="h"></i>
          <span class="tip">人行道／路側設施放在這一側 →</span>
        </div>
      </div>
      <button class="back float" aria-label="返回" @click="router.push(`/app/upload?seg=${encodeURIComponent(segId)}`)">‹</button>
      <div v-if="portrait" class="rotate">
        <svg viewBox="0 0 64 64" width="64" height="64" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
          <rect x="8" y="20" width="40" height="26" rx="4" /><path d="M44 8a14 14 0 0 1 12 12" /><path d="M56 12v8h-8" />
        </svg>
        <b>請把手機轉成橫向拍攝</b>
        <span>橫向才拍得到整段人行道與路側設施</span>
      </div>
      <div class="status">
        <span v-if="phase === 'recording'" class="recdot">● {{ fmtClock(elapsed) }}</span>
        <span class="geo" :class="{ ok: onSeg }">
          <template v-if="geoStatus !== 'tracking' || dist == null">定位中…</template>
          <template v-else-if="onSeg">在路段上（{{ formatDistance(dist) }}）</template>
          <template v-else>距離路段 {{ formatDistance(dist) }}</template>
        </span>
        <span v-if="phase === 'recording' && visited" class="geo ok">已經過路段 ✓</span>
      </div>
      <div class="controls">
        <p v-if="phase === 'preview'" class="hint">可以先開始錄，走過這段路後再停止；系統會依 GPS 自動選出路段片段</p>
        <p v-else-if="elapsed > (MAX_MINUTES - 2) * 60" class="hint">即將達到 {{ MAX_MINUTES }} 分鐘上限，會自動停止</p>
        <button v-if="phase === 'preview'" class="shutter" aria-label="開始錄影" :disabled="!!error || portrait" @click="startRec"><span></span></button>
        <button v-else class="shutter stop" aria-label="停止錄影" @click="stopRec"><span></span></button>
      </div>
    </section>

    <!-- 預覽與片段 -->
    <section v-if="phase === 'review' || phase === 'uploading'" class="review">
      <video ref="player" :src="blobUrl ?? undefined" controls playsinline preload="metadata" @loadedmetadata="onLoaded" @timeupdate="onTime"></video>
      <div class="card">
        <template v-if="clip">
          <div class="row">
            <b class="grow">{{ autoClip && clip.start === autoClip.start && clip.end === autoClip.end ? '自動選出的路段片段' : '片段' }}</b>
            <span class="muted">{{ fmtClock(clip.start) }}–{{ fmtClock(clip.end) }}（{{ fmtClock(clip.end - clip.start) }}）</span>
          </div>
          <label class="range">開始 {{ fmtClock(clip.start) }}
            <input v-model.number="clip.start" type="range" min="0" :max="Math.max(0, clip.end - 1)" step="1" />
          </label>
          <label class="range">結束 {{ fmtClock(clip.end) }}
            <input v-model.number="clip.end" type="range" :min="clip.start + 1" :max="Math.ceil(durationS)" step="1" />
          </label>
          <div class="row">
            <button @click="playClip">▶ 播放片段</button>
            <button v-if="autoClip" class="link" @click="useAuto">回到自動選段</button>
            <button class="link" @click="useWhole">改用整段影片</button>
          </div>
        </template>
        <template v-else>
          <p v-if="!autoClip" class="warn">錄影期間沒有走到這段路（{{ ON_SEGMENT_M }}m 內），無法自動選段。仍可上傳整段影片，後台會看到 GPS 軌跡。</p>
          <p v-else class="muted">使用整段影片（{{ fmtClock(durationS) }}）</p>
          <div class="row">
            <button v-if="autoClip" class="link" @click="useAuto">改用自動選段</button>
            <button class="link" @click="setManual">手動選片段</button>
          </div>
        </template>
        <small class="muted">影片 {{ fmtClock(durationS) }}・{{ ((blob?.size ?? 0) / 1024 ** 2).toFixed(1) }} MB・GPS 軌跡 {{ track.length }} 點</small>
        <input v-model="note" maxlength="500" placeholder="備註（例如：往桃園醫院方向、機車很多）" :disabled="phase === 'uploading'" />
        <template v-if="phase === 'uploading'">
          <div class="bar-p"><div :style="{ width: `${Math.round(progress * 100)}%` }"></div></div>
          <small>{{ Math.round(progress * 100) }}%，請勿關閉頁面</small>
        </template>
        <div v-else class="row">
          <button class="grow" @click="retake">重錄</button>
          <button class="primary grow big" @click="upload">上傳</button>
        </div>
      </div>
    </section>

    <section v-if="phase === 'done'" class="card done">
      <h2>上傳完成</h2>
      <p class="muted">研究團隊會在後台看到影片、路段片段與 GPS 軌跡。</p>
      <button class="primary big" @click="router.replace('/app/records?tab=videos')">查看上傳紀錄</button>
      <button @click="router.replace('/app/upload')">再拍一段</button>
    </section>
  </div>
</template>

<style scoped>
.rec-page { position: absolute; inset: 0; display: flex; flex-direction: column; background: #111; color: #fff; overflow-y: auto; }
.bar { flex-shrink: 0; display: flex; align-items: center; gap: 10px; padding: calc(10px + env(safe-area-inset-top)) 12px 10px; background: rgba(0, 0, 0, .6); }
.back { width: 36px; height: 36px; border-radius: 50%; border: 0; background: rgba(255, 255, 255, .15); color: #fff; font-size: 24px; line-height: 1; padding: 0; }
.block { display: block; opacity: .85; margin-top: 2px; }
.pill { color: #fff; font-size: 11px; font-weight: 600; padding: 1px 6px; border-radius: 8px; }
.msg { margin: 10px 12px; }
.cam { position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; background: #000; }
/* 相機原始影像只當作來源，畫面上顯示的是合成後的 canvas（iPhone 要讓 video 留在畫面上才會持續解碼） */
.cam video.src { position: absolute; width: 2px; height: 2px; opacity: 0; pointer-events: none; }
.cam { container-type: size; }
.frame { position: relative; }
.frame canvas { width: 100%; height: 100%; display: block; background: #000; }
.guide { position: absolute; inset: 0; pointer-events: none; }
.guide .v { position: absolute; top: 0; bottom: 0; left: 33.333%; border-left: 2px dashed rgba(255, 255, 255, .85); filter: drop-shadow(0 0 2px rgba(0, 0, 0, .7)); }
.guide .h { position: absolute; left: 33.333%; right: 0; top: 66.666%; border-top: 2px dashed rgba(255, 255, 255, .55); filter: drop-shadow(0 0 2px rgba(0, 0, 0, .7)); }
.guide .tip { position: absolute; left: calc(33.333% + 10px); bottom: 10px; font-size: 13px; font-weight: 700; background: rgba(0, 0, 0, .55); padding: 3px 9px; border-radius: 10px; }
.rotate { position: absolute; inset: 0; z-index: 5; background: rgba(0, 0, 0, .82); display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; text-align: center; padding: 20px; }
.rotate b { font-size: 18px; }
.rotate span { font-size: 14px; opacity: .85; }
.back.float { position: absolute; z-index: 6; left: calc(8px + env(safe-area-inset-left)); bottom: calc(10px + env(safe-area-inset-bottom)); display: none; }
.status { position: absolute; top: 10px; right: 10px; left: 40%; display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 6px; }
.status span { background: rgba(0, 0, 0, .65); padding: 4px 10px; border-radius: 14px; font-size: 13px; font-weight: 600; }
.recdot { color: #ff5a52; }
.geo.ok { background: rgba(23, 105, 47, .9) !important; }
.controls { position: absolute; left: 0; right: 0; bottom: calc(18px + env(safe-area-inset-bottom)); display: flex; flex-direction: column; align-items: center; gap: 10px; padding: 0 16px; }
.hint { margin: 0; background: rgba(0, 0, 0, .6); padding: 6px 12px; border-radius: 12px; font-size: 13px; text-align: center; }
.shutter { width: 76px; height: 76px; border-radius: 50%; border: 5px solid #fff; background: transparent; padding: 0; display: flex; align-items: center; justify-content: center; }
.shutter span { width: 58px; height: 58px; border-radius: 50%; background: #e5322d; transition: all .2s; }
.shutter.stop span { width: 30px; height: 30px; border-radius: 6px; }
.shutter:disabled { opacity: .4; }
/* 拍攝中（橫向）：隱藏上方標題列，快門移到右側，畫面盡量大 */
@media (orientation: landscape) {
  .rec-page.shooting { overflow: hidden; }
  .rec-page.shooting .bar { display: none; }
  .rec-page.shooting .back.float { display: block; }
  .rec-page.shooting .cam { padding: 0 calc(110px + env(safe-area-inset-right)) 0 env(safe-area-inset-left); }
  .rec-page.shooting .controls { left: auto; right: env(safe-area-inset-right); top: 0; bottom: 0; width: 110px; justify-content: center; padding: 0 8px; }
  .rec-page.shooting .hint { font-size: 11px; padding: 4px 6px; }
  .rec-page.shooting .status { right: calc(118px + env(safe-area-inset-right)); }
}
.review { display: flex; flex-direction: column; gap: 10px; padding: 0 0 20px; }
.review video { width: 100%; max-height: 50vh; background: #000; }
.review .card, .done { margin: 0 12px; color: var(--text); display: flex; flex-direction: column; gap: 8px; }
.done { margin-top: 20px; }
.range { display: flex; flex-direction: column; gap: 2px; font-size: 14px; }
.range input { width: 100%; }
.link { border: 0; background: none; color: var(--primary); padding: 4px; }
.warn { margin: 0; background: #fff4d6; color: #8a5a00; padding: 8px 10px; border-radius: 8px; font-size: 14px; }
.big { padding: 12px; font-size: 17px; border-radius: 10px; }
.bar-p { height: 8px; border-radius: 4px; background: #e5e7eb; overflow: hidden; }
.bar-p div { height: 100%; background: var(--primary); }
</style>
