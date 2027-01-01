<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, ref, shallowRef } from 'vue'
import { Copy, Download, X } from 'lucide-vue-next'
import MarkdownIt from 'markdown-it'

type Query = {path:string,threadId:string,platform?:string,confirmed?:boolean}
const props = defineProps<{ request:(query:Query)=>Promise<Response> }>()
const PreviewPdf = defineAsyncComponent(() => import('./PreviewPdf.vue'))
// Document markup is inert, including references embedded in Markdown.
const md = new MarkdownIt({html:false}).disable(['image','link','autolink'])
const dialog = ref<HTMLDialogElement>()
const query = shallowRef<Query>()
const bytes = shallowRef<Uint8Array>()
const kind = ref(''), name = ref(''), url = ref(''), source = ref(''), raw = ref(false)
const error = ref(''), confirmPath = ref(''), copied = ref('')
const rendered = computed(() => md.render(source.value))
let serial = 0
function clear() {
  serial++
  if (url.value) URL.revokeObjectURL(url.value)
  url.value = kind.value = name.value = source.value = error.value = confirmPath.value = copied.value = ''
  bytes.value = query.value = undefined
  raw.value = false
}
onBeforeUnmount(clear)
function close() {
  dialog.value?.close()
  clear()
}
function open(path:string,threadId:string,platform?:string) {
  clear()
  query.value = {path,threadId,platform}
  dialog.value?.showModal()
  void load(false)
}
async function load(confirmed:boolean) {
  if (!query.value) return
  const id = ++serial
  confirmPath.value = ''
  try {
    const response = await props.request({...query.value,confirmed})
    const body = await response.json()
    if (id !== serial) return
    if (response.status === 409 && body.confirm && !confirmed) {
      confirmPath.value = body.path || query.value.path
      query.value = {...query.value,path:confirmPath.value}
      return
    }
    if (!response.ok) {
      error.value = typeof body.message === 'string' ? body.message : typeof body.error === 'string' ? body.error : '文件不可用或当前设备没有预览权限。'
      return
    }
    const data = Uint8Array.from(atob(body.data), c => c.charCodeAt(0))
    const image = body.kind === 'image' && /^image\/(png|jpeg|gif|webp|bmp|avif)$/i.test(body.mime)
    const pdf = body.kind === 'pdf'
    if (!image && !pdf) {
      source.value = new TextDecoder('utf-8',{fatal:true}).decode(data)
      raw.value = data.length > 512_000
    }
    url.value = URL.createObjectURL(new Blob([data],{type:image ? body.mime : pdf ? 'application/pdf' : 'application/octet-stream'}))
    bytes.value = data
    name.value = body.name
    kind.value = body.kind
  } catch { if (id === serial) error.value = '无法预览文件，请检查连接和文件编码。' }
}
async function copy() {
  const id = serial
  try {
    await navigator.clipboard.writeText(query.value!.path)
    if (serial === id) copied.value = '已复制'
  } catch { if (serial === id) copied.value = '复制失败' }
}
defineExpose({open,close})
</script>
<template>
  <Teleport to="body">
    <dialog ref="dialog" aria-label="文件预览" class="file-reader" :class="{approval:confirmPath}" @cancel.prevent="close" @click.self="close">
      <section v-if="query">
        <header>
          <strong dir="auto" :title="query.path">{{ confirmPath ? '允许预览此文件吗？' : name || '文件预览' }}</strong>
          <template v-if="url || error">
            <button v-if="kind==='markdown' && bytes && bytes.length<=512000" @click="raw=!raw">{{ raw?'预览':'原文' }}</button>
            <button aria-label="复制路径" title="复制路径" @click="copy"><span v-if="copied">{{ copied }}</span><Copy v-else :size="17"/></button>
            <a v-if="url" :href="url" :download="name" title="下载文件" aria-label="下载文件"><Download :size="18"/></a>
          </template>
          <button aria-label="关闭预览" @click="close"><X :size="20"/></button>
        </header>
        <main v-if="confirmPath">
          <code dir="ltr">{{ confirmPath }}</code>
          <p>仅允许本次读取，文件内容不会发送给 AI。</p>
          <footer><button @click="close">取消</button><button class="allow" @click="load(true)">允许预览</button></footer>
        </main>
        <main v-else-if="error" role="alert">{{ error }}<p><code>{{ query.path }}</code></p></main>
        <main v-else-if="!bytes" role="status">正在读取文件…</main>
        <PreviewPdf v-else-if="kind==='pdf'" :bytes="bytes"/>
        <main v-else-if="kind==='image'" class="photo"><img :src="url" :alt="name" @error="error='无法显示这张图片。'"></main>
        <main v-else-if="kind==='markdown' && !raw" class="prose" v-html="rendered"></main>
        <main v-else><small v-if="kind==='markdown' && bytes.length>512000">文档较大，显示原文</small><pre>{{ source }}</pre></main>
      </section>
    </dialog>
  </Teleport>
</template>
<style scoped>
.file-reader {box-sizing:border-box;width:min(760px,90vw);height:100dvh;max-width:none;max-height:none;margin:0 0 0 auto;border:0;padding:0;background:var(--base,Canvas);color:var(--ink,CanvasText);box-shadow:0 0 40px #0002}
.file-reader::backdrop {background:#0004}
.file-reader.approval {width:min(440px,92vw);height:auto;max-height:90dvh;margin:auto;border-radius:18px}
section {box-sizing:border-box;height:100%;display:flex;flex-direction:column;padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)}
header,footer {display:flex;align-items:center;gap:4px}
header {padding:10px 12px 10px 20px;border-bottom:1px solid var(--line,#8884)}
strong {flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
button,a {display:inline-flex;align-items:center;justify-content:center;min-height:40px;padding:0 11px;border:0;background:none;color:inherit;cursor:pointer;border-radius:9px;font:inherit;font-size:14px}
button:hover,a:hover {background:var(--control,#8882)}
footer {justify-content:flex-end;gap:12px}
.allow {background:var(--ink,CanvasText);color:var(--base,Canvas);padding:0 16px}
.allow:hover {background:var(--ink,CanvasText);opacity:.85}
main {padding:20px;overflow:auto;overscroll-behavior:contain;overflow-wrap:anywhere;line-height:1.65}
code {unicode-bidi:isolate-override;white-space:pre-wrap}
.photo {flex:1;display:grid;place-items:center;min-height:0}
img {max-width:100%;max-height:100%;object-fit:contain}
pre {margin:0;white-space:pre-wrap;font:14px/1.65 ui-monospace,monospace}
.prose :deep(:first-child) {margin-top:0}
.prose :deep(pre),.prose :deep(code) {background:var(--surface,#8881);border-radius:6px;padding:.12em .3em}
.prose :deep(pre) {overflow:auto;padding:14px}
.prose :deep(table) {border-collapse:collapse;display:block;overflow:auto}
.prose :deep(:is(td,th)) {border:1px solid var(--line,#8884);padding:5px 10px}
.prose :deep(blockquote) {margin-left:0;border-left:3px solid var(--edge,#8885);padding-left:14px}
@media(max-width:700px){.file-reader {width:100%}main {padding:16px}}
</style>
