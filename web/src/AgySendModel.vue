<script setup lang="ts">
import { computed } from 'vue'
import { Cpu, LoaderCircle } from 'lucide-vue-next'
import PhonePicker from './PhonePicker.vue'

type Option = { value:string; label:string }
type Variant = { id:string; effort:string }
type Model = { id:string; family:string; displayName:string; efforts:string[]; variants:Variant[] }
const effortLabels: Record<string,string> = {
  minimal:'最低思考', low:'低思考', medium:'中思考', high:'高思考', xhigh:'极高思考', max:'最高思考', ultra:'超高思考'
}
const splitEffort = /^(.+) \((Minimal|Low|Medium|High|XHigh|Max|Ultra)\)$/i
const props=defineProps<{
  options:Option[]
  selected:string
  fallback:boolean
  loading:boolean
  disabled:boolean
}>()
const emit=defineEmits<{select:[id:string]; retry:[]}>()
const models=computed(()=>buildModels(props.options,props.fallback))
const currentModel=computed(()=>models.value.find(model=>model.variants.some(variant=>variant.id===props.selected)))
const currentEffort=computed(()=>currentModel.value?.variants.find(variant=>variant.id===props.selected)?.effort??'')
const effortOptions=computed(()=>currentModel.value?.efforts.map(value=>({value,label:effortLabels[value]}))??[])

function buildModels(options:Option[],fallback:boolean):Model[]{
  const models=new Map<string,Model>()
  for(const {value,label} of options){
    const match=label.match(splitEffort)
    const suffix=match?.[2].toLowerCase()
    // Split only when the catalog label and ID agree on an effort.
    const effort=suffix&&value.endsWith('-'+suffix)?suffix:''
    const family=effort?value.slice(0,-effort.length-1):value
    const displayName=effort?match![1]:label
    const key=JSON.stringify([!!effort,family,displayName])
    const model=models.get(key)??{id:value,family,displayName,efforts:[],variants:[]}
    model.variants.push({id:value,effort})
    if(effort)model.efforts.push(effort)
    models.set(key,model)
  }
  const names=new Map<string,number>()
  for(const model of models.values())names.set(model.displayName,(names.get(model.displayName)??0)+1)
  for(const model of models.values()){
    if(model.displayName==='桌面默认'||(names.get(model.displayName)??0)>1)model.displayName+=` · ${model.family}`
  }
  if(!fallback)return [...models.values()]
  return [{id:'',family:'',displayName:'桌面默认',efforts:[],variants:[{id:'',effort:''}]},...models.values()]
}

function chooseModel(value:string){
  const model=models.value.find(model=>model.id===value)
  const variant=model?.variants.find(variant=>variant.effort===currentEffort.value)??model?.variants[0]
  if(variant)emit('select',variant.id)
}

function chooseEffort(value:string){
  const variant=currentModel.value?.variants.find(variant=>variant.effort===value)
  if(variant)emit('select',variant.id)
}
</script>

<template>
  <div v-if="options.length" class="send-model" role="group" aria-label="本次发送模型">
    <PhonePicker :models="models" :model="currentModel?.id ?? '等待实际模型'" :effort="currentEffort"
      :model-only="!effortOptions.length" :effort-options="effortOptions" :disabled="disabled"
      @model="chooseModel" @effort="chooseEffort" />
  </div>
  <button v-else type="button" :disabled="disabled||loading" @click="emit('retry')">
    <LoaderCircle v-if="loading" class="spinning" :size="15" aria-hidden="true" />
    <Cpu v-else :size="15" aria-hidden="true" />
    <span>{{ loading?'加载模型中…':'模型加载失败，重试' }}</span>
  </button>
</template>

<style scoped>
.send-model { display:flex; align-items:center; min-width:0; }
button { display:flex; align-items:center; gap:5px; border:0; border-radius:12px; background:transparent;
  min-width:0; min-height:36px; color:var(--muted); font-size:13px; }
button:enabled:hover { background:var(--control-hover); }
span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
</style>
