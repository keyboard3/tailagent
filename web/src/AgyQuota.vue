<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { RefreshCw } from 'lucide-vue-next'
import UsageWindow from './UsageWindow.vue'

type Bucket = { name:string; remainingFraction?:number|null; resetTime?:string|null }
type Quota = { groups:{name:string; buckets:Bucket[]}[]; checkedAt:number }
const props = defineProps<{ request:()=>Promise<Quota> }>()
const quota = ref<Quota>()
const loading = ref(false)
const failed = ref(false)
function percent(value:Bucket['remainingFraction']){
  return typeof value==='number'&&value>=0&&value<=1 ? Math.round(value*1000)/10 : null
}
function reset(value:Bucket['resetTime']){
  const date=typeof value==='string'?Date.parse(value):NaN
  return Number.isFinite(date)?date/1000:null
}
async function refresh(){
  if(loading.value)return
  loading.value=true
  failed.value=false
  quota.value=undefined
  try{
    const data=await props.request()
    if(!Array.isArray(data?.groups)||!data.groups.every(group=>Array.isArray(group?.buckets)&&
      group.buckets.every(bucket=>typeof bucket?.name==='string')))throw Error()
    quota.value=data
  }catch{failed.value=true}
  finally{loading.value=false}
}
onMounted(refresh)
</script>

<template>
  <section aria-label="Antigravity CLI 账号额度">
    <div class="usage-header">
      <h3>Antigravity CLI 账号额度</h3>
      <button type="button" :disabled="loading" @click="refresh"><RefreshCw :size="15" aria-hidden="true"/>刷新</button>
    </div>
    <p>来自这台电脑上的 CLI，桌面应用可能使用其他账号。</p>
    <p v-if="loading" role="status">正在读取额度…</p>
    <p v-else-if="failed" role="status">暂时无法读取 CLI 额度，请稍后刷新或在 CLI 中查看。</p>
    <p v-else-if="!quota?.groups.some(group=>group.buckets.length)" role="status">额度暂不可用</p>
    <template v-else>
      <div v-for="(group,i) in quota.groups" :key="i" class="usage-bucket">
        <h4 v-if="group.name && group.buckets.length" dir="auto">{{ group.name }}</h4>
        <UsageWindow v-for="(bucket,j) in group.buckets" :key="j" :label="bucket.name"
          :remaining-percent="percent(bucket.remainingFraction)" :resets-at="reset(bucket.resetTime)" />
      </div>
      <p v-if="Number.isSafeInteger(quota.checkedAt)">查询于 {{ new Date(quota.checkedAt*1000).toLocaleString('zh-CN') }}</p>
    </template>
  </section>
</template>

<style scoped>
.usage-header, button { display:flex; align-items:center; gap:5px; }
.usage-header { justify-content:space-between; }
h3 { margin:0; font-size:14px; }
button { min-height:44px; border:0; background:transparent; color:var(--muted); border-radius:12px; }
button:enabled:hover { background:var(--control-hover); }
button:disabled { opacity:.6; }
p { margin:6px 0; color:var(--muted); font-size:13px; }
.usage-bucket + .usage-bucket { border-top:1px solid var(--line); }
h4 { margin:10px 0 4px; font-size:13px; }
</style>
