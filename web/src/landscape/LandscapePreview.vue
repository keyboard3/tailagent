<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowLeft, FlipVertical2, Keyboard, Maximize, MousePointer2, RotateCcw, ZoomIn, Check } from 'lucide-vue-next'
import { constrain, desktopPoint, frame, localPoint, zoomAt, type Point, type Rect } from './geometry'
import PreviewKeyboard from './PreviewKeyboard.vue'

const emit = defineEmits<{ exit: [] }>()
const modal = ref<HTMLDialogElement>()
const surface = ref<HTMLElement>()
const keyboard = ref(false)
const flip = ref(false)
const viewport = ref<Rect>({x:0,y:0,width:innerWidth,height:innerHeight})
const turned = ref(innerWidth < innerHeight)
const rotation = computed(()=>turned.value ? (flip.value ? -90 : 90) : 0)
const width = computed(()=>turned.value ? viewport.value.height : viewport.value.width)
const height = computed(()=>turned.value ? viewport.value.width : viewport.value.height)
const keyHeight = computed(()=>keyboard.value ? Math.min(196, Math.round(height.value*.46)) : 0)
const area = computed(()=>({x:0,y:0,width:Math.max(1,width.value-54),height:Math.max(1,height.value-keyHeight.value)}))
const camera = ref({x:0,y:0,scale:1})
const picture = computed(()=>frame(area.value,camera.value))
const cursor = ref<Point>({x:800,y:450})
const hits = ref(new Set<number>())
const targets = [[6,10],[94,10],[50,50],[6,90],[94,90]]
const text = ref('')
const feedback = ref('点按五个圆环，检查触控位置')
const pointers = new Map<number,Point>()
let moved = false
let start:Point | undefined
let observer:ResizeObserver | undefined

function box(r:Rect) {
  return {left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'}
}
let lastMouse: Point | undefined
function reset() {
  lastMouse=undefined
  pointers.clear()
  camera.value={x:0,y:0,scale:1}
}
function layout(){
  if(!surface.value)return
  const {left,top,width:w,height:h}=surface.value.getBoundingClientRect()
  if(!w||!h)return
  const previous=viewport.value
  if(previous.width===w && previous.height===h && previous.x===left && previous.y===top)return
  viewport.value={x:left,y:top,width:w,height:h}
  turned.value=w<h
  reset()
}
function toggleKeyboard(){
  keyboard.value=!keyboard.value
  reset()
  modal.value?.focus({preventScroll:true})
}
function type(value:string){
  if(value==='Backspace')text.value=Array.from(text.value).slice(0,-1).join('')
  else if(value==='Enter'){feedback.value='已按回车';text.value=''}
  else text.value=(text.value+value).slice(-30)
}
function handleKey(e:KeyboardEvent){
  e.stopPropagation()
  if(e.key==='Escape')return
  if(e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return
  if(e.target instanceof HTMLButtonElement && (e.key==='Enter'||e.key===' '))return
  if(e.key.length===1 || ['Backspace','Enter'].includes(e.key)){
    e.preventDefault()
    type(e.key)
  }
}
// Mouse deltas already follow the physical mouse axes. Only touch needs
// inverse rotation. Keep the click on the displayed cursor after movement.
function mousePoint(e:MouseEvent):Point {
  const r=picture.value
  const current={x:e.clientX,y:e.clientY}
  const previous=lastMouse
  lastMouse=current
  const dx=previous ? current.x-previous.x : 0
  const dy=previous ? current.y-previous.y : 0
  const x=r.x+(cursor.value.x+.5)*r.width/1600
  const y=r.y+(cursor.value.y+.5)*r.height/900
  return {
    x:Math.max(0,r.x,Math.min(area.value.width-.01,r.x+r.width-.01,x+dx*area.value.width/viewport.value.width)),
    y:Math.max(0,r.y,Math.min(area.value.height-.01,r.y+r.height-.01,y+dy)),
  }
}
function point(e:PointerEvent|WheelEvent){
  if(turned.value && (!('pointerType' in e) || e.pointerType==='mouse'))return mousePoint(e)
  lastMouse=undefined
  return localPoint({x:e.clientX,y:e.clientY},viewport.value,rotation.value)
}
function mark(p:Point,click=false){
  const pos=desktopPoint(p,picture.value)
  if(!pos)return
  cursor.value=pos
  if(!click)return
  const idx=targets.findIndex(([x,y])=>Math.hypot(p.x-picture.value.x-x*picture.value.width/100,p.y-picture.value.y-y*picture.value.height/100)<=23)
  if(idx>=0)hits.value.add(idx)
  feedback.value=hits.value.size===5?'五个位置均已命中':idx>=0?'已命中 '+hits.value.size+' / 5':'已点按'
}
function down(e:PointerEvent){
  if(pointers.size>=2)return
  const p=point(e)
  if(!desktopPoint(p,picture.value))return
  modal.value?.focus({preventScroll:true})
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  moved=pointers.size>0
  start=p
  pointers.set(e.pointerId,p)
  if(!moved)mark(p)
}
const middle=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2})
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y)
function move(e:PointerEvent){
  const p=point(e)
  const old=pointers.get(e.pointerId)
  if(!old){
    if(!pointers.size&&e.pointerType==='mouse')mark(p)
    return
  }
  pointers.set(e.pointerId,p)
  const other=[...pointers.values()].find(v=>v!==p)
  if(other){
    const scale=camera.value.scale*distance(p,other)/Math.max(1,distance(old,other))
    camera.value=zoomAt(area.value,camera.value,middle(old,other),middle(p,other),scale)
    return
  }
  if(start&&distance(p,start)>5)moved=true
  if(camera.value.scale>1&&moved&&!(turned.value&&e.pointerType==='mouse')){
    camera.value=zoomAt(area.value,camera.value,old,p,camera.value.scale)
  }else mark(p)
}
function up(e:PointerEvent){
  if(!pointers.delete(e.pointerId)||moved)return
  mark(point(e),true)
}
function zoom(scale:number,p:Point={x:area.value.width/2,y:area.value.height/2}){
  camera.value=zoomAt(area.value,camera.value,p,p,scale)
}
function scroll(e:WheelEvent){
  if(e.ctrlKey)zoom(camera.value.scale*Math.exp(-e.deltaY*.006),point(e))
  else{
    feedback.value=e.deltaY>0?'向下滚动':'向上滚动'
    const c=camera.value
    camera.value=constrain(area.value,{scale:c.scale,x:c.x-e.deltaX,y:c.y-e.deltaY})
  }
}
function cancel(){
  if(keyboard.value)toggleKeyboard()
  else emit('exit')
}
onMounted(()=>{
  modal.value?.showModal()
  layout()
  observer=new ResizeObserver(layout)
  observer.observe(surface.value!)
})
onBeforeUnmount(()=>{
  observer?.disconnect()
  modal.value?.close()
})
</script>

