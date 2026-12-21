import {defineConfig} from 'vite';
import vue from '@vitejs/plugin-vue';
export default defineConfig({
  root: 'web', plugins: [vue()], worker: {format: 'es'}, build: {outDir: '../dist', emptyOutDir: true}
});
