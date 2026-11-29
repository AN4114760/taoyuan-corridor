<script setup lang="ts">
// 影片（志工與錄影人員）：1. 先選路段 → 2. 即時錄影（同步記錄 GPS，自動選出路段片段）或選擇既有影片檔
// 選擇的檔案依序上傳到 Firebase Storage（有進度、可取消）→ 登記到帳號的紀錄（含路段）
import type { User } from 'firebase/auth'
import type { UploadTask } from 'firebase/storage'
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import CorridorMap from '@/components/CorridorMap.vue'
import UiIcon from '@/components/UiIcon.vue'
import { api } from '@/lib/api'
import { firebaseConfigured } from '@/lib/firebase'
import { distanceToSegment } from '@/lib/geo'
import { formatDistance, useGeo } from '@/lib/geolocation'
import { ensureFirebaseUser, MAX_VIDEO_BYTES, uploadVideoFile } from '@/lib/videos'
import { SITE_ID, useData } from '@/stores/data'
import { LEVEL_COLOR, LEVEL_LABEL, type Segment } from '@/types'

type Status = 'pending' | 'uploading' | 'done' | 'failed'
interface Item { key: number; file: File; segId: string; note: string; status: Status; progress: number; error?: string }
const STATUS: Record<Status, string> = { pending: '待上傳', uploading: '上傳中', done: '已完成', failed: '失敗' }

const route = useRoute()
const router = useRouter()
const data = useData()
const { pos } = useGeo()
const loadError = ref<string | null>(null)
onMounted(() => data.loadPublic().catch((e) => { loadError.value = e.message }))

// ---- 1. 選路段（地圖點選，或從附近／優先清單選；地圖頁「錄影這段」會帶 ?seg=） ----
const segId = ref<string | null>(typeof route.query.seg === 'string' ? route.query.seg : null)
const seg = computed(() => (segId.value ? data.segmentById.get(segId.value) ?? null : null))
const segName = (s?: Segment | null) => (s ? `${s.road_name || '未命名道路'}${s.from || s.to ? `（${s.from || '?'} → ${s.to || '?'}）` : ''}` : '')
const distTo = (s: Segment) => (pos.value ? distanceToSegment(pos.value.lat, pos.value.lng, s) : null)
const suggestions = computed(() => {
  const list = data.segments.map((s) => ({ s, d: distTo(s) }))
  return pos.value
    ? list.sort((a, b) => a.d! - b.d!).slice(0, 6)
    : list.filter(({ s }) => s.level === 'severe' || s.level === 'caution').slice(0, 6)
})
const map = ref<InstanceType<typeof CorridorMap>>()
function pick(id: string | null) {
  segId.value = id
  const s = id ? data.segmentById.get(id) : null
  if (s) map.value?.flyTo(s.centroid.lat, s.centroid.lng)
}
const record = () => seg.value && router.push(`/app/record/${encodeURIComponent(seg.value.id)}`)

// ---- 2b. 選擇既有影片檔 ----
const fbUser = ref<User | null>(null)
const connectError = ref<string | null>(null)
onMounted(async () => {
  if (!firebaseConfigured) return
  try { fbUser.value = await ensureFirebaseUser() } catch (e) { connectError.value = `無法連線到 Firebase：${(e as Error).message}` }
})

const items = reactive<Item[]>([])
const warning = ref<string | null>(null)
let seq = 0
let current: UploadTask | null = null
const running = ref(false)
const waiting = computed(() => items.filter((i) => i.status === 'pending' || i.status === 'failed').length)