<template>
  <dialog ref="modal" class="landscape-preview" aria-label="强制横屏体验" @cancel.prevent="cancel" @keydown="handleKey">
    <div ref="surface" class="safe-area">
      <div class="landscape" :data-rotation="rotation" :style="{width:width+'px',height:height+'px',transform:'translate(-50%, -50%) rotate('+rotation+'deg)'}">
        <div class="stage" @pointerleave="lastMouse=undefined" :style="box(area)" @pointerdown.prevent="down" @pointermove="move" @pointerup="up"
          @lostpointercapture="pointers.delete($event.pointerId)" @pointercancel="pointers.delete($event.pointerId)"
          @contextmenu.prevent @wheel.prevent="scroll">
          <div class="desktop" :style="box(picture)">
            <svg class="wallpaper" viewBox="0 0 1600 900" aria-hidden="true">
              <defs>
                <linearGradient id="preview-sky" x2="0" y2="1">
                  <stop stop-color="#678db0"/><stop offset=".64" stop-color="#f4cfad"/><stop offset="1" stop-color="#fce2bb"/>
                </linearGradient>
                <linearGradient id="preview-lake" x2="0" y2="1">
                  <stop stop-color="#7197a4"/><stop offset="1" stop-color="#26485e"/>
                </linearGradient>
              </defs>
              <rect width="1600" height="900" fill="url(#preview-sky)"/>
              <circle cx="1170" cy="330" r="92" fill="#fff1c6"/>
              <path d="M0 300L320 480 540 370 820 516 980 440 1070 474 1460 310 1600 395V900H0Z" fill="#7c899b"/>
              <path d="M0 210L180 306 350 458 570 511 710 590 840 531 1210 575 1600 364V900H0Z" fill="#48677e"/>
              <path d="M0 395L260 456 450 570 680 620 960 597 1310 530 1600 416V900H0Z" fill="#284b65"/>
              <path d="M0 595Q900 630 1600 582V900H0Z" fill="url(#preview-lake)"/>
              <path d="M1040 625h192l-81 12h123l-155 14 84 8h-198l104-18z" fill="#fde2bc" opacity=".55"/>
              <path d="M0 562L335 681 510 713 180 744 0 850ZM1600 618L1500 664 1322 711 955 800 730 900H1600Z" fill="#163549"/>
            </svg>
            <div class="caption">模拟桌面 · 1600 × 900</div>
            <div v-for="([x,y],i) in targets" :key="i" class="target" :class="{hit:hits.has(i)}"
              :style="{left:x+'%',top:y+'%'}"><Check v-if="hits.has(i)" :size="18"/><span v-else>{{ i+1 }}</span></div>
            <div class="readout">
              <span>{{ text || feedback }}</span>
              <output>{{ cursor.x }} , {{ cursor.y }}</output>
            </div>
            <MousePointer2 class="pointer" :size="22" fill="#161b23" stroke="white"
              :style="{left:cursor.x/1599*100+'%',top:cursor.y/899*100+'%'}"/>
          </div>
        </div>
        <aside aria-label="横屏工具栏">
          <button aria-label="退出体验" @click="emit('exit')"><ArrowLeft/></button>
          <button v-if="turned" aria-label="翻转方向" @click="flip=!flip;reset()"><FlipVertical2/></button>
          <button aria-label="放大画面" @click="zoom(camera.scale*1.5)"><ZoomIn/></button>
          <button aria-label="适应屏幕" @click="reset"><Maximize/></button>
          <button aria-label="横屏键盘" :aria-pressed="keyboard" @click="toggleKeyboard"><Keyboard/></button>
          <button aria-label="重新测试" @click="reset();hits.clear();text='';feedback='点按五个圆环，检查触控位置'"><RotateCcw/></button>
        </aside>
        <div v-if="keyboard" class="keys" :style="{height:keyHeight+'px'}">
          <PreviewKeyboard @key="type" @close="toggleKeyboard"/>
        </div>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.landscape-preview {
  position:fixed; inset:0; width:100%; height:100%; max-width:none; max-height:none; padding:0; margin:0;
  border:0; border-radius:0; background:#101317; overflow:hidden; touch-action:none; user-select:none; color:white;
  font:14px/1.4 system-ui,sans-serif; overscroll-behavior:none; outline:none;
}
.safe-area { position:absolute; inset:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left); }
.landscape { position:absolute; left:50%; top:50%; transform-origin:center; }
.landscape:not([data-rotation="0"]) .stage { cursor:none; }
.stage { position:absolute; overflow:hidden; touch-action:none; cursor:crosshair; }
.desktop { position:absolute; overflow:hidden; pointer-events:none; container-type:inline-size; }
.wallpaper { position:absolute; inset:0; width:100%; height:100%; }
.caption,.readout { position:absolute; left:50%; transform:translateX(-50%); background:#101924b8; padding:6px 13px; border-radius:20px; white-space:nowrap; font-size:clamp(11px, 2.4cqw, 15px); }
.caption { top:5%; }
.readout { bottom:5%; display:flex; align-items:center; gap:12px; max-width:78%; }
.readout span { overflow:hidden; text-overflow:ellipsis; }
output { color:#b6e7ff; font-variant-numeric:tabular-nums; }
.target { position:absolute; transform:translate(-50%,-50%); width:clamp(23px,6cqw,44px); aspect-ratio:1; border:2px solid white; border-radius:50%; display:grid; place-items:center; background:#202b43a6; color:white; box-shadow:0 0 0 4px #fff3; }
.hit { background:#e3f3ff; color:#183a60; }
.pointer { position:absolute; transform:translate(-4px,-4px); filter:drop-shadow(0 1px 2px #1116); }
aside { position:absolute; inset:0 0 0 auto; width:54px; display:flex; flex-direction:column; justify-content:center; gap:clamp(1px,1vh,8px); align-items:center; background:var(--raised); }
aside button { display:grid; place-items:center; width:42px; height:min(42px,14%); padding:0; border:0; border-radius:12px; background:transparent; color:var(--ink); cursor:pointer; }
aside button:active,aside button:hover { background:var(--control); }
aside button[aria-pressed=true] { background:var(--accent); color:var(--on-accent); }
aside svg { width:21px; height:21px; }
.keys { position:absolute; bottom:0; left:0; right:54px; }
</style>
