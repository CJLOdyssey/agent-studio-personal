export interface SseFrame {
  event: string
  data: string
}

export class SseParser {
  private buffer = ''

  constructor(private readonly onFrame: (frame: SseFrame) => void) {}

  push(chunk: string): void {
    if (!chunk) return
    this.buffer += chunk
    let match = /\r?\n\r?\n/.exec(this.buffer)
    while (match && match.index !== undefined) {
      const rawFrame = this.buffer.slice(0, match.index)
      this.buffer = this.buffer.slice(match.index + match[0].length)
      this.parseFrame(rawFrame)
      match = /\r?\n\r?\n/.exec(this.buffer)
    }
  }

  flush(): void {
    if (this.buffer.trim().length === 0) {
      this.buffer = ''
      return
    }
    this.parseFrame(this.buffer)
    this.buffer = ''
  }

  private parseFrame(rawFrame: string): void {
    if (!rawFrame.trim()) return
    let event = 'message'
    const dataLines: string[] = []
    for (const line of rawFrame.split(/\r?\n/)) {
      if (!line || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon === -1 ? line : line.slice(0, colon)
      let value = colon === -1 ? '' : line.slice(colon + 1)
      if (value.startsWith(' ')) value = value.slice(1)
      if (field === 'event') event = value || 'message'
      else if (field === 'data') dataLines.push(value)
    }
    if (dataLines.length === 0) return
    this.onFrame({ event, data: dataLines.join('\n') })
  }
}
