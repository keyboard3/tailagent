import { inject, onBeforeUnmount, onMounted, type InjectionKey, type Ref } from 'vue'

export type Picture = {
  element: () => HTMLElement | undefined
  src: () => string
  name: () => string
  failed: () => boolean
  select: (active:boolean) => void
}
type Gallery = { register:(picture:Picture)=>void; remove:(picture:Picture)=>void; open:(picture:Picture)=>void }
export const galleryKey: InjectionKey<Gallery> = Symbol('message pictures')

export function usePicture(element:Ref<HTMLElement | undefined>, src:Picture['src'], name:Picture['name'],
  failed:Picture['failed'], select:Picture['select'] = () => {}) {
  const gallery = inject(galleryKey)!
  const picture = { element:()=>element.value, src, name, failed, select }
  onMounted(()=>gallery.register(picture))
  onBeforeUnmount(()=>gallery.remove(picture))
  return () => gallery.open(picture)
}
