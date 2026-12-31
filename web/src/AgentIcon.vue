<script setup lang="ts">
import { Layers, Orbit } from 'lucide-vue-next'
import type { Platform } from './platform'
import codex from './assets/codex.png'
import hermes from './assets/hermes.svg'
import deepseek from './assets/deepseek.png'

const icons = { codex, hermes, deepseek, dshphone: deepseek }
defineProps<{ name: Platform | 'all' }>()
</script>
<template>
  <Layers v-if="name === 'all'" :size="16" aria-hidden="true" />
  <Orbit v-else-if="name === 'antigravity' || name === 'antigravitydesktop'" class="agent-icon" :size="17" aria-hidden="true" />
  <img v-else class="agent-icon" :class="name" :src="icons[name]" alt="" width="17" height="17" />
</template>
<style scoped>
.agent-icon { flex: none; object-fit: contain; }
.agent-icon.codex { transform: scale(1.22); }
.agent-icon.hermes { transform: scale(1.12); }
</style>
