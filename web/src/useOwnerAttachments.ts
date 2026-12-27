import { reactive } from 'vue'
import { attachmentLimit, attachmentsMaxBytes, prepareAttachment } from './attachments'

type Attachment = Awaited<ReturnType<typeof prepareAttachment>> & { id: number }

export function useOwnerAttachments() {
  const drafts = new Map<string, ReturnType<typeof createDraft>>()
  let nextId = 0

  function createDraft() {
    const state = reactive({ items: [] as Attachment[], preparing: false, error: '' })

    const queue: { file: File; imagesOnly: boolean }[] = []
    async function add(files: File[], imagesOnly: boolean) {
      const available = Math.max(0, attachmentLimit - state.items.length - queue.length)
      queue.push(...files.slice(0, available).map(file => ({ file, imagesOnly })))
      if (state.preparing) {
        if (files.length > available) state.error = `每条消息最多添加 ${attachmentLimit} 个附件。`
        return
      }
      state.preparing = true
      state.error = ''
      const problems: string[] = files.length > available ? [`每条消息最多添加 ${attachmentLimit} 个附件。`] : []
      try {
        while (queue.length) {
          const { file, imagesOnly } = queue.shift()!
          if (state.items.length >= attachmentLimit) {
            problems.push(`每条消息最多添加 ${attachmentLimit} 个附件。`)
            queue.length = 0
            break
          }
          try {
            const prepared = await prepareAttachment(file, imagesOnly)
            const total = state.items.reduce((size, item) => size + item.file.size, prepared.file.size)
            if (total > attachmentsMaxBytes) throw new Error('附件总大小最多 20 MiB。')
            state.items.push({ id: ++nextId, ...prepared })
          } catch (error) {
            problems.push(`${file.name} · ${error instanceof Error ? error.message : '无法读取附件。'}`)
          }
        }
        if (state.error) problems.push(state.error)
        state.error = problems.slice(0, 2).join(' ')
        if (problems.length > 2) state.error += ` 另有 ${problems.length - 2} 项未添加。`
      } finally {
        state.preparing = false
      }
    }

    function remove(id: number) {
      state.items = state.items.filter(item => item.id !== id)
      state.error = ''
    }

    function clear() {
      state.items = []
      state.error = ''
    }

    return { state, add, remove, clear }
  }

  function forThread(id: string) {
    let draft = drafts.get(id)
    if (!draft) {
      draft = createDraft()
      drafts.set(id, draft)
    }
    return draft
  }
  return Object.assign(forThread,{
    hasFiles:()=>Array.from(drafts.values()).some(({state})=>state.preparing||state.items.length>0)
  })
}

export type OwnerAttachmentDraft = ReturnType<ReturnType<typeof useOwnerAttachments>>
