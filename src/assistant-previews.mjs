import { createHash } from 'node:crypto';
import { basename, extname, isAbsolute, join, normalize, sep } from 'node:path';
import { markdownSources } from './images.mjs';
import { localPath } from './install-root.mjs';
import { hasAssistantImage } from './local-image.mjs';

const root = localPath('previews');
const extensions = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);

export async function assistantPictures(threadId, text) {
  try {
    if (typeof threadId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(threadId)) {
      return [];
    }
    const directory = join(root, threadId.toLowerCase());
    const pictures = [];
    for (const { value, decoded: source } of markdownSources(text, { preserveSource: true })) {
      const extension = extname(value).toLowerCase();
      if (!isAbsolute(value) || !extensions.has(extension)) continue;
      const name = basename(value);
      const file = normalize(value);
      // References under the preview tree must pass the direct-child check.
      // For all other sources, derive a local copy name without probing the original.
      const direct = file.toLowerCase().startsWith(root.toLowerCase() + sep);
      const path = direct ? file : join(directory, createHash('sha256').update(source).digest('hex') + extension);
      if (await hasAssistantImage(threadId, path).catch(() => false)) {
        pictures.push({ name, source, path });
      }
    }
    return pictures;
  } catch {
    return [];
  }
}
