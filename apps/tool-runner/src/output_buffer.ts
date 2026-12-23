/**
 * Removes an incomplete trailing UTF-8 sequence so truncating at a byte boundary never
 * leaves a broken multi-byte character in JSON responses.
 */
export function trimIncompleteUtf8(buf: Buffer): Buffer {
  let end = buf.length
  if (end === 0) return buf
  let index = end - 1
  while (index >= 0 && end - index < 4 && (buf[index]! & 0xc0) === 0x80) {
    index -= 1
  }
  if (index < 0) return buf.subarray(0, 0)
  const lead = buf[index]!
  let expected = 1
  if ((lead & 0x80) === 0) expected = 1
  else if ((lead & 0xe0) === 0xc0) expected = 2
  else if ((lead & 0xf0) === 0xe0) expected = 3
  else if ((lead & 0xf8) === 0xf0) expected = 4
  const available = end - index
  if (available < expected) return buf.subarray(0, index)
  return buf
}

export class BoundedByteBuffer {
  private readonly chunks: Buffer[] = []
  private keptBytes = 0
  totalBytes = 0
  truncated = false

  constructor(readonly maxBytes: number) {}

  append(chunk: Buffer | string): void {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    this.totalBytes += buf.length
    if (buf.length === 0) return
    if (this.keptBytes >= this.maxBytes) {
      this.truncated = true
      return
    }
    const room = this.maxBytes - this.keptBytes
    const take = buf.length > room ? buf.subarray(0, room) : buf
    this.chunks.push(Buffer.from(take))
    this.keptBytes += take.length
    if (buf.length > room) this.truncated = true
  }

  text(): string {
    if (this.chunks.length === 0) return ''
    return trimIncompleteUtf8(Buffer.concat(this.chunks)).toString('utf8')
  }
}
