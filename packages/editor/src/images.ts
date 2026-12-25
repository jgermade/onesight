import type { DataPath, ElementNode, NodePath, Operation } from '@onesight/core'
import { getAttribute } from '@onesight/core'

export interface SiteImage {
  readonly url: string
  readonly bytes: number
}

/** An image with its other sizes, from the smallest to the largest. */
export interface ImageGroup extends SiteImage {
  readonly name: string
  readonly sizes: readonly SiteImage[]
  readonly isOfBrand: boolean
}

/** What an `<img>` needs to show an image. */
export interface Choice {
  readonly src: string
  readonly width: number
  readonly height: number
  readonly srcset?: string
}

const STEPS = ['xs', 'sm', 'md', 'lg', 'xl', 'xxl']
/** `photo-sm.webp` or `photo-800.webp`. Small numbers are usually a series of photos. */
const SIZE = /^(.+)-(xs|sm|md|lg|xl|xxl|\d{3,4}w?)(\.\w+)$/

const decode = (url: string): string => {
  try {
    return decodeURIComponent(url)
  } catch {
    return url
  }
}

/** Puts together the files that are the same image in several sizes. */
export function groupImages(images: readonly SiteImage[]): ImageGroup[] {
  const groups = new Map<string, { image: SiteImage; order: number }[]>()
  for (const image of images) {
    const [, stem, size, extension] = SIZE.exec(image.url) ?? []
    const key = stem === undefined ? image.url : `${stem}*${extension}`
    const order = STEPS.includes(size ?? '') ? STEPS.indexOf(size!) : Number.parseInt(size ?? '0', 10)
    groups.set(key, [...groups.get(key) ?? [], { image, order }])
  }
  return [...groups].map(([key, found]) => {
    const sizes = found.sort((a, b) => a.order - b.order).map(({ image }) => image)
    const largest = sizes.at(-1)!
    return { ...largest, sizes, isOfBrand: largest.url.startsWith('/@brand/'), name: decode((sizes.length > 1 ? key.replace('*', '') : largest.url).slice(1)) }
  })
}

export interface Sized { readonly src: string; readonly width: number; readonly height: number }

export function choiceOf(sizes: readonly Sized[]): Choice {
  const sorted = [...sizes].sort((a, b) => a.width - b.width)
  const largest = sorted.at(-1)!
  const isSet = new Set(sorted.map(({ width }) => width)).size === sorted.length && sorted.length > 1
  return { ...largest, ...(isSet && { srcset: sorted.map(({ src, width }) => `${src} ${width}w`).join(', ') }) }
}

/** An attribute that comes from the data, with its new value. */
export interface BoundChange { readonly path: DataPath; readonly value: string | number }

/** What changes in an `<img>`: attributes of the component, and values of the data. */
export function changesFor(node: ElementNode, at: NodePath, choice: Choice): { ops: Operation[]; bound: BoundChange[] } {
  const ops: Operation[] = []
  const bound: BoundChange[] = []
  const set = (name: string, value: string | null): void => { ops.push({ op: 'setAttr', node: at, name, value }) }
  // A fixed set would hide the image that the data gives.
  const isBound = getAttribute(node, 'src')?.value.kind === 'expression'
  const values = { src: choice.src, srcset: choice.srcset, width: choice.width, height: choice.height }
  for (const [name, value] of Object.entries(values)) {
    const current = getAttribute(node, name)?.value
    if (current?.kind === 'expression') {
      // The data may need a value, and one size alone is also a set.
      bound.push({ path: current.condition.path, value: value ?? `${choice.src} ${choice.width}w` })
    } else if (current) {
      set(name, value === undefined ? null : String(value))
    } else if (name === 'src' || (name === 'srcset' && value !== undefined && !isBound)) {
      set(name, String(value))
    }
  }
  // Without a set, there is nothing to choose by size.
  if (choice.srcset === undefined && getAttribute(node, 'srcset')?.value.kind === 'static' && getAttribute(node, 'sizes')) set('sizes', null)
  return { ops, bound }
}

export function markupOf({ src, width, height, srcset }: Choice): string {
  return `<img src="${src}"${srcset ? ` srcset="${srcset}"` : ''} width="${width}" height="${height}" alt="" loading="lazy">`
}

/** The real size of an image of the site, which the browser has at `address`. */
export async function sizeOf(src: string, address: string): Promise<Sized> {
  const image = new Image()
  image.src = address
  await image.decode()
  return { src, width: image.naturalWidth || 300, height: image.naturalHeight || 150 }
}

const HEAVY = 300_000
const LARGE = 1600
const SMALL = 800

/** The files to save for one that the user gives: a heavy photo is saved smaller, in two sizes. */
export async function filesFor(file: File): Promise<{ blob: Blob; name: string }[]> {
  const original = [{ blob: file, name: file.name }]
  if (file.size <= HEAVY || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return original
  if (file.type === 'image/webp' && (await file.slice(0, 64).text()).includes('ANIM')) return original
  const bitmap = await createImageBitmap(file).catch(() => undefined)
  if (!bitmap) return original
  const stem = file.name.replace(/\.\w+$/, '')
  const widths = bitmap.width > SMALL ? [SMALL, Math.min(LARGE, bitmap.width)] : [bitmap.width]
  const files = await Promise.all(widths.map(async (width, index) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = Math.round((bitmap.height * width) / bitmap.width)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) => { canvas.toBlob(resolve, 'image/webp', 0.82) })
    return { blob, name: `${stem}${widths.length > 1 ? ['-sm', '-lg'][index] : ''}.webp` }
  }))
  bitmap.close()
  // Some browsers cannot write this format, and some files are already as small as they can be.
  const isBetter = files.every(({ blob }) => blob?.type === 'image/webp') && files.at(-1)!.blob!.size < file.size
  return isBetter ? files as { blob: Blob; name: string }[] : original
}
