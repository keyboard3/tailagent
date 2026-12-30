<script setup lang="ts">
import { toRef } from 'vue'
import { usePush } from './usePush'
import PushSettings from './PushSettings.vue'

const props = defineProps<{ scope?:string; generation: string; host?: string; open: boolean }>()
const controller = usePush({
  settingsOpen: toRef(props, 'open'),
  headers: { ...(props.scope ? {'X-Mobile-Scope':props.scope} : {'X-Owner-Generation': props.generation}), 'X-Mobile-Request': '1' },
  host: props.host,
})
</script>

<template>
  <PushSettings :controller="controller" />
</template>
