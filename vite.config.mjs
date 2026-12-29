import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import vue from '@vitejs/plugin-vue';
// Staged updates build against the installation's ancestor node_modules.
const codicon = fileURLToPath(new URL('../base/browser/ui/codicons/codicon/codicon.css',
  import.meta.resolve('monaco-editor/editor/editor.api.js')));
export default defineConfig({
  resolve: {alias: {'@monaco-codicon.css': codicon}},
  root: 'web', plugins: [vue()], worker: {format: 'es'}, build: {outDir: '../dist', emptyOutDir: true}
});