const fmtSize = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(2)} GB` : `${(b / 1024 ** 2).toFixed(1)} MB`)
const fmtTime = (ms: number) => new Date(ms).toLocaleString('zh-TW', { dateStyle: 'short', timeStyle: 'short' })

function onFiles(ev: Event) {
  const input = ev.target as HTMLInputElement
  if (!segId.value) return
  const tooBig: string[] = []
  for (const f of input.files ?? []) {
    if (f.size > MAX_VIDEO_BYTES) tooBig.push(f.name)
    else items.push({ key: ++seq, file: f, segId: segId.value, note: '', status: 'pending', progress: 0 })
  }
  warning.value = tooBig.length ? `超過 ${fmtSize(MAX_VIDEO_BYTES)} 上限，未加入：${tooBig.join('、')}` : null
  input.value = ''
}

async function start() {
  if (running.value || !fbUser.value) return
  running.value = true
  items.forEach((i) => { if (i.status === 'failed') { i.status = 'pending'; i.error = undefined } })
  for (const it of items) {
    if (it.status !== 'pending') continue
    it.status = 'uploading'
    it.progress = 0
    try {
      const h = uploadVideoFile(fbUser.value, it.file, (r) => { it.progress = r })
      current = h.task
      const { storagePath, downloadUrl } = await h.done
      await api('me/videos', {
        method: 'POST', user: true,
        body: {
          fileName: it.file.name, sizeBytes: it.file.size, contentType: it.file.type || 'video/mp4',
          recordedAt: new Date(it.file.lastModified).toISOString(), storagePath, downloadUrl, note: it.note.trim() || undefined,
          segId: it.segId, source: 'file',
        },
      })
      it.status = 'done'
    } catch (e) {
      const code = (e as { code?: string }).code
      it.status = 'failed'
      it.error = code === 'storage/canceled' ? '已取消' : code === 'storage/unauthorized' ? '沒有上傳權限（請確認 Firebase 規則已部署、已啟用匿名登入）' : (e as Error).message
      if (code === 'storage/canceled') break
    } finally {
      current = null
    }
  }
  running.value = false
}

const cancel = () => current?.cancel()
const remove = (key: number) => { const i = items.findIndex((x) => x.key === key); if (i >= 0) items.splice(i, 1) }
const clearDone = () => { for (let i = items.length - 1; i >= 0; i--) if (items[i].status === 'done') items.splice(i, 1) }

const warnLeave = (e: BeforeUnloadEvent) => { if (running.value) e.preventDefault() }
window.addEventListener('beforeunload', warnLeave)
onBeforeUnmount(() => window.removeEventListener('beforeunload', warnLeave))
</script>

<template>
  <main class="page">
    <header class="title"><h1>影片</h1></header>

    <section v-if="!firebaseConfigured" class="card">
      <h2>尚未設定</h2>
      <p class="muted">伺服器還沒有設定影片儲存空間，暫時無法上傳。請聯絡研究團隊。</p>
    </section>

    <template v-else>
      <p v-if="connectError" class="err">{{ connectError }}</p>
      <p v-if="loadError" class="err">{{ loadError }}</p>

      <section class="card step">
        <h2><span class="num">1</span>選擇要拍的路段</h2>
        <div class="map">
          <CorridorMap v-if="data.segments.length" ref="map" :segments="data.segments" :site-id="SITE_ID" :selected-id="segId" :user-pos="pos" @select-segment="pick" />
        </div>
        <div v-if="seg" class="picked">
          <span class="pill" :style="{ background: LEVEL_COLOR[seg.level] }">{{ LEVEL_LABEL[seg.level] }}</span>
          <b class="grow">{{ segName(seg) }}</b>
          <small v-if="distTo(seg) != null" class="muted nowrap">{{ formatDistance(distTo(seg)!) }}</small>
          <button class="link" @click="segId = null">更換</button>
        </div>
        <template v-else>
          <p class="muted">點地圖上的路段，或從下面選（{{ pos ? '離你最近' : '建議優先' }}）</p>
          <ul class="suggest">
            <li v-for="{ s, d } in suggestions" :key="s.id" @click="pick(s.id)">
              <span class="lvl" :style="{ background: LEVEL_COLOR[s.level] }"></span>
              <span class="grow">{{ segName(s) }}</span>
              <small v-if="d != null" class="muted nowrap">{{ formatDistance(d) }}</small>
            </li>
          </ul>
        </template>
      </section>

      <section class="card step" :class="{ off: !seg }">
        <h2><span class="num">2</span>拍攝或選擇影片</h2>
        <button class="primary big rec" :disabled="!seg" @click="record">
          <UiIcon name="camera" :size="22" />即時錄影
          <small>可以提早開始錄，完成後依 GPS 自動選出這段路的片段</small>
        </button>
        <label class="pick" :class="{ disabled: !seg || !fbUser }">
          ＋ 選擇已拍好的影片（可多選）
          <input type="file" accept="video/*" multiple :disabled="!seg || !fbUser" @change="onFiles" />
        </label>
        <p v-if="seg && !fbUser && !connectError" class="muted">連線中…</p>
        <p v-if="warning" class="err">{{ warning }}</p>
      </section>

      <section v-if="items.length" class="card">
        <div class="row">
          <h2 class="grow">上傳清單</h2>
          <button v-if="!running && items.some((i) => i.status === 'done')" @click="clearDone">清除已完成</button>
        </div>
        <div v-for="it in items" :key="it.key" class="item" :class="it.status">
          <div class="row nowrap">
            <span class="grow name"><b>{{ it.file.name }}</b>
              <small class="muted block">{{ segName(data.segmentById.get(it.segId)) }}</small>
              <small class="muted block">{{ fmtSize(it.file.size) }}・拍攝於 {{ fmtTime(it.file.lastModified) }}</small></span>
            <span class="chip" :class="it.status">{{ STATUS[it.status] }}</span>
          </div>
          <div v-if="it.status === 'pending' || it.status === 'failed'" class="row nowrap">
            <input v-model="it.note" class="grow" maxlength="500" placeholder="備註（例如：往桃園醫院方向）" />
            <button v-if="!running" class="danger" @click="remove(it.key)">移除</button>
          </div>
          <small v-else-if="it.note" class="muted">備註：{{ it.note }}</small>
          <template v-if="it.status === 'uploading'">
            <div class="bar"><div :style="{ width: `${Math.round(it.progress * 100)}%` }"></div></div>
            <div class="row"><small class="grow">{{ Math.round(it.progress * 100) }}%，請勿關閉頁面</small><button @click="cancel">取消</button></div>
          </template>
          <small v-if="it.error" class="err">{{ it.error }}</small>
        </div>
        <button v-if="waiting && !running" class="primary big" :disabled="!fbUser" @click="start">開始上傳（{{ waiting }} 支）</button>
        <RouterLink v-if="!running && items.some((i) => i.status === 'done')" to="/app/records?tab=videos">查看上傳紀錄 ›</RouterLink>
      </section>
    </template>
  </main>
</template>

<style scoped>
.page { max-width: 640px; margin: 0 auto; padding: 0 14px 24px; display: flex; flex-direction: column; gap: 12px; }
.title { padding: calc(16px + env(safe-area-inset-top)) 2px 0; }
.title h1 { font-size: 22px; }
.card { display: flex; flex-direction: column; gap: 10px; }
.card p { margin: 0; }
.step h2 { font-size: 17px; display: flex; align-items: center; gap: 8px; }
.step.off { opacity: .55; }
.num { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border-radius: 50%; background: var(--primary); color: #fff; font-size: 14px; }
.map { height: 240px; border-radius: 10px; overflow: hidden; position: relative; background: #eef0f3; }
.map > * { position: absolute; inset: 0; }
.picked { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 10px; background: var(--primary-soft); }
.pill { color: #fff; font-size: 12px; font-weight: 600; padding: 2px 8px; border-radius: 10px; white-space: nowrap; text-shadow: 0 0 2px rgba(0, 0, 0, .35); }
.link { border: 0; background: none; color: var(--primary); padding: 4px; }
.suggest { list-style: none; margin: 0; padding: 0; }
.suggest li { display: flex; align-items: center; gap: 8px; padding: 9px 2px; border-bottom: 1px solid var(--line); cursor: pointer; font-size: 14px; }
.lvl { width: 10px; height: 10px; border-radius: 50%; flex: none; }
.rec { display: flex; flex-direction: column; align-items: center; gap: 2px; }
.rec small { font-weight: 400; font-size: 12px; opacity: .9; }
.pick { display: flex; align-items: center; justify-content: center; padding: 14px; border-radius: 12px; border: 1px solid var(--primary); color: var(--primary); font-size: 15px; font-weight: 600; cursor: pointer; }
.pick.disabled { opacity: .5; cursor: default; }
.pick input { display: none; }
.item { border: 1px solid var(--line); border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
.item.done { background: #f3faf5; }
.item.failed { border-color: #f3b4b2; }
.nowrap { flex-wrap: nowrap; white-space: nowrap; }
.name { min-width: 0; word-break: break-all; }
.block { display: block; }
.chip.uploading { background: #dbeafe; color: #1e40af; }
.chip.done { background: #e3f6e8; color: #17692f; }
.chip.failed { background: #fde2e1; color: #9f1d24; }
.big { padding: 12px; font-size: 17px; border-radius: 10px; }
</style>
