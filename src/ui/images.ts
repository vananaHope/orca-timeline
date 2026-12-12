// Loads shot images from the worker in chunks (frames cannot read files or the network) and
// makes small thumbnails in the frame, so one request never nears the 1 MiB answer limit.

/** The worker's `shot.readImageChunk`, or a stand-in in tests. */
export type ChunkReader = (
  shotId: string,
  offset: number
) => Promise<{ mime: string; size: number; data: string; done: boolean }>

export const readChunk: ChunkReader = (shotId, offset) =>
  orca.plugin.request('shot.readImageChunk', { shotId, offset }, { timeoutMs: 60_000 })

/** The compare editor's reader: every chunk names the comparison it belongs to. */
export function compareReader(compareToken: string): ChunkReader {
  return (shotId, offset) =>
    orca.plugin.request('shot.readImageChunk', { shotId, offset, compareToken }, { timeoutMs: 60_000 })
}

function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

/** Every chunk of one image, in order, as one Blob. */
export async function fetchImageBlob(shotId: string, reader: ChunkReader = readChunk): Promise<Blob> {
  const parts: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  let mime = 'application/octet-stream'
  for (let guard = 0; guard < 512; guard++) {
    const chunk = await reader(shotId, offset)
    mime = chunk.mime
    const bytes = decodeBase64(chunk.data)
    parts.push(bytes)
    offset += bytes.length
    if (chunk.done || bytes.length === 0 || offset >= chunk.size) break
  }
  return new Blob(parts, { type: mime })
}

/** The bytes and type a `data:` URL holds (as `loadImage` makes them), for saving the image. */
export function dataUrlBytes(url: string): { mime: string; bytes: Uint8Array<ArrayBuffer> } {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(url)
  if (!m) return { mime: 'application/octet-stream', bytes: new Uint8Array(0) }
  const mime = m[1] || 'application/octet-stream'
  if (m[2]) return { mime, bytes: decodeBase64(m[3]!) }
  return { mime, bytes: new TextEncoder().encode(decodeURIComponent(m[3]!)) as Uint8Array<ArrayBuffer> }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.readAsDataURL(blob)
  })
}

/** At most `limit` loads at once; the rest wait their turn. */
function queue(limit: number) {
  let active = 0
  const waiting: (() => void)[] = []
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve))
    active++
    try {
      return await task()
    } finally {
      active--
      waiting.shift()?.()
    }
  }
}

class Lru<V> {
  private readonly map = new Map<string, V>()
  private readonly max: number
  constructor(max: number) {
    this.max = max
  }
  get(key: string): V | undefined {
    const value = this.map.get(key)
    if (value !== undefined) {
      this.map.delete(key)
      this.map.set(key, value)
    }
    return value
  }
  set(key: string, value: V): void {
    this.map.delete(key)
    this.map.set(key, value)
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!)
  }
  delete(key: string): void {
    this.map.delete(key)
  }
}

const run = queue(2)
const full = new Lru<Promise<string>>(6)
const thumbs = new Lru<Promise<string>>(240)
const known = new Lru<string>(240)

/** The whole image as a data URL (cached for a few images). */
export function loadImage(shotId: string, reader: ChunkReader = readChunk): Promise<string> {
  let pending = full.get(shotId)
  if (!pending) {
    pending = run(async () => blobToDataUrl(await fetchImageBlob(shotId, reader)))
    pending.catch(() => full.delete(shotId))
    full.set(shotId, pending)
  }
  return pending
}

/** A thumbnail at most `width` CSS pixels wide (twice that in pixels), as a small data URL. */
export function loadThumb(shotId: string, width = 160): Promise<string> {
  const key = `${shotId}@${width}`
  let pending = thumbs.get(key)
  if (!pending) {
    pending = run(async () => {
      const blob = await fetchImageBlob(shotId)
      try {
        const bitmap = await createImageBitmap(blob)
        const scale = Math.min(1, (width * 2) / bitmap.width)
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(bitmap.width * scale))
        canvas.height = Math.max(1, Math.round(bitmap.height * scale))
        canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
        bitmap.close()
        return canvas.toDataURL('image/webp', 0.82)
      } catch {
        return blobToDataUrl(blob)
      }
    }).then((url) => {
      known.set(key, url)
      return url
    })
    pending.catch(() => thumbs.delete(key))
    thumbs.set(key, pending)
  }
  return pending
}

/** A thumbnail already loaded, for drawing without a flash. */
export function cachedThumb(shotId: string, width = 160): string | null {
  return known.get(`${shotId}@${width}`) ?? null
}

/** Fills an `<img>` with a shot's thumbnail once loaded. */
export function fillThumb(img: HTMLImageElement, shotId: string, width = 160): void {
  const cached = cachedThumb(shotId, width)
  if (cached) {
    img.src = cached
    return
  }
  img.classList.add('loading')
  loadThumb(shotId, width)
    .then((url) => {
      img.src = url
      img.classList.remove('loading')
    })
    .catch(() => {
      img.classList.remove('loading')
      img.classList.add('broken')
      img.alt = 'Image unavailable'
    })
}
