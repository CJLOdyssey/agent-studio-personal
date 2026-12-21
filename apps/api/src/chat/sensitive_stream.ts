import {
  SENSITIVE_OUTPUT_REPLACEMENT,
  SensitiveContentFilter,
  type SensitiveDetection,
} from './sensitive_filter.js'

/**
 * Streaming wrapper for "发送前隐私保护" output filtering (AC-21).
 *
 * Text is emitted as soon as the filter can prove the trailing suffix cannot grow into a
 * sensitive pattern (phone/ID/bank/key/custom term). If a match is detected, everything from
 * the match onward is withheld, the stream stops emitting model text and a fixed safe copy is
 * appended. Raw model text is kept only in memory and never persisted or logged.
 */
export class SensitiveStreamBuffer {
  private raw = ''
  private emittedRawLength = 0
  private contentValue = ''
  private detection: SensitiveDetection | null = null

  constructor(
    private readonly filter: SensitiveContentFilter,
    private readonly maxChars: number,
  ) {}

  get hit(): SensitiveDetection | null {
    return this.detection
  }

  get rawLength(): number {
    return this.raw.length
  }

  /** In-memory raw text, used only for token estimation; never persisted or logged. */
  get rawText(): string {
    return this.raw
  }

  get content(): string {
    return this.contentValue.slice(0, this.maxChars)
  }

  /** Accepts one model delta (already bounded by the caller's max-char budget) and returns safe delta text. */
  push(text: string): string {
    if (text.length === 0 || this.detection) return ''
    const room = this.maxChars - this.raw.length
    if (room <= 0) return ''
    this.raw += text.length > room ? text.slice(0, room) : text

    const detection = this.filter.detect(this.raw)
    if (detection) return this.applyDetection(detection)

    const safeLength = Math.min(this.raw.length, this.filter.safeStreamLength(this.raw))
    if (safeLength <= this.emittedRawLength) return ''
    const piece = this.raw.slice(this.emittedRawLength, safeLength)
    this.emittedRawLength = safeLength
    this.contentValue += piece
    return piece
  }

  /** Flushes the tail on normal completion (or performs the final sensitive check). */
  finish(): { text: string; hit: SensitiveDetection | null } {
    if (this.detection) return { text: '', hit: this.detection }
    const detection = this.filter.detect(this.raw)
    if (detection) {
      const text = this.applyDetection(detection)
      return { text, hit: detection }
    }
    const tail = this.raw.slice(this.emittedRawLength)
    this.emittedRawLength = this.raw.length
    this.contentValue += tail
    return { text: tail, hit: null }
  }

  private applyDetection(detection: SensitiveDetection): string {
    this.detection = detection
    const prefixEnd = Math.min(detection.matchIndex, this.raw.length)
    const safePiece =
      prefixEnd > this.emittedRawLength ? this.raw.slice(this.emittedRawLength, prefixEnd) : ''
    this.emittedRawLength = prefixEnd
    const replacement = SENSITIVE_OUTPUT_REPLACEMENT
    this.contentValue += safePiece + replacement
    return safePiece + replacement
  }
}
