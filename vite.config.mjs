import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import vue from '@vitejs/plugin-vue';
import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {sourceId} from './src/build-identity.mjs';
function buildMarker(){
  let base=process.env.TAILAGENT_BUILD_REVISION
  if(!/^[a-f0-9]{40}$/.test(base||''))base='unknown'
  if(existsSync('.git')){
    const git=(...args)=>execFileSync('git',args,{encoding:'utf8',windowsHide:true}).trim()
    try{
      const head=git('rev-parse','HEAD')
      const dirty=git('status','--porcelain','--','src','web','vite.config.mjs','package.json','package-lock.json')
      if(/^[a-f0-9]{40}$/.test(head))base=head+(dirty?'-dirty':'')
    }catch{base='unknown'}
  }
  return [{tag:'meta',attrs:{name:'tailagent-build',content:base+':'+sourceId('src')}}]
}
// Staged updates build against the installation's ancestor node_modules.
const codicon = fileURLToPath(new URL('../base/browser/ui/codicons/codicon/codicon.css',
  import.meta.resolve('monaco-editor/editor/editor.api.js')));
export default defineConfig({
  resolve: {alias: {'@monaco-codicon.css': codicon}},
  root: 'web', plugins: [vue(),{name:'tailagent-build',apply:'build',transformIndexHtml:buildMarker}], worker: {format: 'es'}, build: {outDir: '../dist', emptyOutDir: true}
});
