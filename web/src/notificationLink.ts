import { inject, type InjectionKey } from 'vue'

const part = /^[\w.:-]{1,128}$/
export function parseNotice(value: unknown) {
  if (typeof value !== 'string' || value.length > 512) return
  const [scope, id, kind, ...args] = value.split('/')
  if (!(scope === 'mac' || /^[\w-]{43}$/.test(scope)) ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id ?? '')) return
  if (kind === 'reply' && args.length === 3 && part.test(args[0]) && part.test(args[1]) &&
      /^\d{1,15}$/.test(args[2])) {
    return { scope, id, kind, turnId: args[0], itemId: args[1], at: Number(args[2]) } as const
  }
  if ((kind === 'failed' || kind === 'interrupted' || kind === 'longRunning') &&
      args.length === 1 && part.test(args[0])) return { scope, id, kind, turnId: args[0] } as const
  if ((kind === 'waitingAnswer' || kind === 'waitingApproval') &&
      (!args.length || (args.length === 1 && /^[a-f0-9]{64}$/.test(args[0]))))
    return { scope, id, kind, digest: args[0] } as const
}

export type Notice = NonNullable<ReturnType<typeof parseNotice>>
export const noticeKey: InjectionKey<(scope: string) => (Notice & { fallback: () => void }) | undefined> = Symbol()
export const takeNotice = (scope: string) => inject(noticeKey)?.(scope)

export async function matchesRequest(id: string, digest: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('') === digest
}

export type HermesNotice={epoch:string;id:string}
export const hermesNoticeKey: InjectionKey<()=>HermesNotice|undefined> = Symbol()
export function parseHermesNotice(value:unknown):HermesNotice|undefined{
  const match=typeof value==='string'&&/^hermes\/([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\/([\w-]{43})$/.exec(value)
  if(match)return {epoch:match[1],id:match[2]}
}
