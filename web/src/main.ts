import './migrateStorage'
import { createApp } from 'vue'
import DevicePortal from './DevicePortal.vue'
import ConnectionStatus from './ConnectionStatus.vue'
import './style.css'
import './appearance.css'

const root = document.documentElement
try {
  const saved = localStorage.getItem('codex-mobile:theme')
  root.dataset.theme = saved === 'dark' || saved === 'light' ? saved
    : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
} catch { /* Use the default palette until the session opens. */ }
const view = root.hasAttribute('data-diagnostics') ? ConnectionStatus : DevicePortal
createApp(view).mount('#app')
document.getElementById('startup')?.remove()
