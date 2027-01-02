<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowBigUp, Delete, KeyboardOff } from 'lucide-vue-next'

const emit = defineEmits<{ key: [value: string]; close: [] }>()
const symbols = ref(false)
const shifted = ref(false)
const rows = computed(() => {
  if (symbols.value) {
    return shifted.value
      ? ['1234567890', '[]{}#%^*+=', '_\\|~<>`']
      : ['1234567890', '-/:;()$&@"', "!?'+*=#"]
  }
  const letters = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']
  return shifted.value ? letters.map(row => row.toUpperCase()) : letters
})

function switchLayout() {
  symbols.value = !symbols.value
  shifted.value = false
}
</script>

<template>
  <div class="preview-keyboard" role="group" aria-label="横屏键盘" @pointerdown.prevent>
    <div v-for="(row, index) in rows" :key="index" class="key-row" :class="{ inset: row.length === 9 }">
      <button v-if="index === 2" type="button" class="wide" :aria-pressed="shifted"
        :aria-label="symbols ? '更多符号' : '大写'" @click="shifted = !shifted">
        <span v-if="symbols">{{ shifted ? '123' : '#+=' }}</span>
        <ArrowBigUp v-else :size="17" :fill="shifted ? 'currentColor' : 'none'" />
      </button>
      <button v-for="key in row" :key="key" type="button" @click="emit('key', key)">{{ key }}</button>
      <button v-if="index === 2" type="button" class="wide" aria-label="退格" @click="emit('key', 'Backspace')">
        <Delete :size="17" />
      </button>
    </div>
    <div class="key-row">
      <button type="button" class="wide" @click="switchLayout">{{ symbols ? 'ABC' : '?123' }}</button>
      <button type="button" @click="emit('key', ',')">,</button>
      <button type="button" class="space" @click="emit('key', ' ')">空格</button>
      <button type="button" @click="emit('key', '.')">.</button>
      <button type="button" class="wide enter" @click="emit('key', 'Enter')">回车</button>
      <button type="button" aria-label="收起键盘" @click="emit('close')"><KeyboardOff :size="16" /></button>
    </div>
  </div>
</template>

<style scoped>
.preview-keyboard {
  box-sizing: border-box;
  display: grid;
  grid-template-rows: repeat(4, minmax(0, 1fr));
  width: 100%;
  height: 100%;
  padding: 4px 6px;
  gap: 4px;
  border-top: 1px solid var(--line);
  background: var(--control);
  color: var(--ink);
  touch-action: manipulation;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}
.key-row { display: flex; gap: 4px; }
.inset { margin-inline: 5%; }
button {
  flex: 1 1 0;
  min-width: 0;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: var(--raised);
  box-shadow: 0 1px 1px var(--line);
  color: inherit;
  font-size: 15px;
  font-weight: 500;
  line-height: 1;
}
.wide { flex-grow: 1.5; font-size: 13px; }
.space { flex-grow: 4; color: var(--muted); font-size: 12px; }
.enter, button[aria-pressed="true"] { background: var(--accent); color: var(--on-accent); }
button:active { filter: brightness(.8); transform: translateY(1px); }
</style>
