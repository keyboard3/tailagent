import './migrateStorage'
import { createApp } from 'vue'
import Companion from './Companion.vue'
import './phone-workspace.css'
import './style.css'
import './appearance.css'

const root = document.documentElement
try {
  const saved = localStorage.getItem('codex-mobile:theme')
  root.dataset.theme = saved === 'dark' || saved === 'light' ? saved
    : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
} catch { /* Use the default palette until the session opens. */ }
createApp(Companion).mount('#app')
document.getElementById('startup')?.remove()
