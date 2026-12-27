import {basename,dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'

// Managed builds live under the original installation. Keep user data out
// of the build directories without junctions, symlinks or client input.
export function installationRoot(build) {
  const parent=dirname(build)
  return basename(parent)==='.mobidesk-releases' && /^[a-f0-9]{40}$/.test(basename(build))
    ? dirname(parent) : build
}
export const buildRoot=dirname(dirname(fileURLToPath(import.meta.url)))
export const installRoot=installationRoot(buildRoot)
export const localPath=name=>join(installRoot,'.local',name)
