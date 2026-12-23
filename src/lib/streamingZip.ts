/** A dependency-free, sequential STORE ZIP writer. Works in browser and Node.
 * Only the central directory (bounded names + numeric offsets) is retained.
 * JPEG/RAW are already compressed: never DEFLATE or assemble a whole archive. */
export const MAX_BULK_FILES = 1000
export const MAX_BULK_BYTES = 1024 ** 4
const U32_MAX = 0xffffffff, U16_MAX = 0xffff
const UTF8_DESCRIPTOR = 0x0808
const CHUNK = 64 * 1024
export type ZipEntry = { name: string; size: number }
type PlannedEntry<T extends ZipEntry> = { entry: T; name: Uint8Array; offset: number; largeSize: boolean; largeOffset: boolean; crc?: number }
export type ZipPlan<T extends ZipEntry> = { entries: PlannedEntry<T>[]; length: number; centralOffset: number; centralSize: number; zip64: boolean }
function bytes(length: number) {
  const b = new Uint8Array(length)
  return { b, v: new DataView(b.buffer) }
}
function u16(v: DataView, offset: number, x: number) { v.setUint16(offset, x, true) }
function u32(v: DataView, offset: number, x: number) { v.setUint32(offset, x >>> 0, true) }
function u64(v: DataView, offset: number, x: number) { u32(v, offset, x % 2 ** 32); u32(v, offset + 4, Math.floor(x / 2 ** 32)) }
const encoder = new TextEncoder()
function truncateUtf8(value: string, limit: number) {
  let result = ''
  let n = 0
  for (const char of value) { const size = encoder.encode(char).length; if (n + size > limit) break; result += char; n += size }
  return result
}
/** Flat archive paths only, Unicode names allowed, case-insensitive collisions resolved. */
export function safeZipName(value: string, used: Set<string>) {
  let name = String(value).normalize('NFC').replace(/[\\/\x00-\x1f\x7f<>:"|?*]/g, '_').replace(/^\.+/, '_').replace(/[. ]+$/g, '').trim()
  if (!name || name === '.' || name === '..') name = 'photo'
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name)) name = '_' + name
  const i = name.lastIndexOf('.')
  const ext = i > 0 && name.length - i <= 16 ? name.slice(i) : ''
  const stem = ext ? name.slice(0, -ext.length) : name
  for (let k = 1; k <= MAX_BULK_FILES + 1; k++) {
    const suffix = k > 1 ? ` (${k})` : ''
    const result = truncateUtf8(stem, 240 - encoder.encode(ext + suffix).length) + suffix + ext
    const key = result.normalize('NFC').toLocaleLowerCase('en-US')
    if (!used.has(key)) { used.add(key); return result }
  }
  throw Error('Too many duplicate archive filenames')
}
export function planZip<T extends ZipEntry>(entries: readonly T[]): ZipPlan<T> {
  if (!entries.length || entries.length > MAX_BULK_FILES) throw Error('Invalid archive file count')
  const used = new Set<string>()
  let offset = 0, total = 0, centralSize = 0
  const planned = entries.map(entry => {
    if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > MAX_BULK_BYTES) throw Error('Invalid archive file size')
    total += entry.size
    if (total > MAX_BULK_BYTES) throw Error('Archive exceeds size limit')
    const name = encoder.encode(safeZipName(entry.name, used))
    const largeSize = entry.size >= U32_MAX, largeOffset = offset >= U32_MAX
    const item = { entry, name, offset, largeSize, largeOffset }
    offset += 30 + name.length + (largeSize ? 20 : 0) + entry.size + (largeSize ? 24 : 16)
    const extraLength = (largeSize ? 16 : 0) + (largeOffset ? 8 : 0)
    centralSize += 46 + name.length + (extraLength ? 4 + extraLength : 0)
    return item
  })
  const zip64 = offset >= U32_MAX || centralSize >= U32_MAX || entries.length >= U16_MAX || planned.some(x => x.largeSize || x.largeOffset)
  return { entries: planned, centralOffset: offset, centralSize, zip64, length: offset + centralSize + (zip64 ? 76 : 0) + 22 }
}
export function zipLocalHeader<T extends ZipEntry>(x: PlannedEntry<T>) {
  const { b, v } = bytes(30 + x.name.length + (x.largeSize ? 20 : 0))
  u32(v, 0, 0x04034b50); u16(v, 4, x.largeSize || x.largeOffset ? 45 : 20)
  u16(v, 6, UTF8_DESCRIPTOR); u16(v, 8, 0); u16(v, 10, 0); u16(v, 12, 33)
  u32(v, 14, 0)
  u32(v, 18, x.largeSize ? U32_MAX : 0); u32(v, 22, x.largeSize ? U32_MAX : 0)
  u16(v, 26, x.name.length); u16(v, 28, x.largeSize ? 20 : 0)
  b.set(x.name, 30)
  if (x.largeSize) { const i = 30 + x.name.length; u16(v, i, 1); u16(v, i + 2, 16); u64(v, i + 4, x.entry.size); u64(v, i + 12, x.entry.size) }
  return b
}
export function zipDataDescriptor(crc: number, size: number, large: boolean) {
  const { b, v } = bytes(large ? 24 : 16)
  u32(v, 0, 0x08074b50); u32(v, 4, crc)
  if (large) { u64(v, 8, size); u64(v, 16, size) } else { u32(v, 8, size); u32(v, 12, size) }
  return b
}
export function zipCentralHeader<T extends ZipEntry>(x: PlannedEntry<T>, crc: number) {
  const extraLength = (x.largeSize ? 16 : 0) + (x.largeOffset ? 8 : 0)
  const { b, v } = bytes(46 + x.name.length + (extraLength ? 4 + extraLength : 0))
  u32(v, 0, 0x02014b50); u16(v, 4, 45); u16(v, 6, x.largeSize || x.largeOffset ? 45 : 20)
  u16(v, 8, UTF8_DESCRIPTOR); u16(v, 10, 0); u16(v, 12, 0); u16(v, 14, 33)
  u32(v, 16, crc); u32(v, 20, x.largeSize ? U32_MAX : x.entry.size); u32(v, 24, x.largeSize ? U32_MAX : x.entry.size)
  u16(v, 28, x.name.length); u16(v, 30, extraLength ? 4 + extraLength : 0)
  u32(v, 42, x.largeOffset ? U32_MAX : x.offset); b.set(x.name, 46)
  if (extraLength) {
    let i = 46 + x.name.length; u16(v, i, 1); u16(v, i + 2, extraLength); i += 4
    if (x.largeSize) { u64(v, i, x.entry.size); u64(v, i + 8, x.entry.size); i += 16 }
    if (x.largeOffset) u64(v, i, x.offset)
  }
  return b
}
export function zipTrailer(plan: ZipPlan<ZipEntry>) {
  const { b, v } = bytes((plan.zip64 ? 76 : 0) + 22)
  let i = 0
  if (plan.zip64) {
    u32(v, 0, 0x06064b50); u64(v, 4, 44); u16(v, 12, 45); u16(v, 14, 45)
    u64(v, 24, plan.entries.length); u64(v, 32, plan.entries.length)
    u64(v, 40, plan.centralSize); u64(v, 48, plan.centralOffset)
    u32(v, 56, 0x07064b50); u64(v, 64, plan.centralOffset + plan.centralSize); u32(v, 72, 1)
    i = 76
  }
  u32(v, i, 0x06054b50)
  u16(v, i + 8, plan.zip64 ? U16_MAX : plan.entries.length); u16(v, i + 10, plan.zip64 ? U16_MAX : plan.entries.length)
  u32(v, i + 12, plan.zip64 ? U32_MAX : plan.centralSize); u32(v, i + 16, plan.zip64 ? U32_MAX : plan.centralOffset)
  return b
}
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
  return n >>> 0
})
function updateCrc32(state: number, chunk: Uint8Array) {
  let c = state
  for (let i = 0; i < chunk.length; i++) c = crcTable[(c ^ chunk[i]) & 255] ^ (c >>> 8)
  return c >>> 0
}
export async function* zipChunks<T extends ZipEntry>(plan: ZipPlan<T>, open: (entry: T, signal: AbortSignal) => Promise<AsyncIterable<Uint8Array>>, signal: AbortSignal) {
  const crcValues: number[] = []
  for (const x of plan.entries) {
    signal.throwIfAborted()
    // Open/verify source before emitting its header. A later source failure
    // terminates the stream without a valid archive, never silently skips data.
    const stream = await open(x.entry, signal)
    let size = 0, crc = U32_MAX
    const iterator = stream[Symbol.asyncIterator]()
    try {
      // Start the reader before the first header so early cancellation also
      // runs its cleanup, and a missing source cannot create a partial entry.
      let row=await iterator.next()
      if(row.done)throw Error('Download source ended before expected size')
      yield zipLocalHeader(x)
      for (;;) {
        signal.throwIfAborted()
        const { done, value } = row
        if (done) break
        if (!ArrayBuffer.isView(value) || value.BYTES_PER_ELEMENT!==1 || typeof value.subarray!=='function') throw Error('Invalid source stream')
        size += value.byteLength
        if (size > x.entry.size) throw Error('Download source changed size')
        for (let offset = 0; offset < value.length; offset += CHUNK) {
          signal.throwIfAborted()
          const chunk = value.subarray(offset, Math.min(offset + CHUNK, value.length))
          crc = updateCrc32(crc, chunk)
          yield chunk
        }
        row=await iterator.next()
      }
      if (size !== x.entry.size) throw Error('Download source ended before expected size')
      crcValues.push((crc ^ U32_MAX) >>> 0)
      yield zipDataDescriptor(crcValues[crcValues.length - 1], size, x.largeSize)
    } finally { await iterator.return?.() }
  }
  for (let i = 0; i < plan.entries.length; i++) { signal.throwIfAborted(); yield zipCentralHeader(plan.entries[i], crcValues[i]) }
  yield zipTrailer(plan)
}
export async function* readableChunks(stream: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  const reader = stream.getReader()
  const abort = () => { void reader.cancel(signal.reason).catch(() => undefined) }
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return
      yield value
    }
  } finally { signal.removeEventListener('abort', abort); await reader.cancel().catch(() => undefined); reader.releaseLock() }
}
