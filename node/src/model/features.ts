import type { SongContext } from './context'

import { prepareContext, trimModelWhitespace } from './context'
import { FEATURE_COUNT, MAX_LINE_LENGTH } from './loader'
import { readLinePrefix } from './prefix'

export interface ModelLine {
  text: string
  /**
   * The model uses milliseconds and treats both adjacent gaps as unknown when the start time is missing.
   */
  start?: number | undefined
}

export interface SongFeatures {
  ids: Uint16Array
  meta: Float32Array
}

const PREFIX_LENGTH = 48
const REPEATED_PREFIX = 16
const CHARACTER_FEATURE_OFFSET = 21

const encodeText = (text: string, vocab: ReadonlyMap<string, number>, ids: Uint16Array, offset: number) => {
  let length = 0
  let prefixEnd = 0
  let cjk = 0
  let latin = 0
  let digit = 0
  let alphanumeric = false
  for (const ch of text) {
    if (length < MAX_LINE_LENGTH) {
      ids[offset + length] = vocab.get(ch) ?? 1
    }
    if (length < PREFIX_LENGTH) {
      prefixEnd += ch.length
    }
    length++
    if (/[぀-ヿ㐀-䶿一-鿿가-힯]/u.test(ch)) {
      cjk++
    } else if (/[A-Za-zÀ-ɏ]/u.test(ch)) {
      latin++
    } else if (/[0-9]/.test(ch)) {
      digit++
    } else if (!alphanumeric && /[\p{L}\p{N}]/u.test(ch)) {
      alphanumeric = true
    }
  }
  return {
    length,
    cjk,
    latin,
    digit,
    other: length - cjk - latin - digit,
    punctuation: !alphanumeric && !cjk && !latin && !digit && trimModelWhitespace(text).length > 0,
    leadingText: text.slice(0, prefixEnd),
  }
}

const timeGap = (start: number | undefined, end: number | undefined): number => {
  if (start == null || end == null) {
    return -1
  }
  return Math.max(0, Math.trunc(end) - Math.trunc(start))
}

const gapFeature = (gap: number): number => {
  return gap < 0 ? -1 : Math.log1p(gap) / 10
}

/**
 * Encodes up to 64 Unicode code points per line and preserves the 35-column LFLT input layout.
 * Character ratios and song context use the full text even when the character IDs are truncated.
 */
export const extractFeatures = (lines: readonly ModelLine[], vocab: ReadonlyMap<string, number>, context: SongContext = {}): SongFeatures => {
  const n = lines.length
  const ids = new Uint16Array(n * MAX_LINE_LENGTH)
  const meta = new Float32Array(n * FEATURE_COUNT)
  const matchContext = prepareContext(context)
  const firstPrefix = new Map<string, number>()
  const step = Math.fround(1 / Math.max(n, 1))
  let previousGap = -1
  for (const [i, line] of lines.entries()) {
    const { text, start } = line
    if (start != null && !Number.isFinite(start)) {
      throw new RangeError('Invalid start time at lyric line ' + i)
    }
    const chars = encodeText(text, vocab, ids, i * MAX_LINE_LENGTH)
    const prefix = readLinePrefix(text, chars.leadingText)
    const song = matchContext?.(text, prefix.names)
    const position = Math.fround(i * step)
    const nextGap = timeGap(start, lines[i + 1]?.start)
    const length = Math.max(chars.length, 1)
    const offset = i * FEATURE_COUNT

    const first = firstPrefix.get(prefix.signature)
    if (first !== undefined) {
      meta[first + REPEATED_PREFIX] = 1
    } else if (prefix.signature) {
      firstPrefix.set(prefix.signature, offset)
    }

    meta.set(
      [
        position,
        (n - 1 - i) * step,
        Number(i < 16 || position < Math.fround(0.22)),
        Number(n - i <= 6),
        gapFeature(previousGap),
        gapFeature(nextGap),
        Number(i === 0 || previousGap > 4500),
        Number(i === n - 1 || nextGap > 4500),
        Number(prefix.meta),
        Number(prefix.hasColon),
        Number(prefix.hasBracket),
        Number(prefix.bracketColon),
        Number(prefix.bracketPrefix),
        Number(prefix.pureBracket),
        Number(prefix.parenDuet),
        Number(prefix.names.length >= 2),
        Number(first !== undefined),
      ],
      offset,
    )

    // LFLT v1 reserves columns 17–20 for keyword matches, so leave them zero to keep later inputs aligned.
    meta.set(
      [
        Number(chars.punctuation),
        chars.cjk / length,
        chars.latin / length,
        chars.digit / length,
        chars.other / length,
        Math.min(chars.length, MAX_LINE_LENGTH) / MAX_LINE_LENGTH,
        Number(/[/—–・&+\-]/u.test(text)),
        Number(!!song),
        song?.titleScore ?? 0,
        song?.artistScore ?? 0,
        Number(!!song?.prefixMatches),
        Number(prefix.trailingHeader),
        Number(prefix.tagRole),
        Number(!!song?.pair),
      ],
      offset + CHARACTER_FEATURE_OFFSET,
    )
    previousGap = nextGap
  }
  return { ids, meta }
}
