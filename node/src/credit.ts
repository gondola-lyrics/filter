import type { CreditRole, EnrichedLine, EnrichedLyric, MetaCredit } from '@gondola-lyrics/model'

import { EnrichedLineType, getEnrichedLineContentText, makeMeta, makeMetaCredit, makeText } from '@gondola-lyrics/model'

import { withRemainingLines } from './lines'
import { matchCreditLabel, trimRuleWhitespace } from './rule'

export const DEFAULT_CREDIT_NAME_SEPARATORS = ['+', '：', '/', '、', ':', '､'] as const

const BRACKETS = new Map([
  ['(', ')）'],
  ['（', ')）'],
  ['[', ']'],
  ['【', '】'],
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
])
const FIELD_SEPARATORS = [';', '；', '|', ',', '，']
const CREDIT_PUNCTUATION = [...FIELD_SEPARATORS, '/', '+', '、', '､']

export interface ExtractCreditsOptions {
  /**
   * Reads meta.unknowns before the lines and consumes only entries with a matching label and a non-empty name.
   *
   * @default false
   */
  matchUnknowns?: boolean
  /**
   * Drops matched lines together with their annotations and backgrounds.
   * Language counts are refreshed and word timing falls back to line timing if no timed words remain.
   *
   * @default false
   */
  removeSourceLines?: boolean
  /**
   * Splits names outside brackets at literal separators, giving longer separators priority.
   * The default keeps plus signs at the edges of a name.
   * An empty list keeps the entire name together.
   *
   * @default DEFAULT_CREDIT_NAME_SEPARATORS
   */
  nameSeparators?: readonly string[]
}

const prepareSeparators = (separators?: readonly string[]): readonly string[] => {
  if (!separators || separators === DEFAULT_CREDIT_NAME_SEPARATORS) {
    return DEFAULT_CREDIT_NAME_SEPARATORS
  }
  return [...new Set(separators)].filter(Boolean).sort((a, b) => {
    return b.length - a.length
  })
}

const findSeparators = (text: string, separators: readonly string[]) => {
  const matches: { index: number; separator: string }[] = []
  const closers: string[] = []
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!
    const closing = BRACKETS.get(character)
    if (closing) {
      closers.push(closing)
    } else if (closers.at(-1)?.includes(character)) {
      closers.pop()
    } else if (!closers.length) {
      const separator = separators.find((value) => text.startsWith(value, index))
      if (separator) {
        matches.push({ index, separator })
        index += separator.length - 1
      }
    }
  }
  return closers.length ? undefined : matches
}

const readNames = (text: string, separators: readonly string[]): string[] => {
  const matches = findSeparators(text, separators)
  if (!matches) {
    return []
  }
  const names: string[] = []
  let start = 0
  for (const [i, { index, separator }] of matches.entries()) {
    if (separator === '+' && separators === DEFAULT_CREDIT_NAME_SEPARATORS) {
      const previous = text.slice((matches[i - 1]?.index ?? -1) + 1, index)
      const next = text.slice(index + 1, matches[i + 1]?.index)
      if (!trimRuleWhitespace(previous) || !trimRuleWhitespace(next)) {
        continue
      }
    }
    names.push(trimRuleWhitespace(text.slice(start, index)))
    start = index + separator.length
  }
  names.push(trimRuleWhitespace(text.slice(start)))
  return names.filter((name) => {
    return name.length > 0 && (separators !== DEFAULT_CREDIT_NAME_SEPARATORS || !/^[+\s\u0085]+$/.test(name))
  })
}

export interface ParsedCredit {
  raw: string
  roles: readonly CreditRole[]
  vocal: boolean
  names: string[]
}

const parseCredit = (label: string, value: string, separators: readonly string[]): ParsedCredit | undefined => {
  const raw = trimRuleWhitespace(label)
  const rule = matchCreditLabel(raw)
  if (!rule) {
    return undefined
  }
  const names = readNames(value, separators)
  return names.length ? { raw, roles: rule.roles, vocal: rule.vocal, names } : undefined
}

const findFieldBoundary = (part: string, separators: readonly string[]): number | 'name' | undefined => {
  const marks = findSeparators(part, CREDIT_PUNCTUATION)
  if (!marks) {
    return undefined
  }
  // The first matching suffix preserves the full role in a label such as "作曲/编曲".
  for (const { index, separator } of marks) {
    if ((separator === '/' || FIELD_SEPARATORS.includes(separator)) && matchCreditLabel(part.slice(index + 1))) {
      return index
    }
  }

  // A colon can separate two names, but an unresolved field must not become a name.
  if (marks.some(({ separator }) => FIELD_SEPARATORS.includes(separator))) {
    return undefined
  }
  // A slash alone can introduce an unknown role, while mixed name separators indicate a list.
  if (marks.length && marks.every(({ separator }) => separator === '/') && separators.includes('/')) {
    return undefined
  }
  const last = marks.at(-1)
  const tail = trimRuleWhitespace(last ? part.slice(last.index + 1) : part)
  if (!tail || tail.split(/[\s\u0085]+/).some((word) => matchCreditLabel(word))) {
    return undefined
  }
  return 'name'
}

/**
 * Resolves each role before splitting names because a separator can also belong to a combined role.
 *
 * @returns An empty array marks ordinary metadata, while `undefined` signals that the entire ambiguous line must be kept.
 */
export const parseCreditLine = (text: string, separators: readonly string[] = DEFAULT_CREDIT_NAME_SEPARATORS): ParsedCredit[] | undefined => {
  if (!/[:：]/.test(text)) {
    return []
  }
  const colons = findSeparators(text, [':', '：'])
  if (!colons) {
    return undefined
  }
  const first = colons[0]
  if (!first) {
    return /[:：].*[:：]/u.test(text) ? undefined : []
  }
  let label = text.slice(0, first.index)
  let start = first.index + 1
  const fields: ParsedCredit[] = []
  for (let i = 1; i < colons.length; i++) {
    const end = colons[i]!.index
    const from = colons[i - 1]!.index + 1
    const part = text.slice(from, end)
    const boundary = findFieldBoundary(part, separators)
    if (boundary === undefined) {
      return undefined
    }
    if (boundary === 'name') {
      continue
    }
    const field = parseCredit(label, text.slice(start, from + boundary), separators)
    if (!field) {
      return undefined
    }
    fields.push(field)
    label = part.slice(boundary + 1)
    start = end + 1
  }
  const last = parseCredit(label, text.slice(start), separators)
  if (!last) {
    return colons.length === 1 ? [] : undefined
  }
  fields.push(last)
  return fields
}

interface CreditEntry {
  index: number
  names: Set<string>
}

type CreditIndex = Map<string, Map<CreditRole, CreditEntry>>

const getCreditEntry = (index: CreditIndex, raw: string, role: CreditRole, position: number): CreditEntry => {
  let roles = index.get(raw)
  if (!roles) {
    roles = new Map()
    index.set(raw, roles)
  }
  let entry = roles.get(role)
  if (!entry) {
    entry = { index: position, names: new Set() }
    roles.set(role, entry)
  }
  return entry
}

const indexCredits = (credits: readonly MetaCredit[]): CreditIndex => {
  const index: CreditIndex = new Map()
  for (const [position, credit] of credits.entries()) {
    if (!credit.raw) {
      continue
    }
    const entry = getCreditEntry(index, credit.raw, credit.role, position)
    for (const name of credit.names) {
      entry.names.add(name.text)
    }
  }
  return index
}

const readLeadText = (line: EnrichedLine): string => {
  const { content } = line
  if (line.type !== EnrichedLineType.NORMAL || !content) {
    return ''
  }
  // Most word-timed lines have no delimiter and can skip text reconstruction.
  if (content.text === undefined && !content.words.some((word) => /[:：]/.test(word.text))) {
    return ''
  }
  return getEnrichedLineContentText(content)
}

/**
 * Preserves existing names and their language tags when several sources credit the same contributor.
 */
export const withCredits = (lyric: EnrichedLyric, additions: readonly ParsedCredit[], unknowns = lyric.meta?.unknowns ?? []): EnrichedLyric => {
  if (!additions.length) {
    return lyric
  }
  const originalCredits = lyric.meta?.credits ?? []
  const index = indexCredits(originalCredits)
  let credits = originalCredits
  for (const { raw, roles, names } of additions) {
    for (const role of roles) {
      const entry = getCreditEntry(index, raw, role, credits.length)
      for (const text of names) {
        if (entry.names.has(text)) {
          continue
        }
        entry.names.add(text)
        if (credits === originalCredits) {
          credits = [...originalCredits]
        }
        let credit = credits[entry.index]
        if (!credit) {
          credit = makeMetaCredit({ role, raw })
          credits.push(credit)
        } else if (credit === originalCredits[entry.index]) {
          credit = { ...credit, names: [...credit.names] }
          credits[entry.index] = credit
        }
        credit.names.push(makeText({ text }))
      }
    }
  }

  if (credits === originalCredits && unknowns === lyric.meta?.unknowns) {
    return lyric
  }
  const meta = lyric.meta ? { ...lyric.meta, credits, unknowns } : makeMeta({ credits, unknowns })
  return { ...lyric, meta }
}

/**
 * Groups contributors by original label and role in `meta.credits` so distinct spellings survive a merge.
 * Each role is matched independently, ignoring whitespace and ASCII case.
 *
 * @returns The result shares unchanged nodes and reuses the input when nothing changes.
 */
export const extractCredits = (lyric: EnrichedLyric, options: ExtractCreditsOptions = {}): EnrichedLyric => {
  const separators = prepareSeparators(options.nameSeparators)
  const additions: ParsedCredit[] = []
  let unknowns = lyric.meta?.unknowns
  if (options.matchUnknowns && unknowns?.length) {
    const remaining = unknowns.filter(({ key, value }) => {
      const credit = parseCredit(key, value, separators)
      if (!credit) {
        return true
      }
      additions.push(credit)
      return false
    })
    if (remaining.length !== unknowns.length) {
      unknowns = remaining
    }
  }

  let remainingLines: EnrichedLine[] | undefined
  for (const [position, line] of lyric.lines.entries()) {
    const fields = parseCreditLine(readLeadText(line), separators)
    if (fields?.length) {
      for (const field of fields) {
        additions.push(field)
      }
      if (options.removeSourceLines) {
        remainingLines ??= lyric.lines.slice(0, position)
        continue
      }
    }
    remainingLines?.push(line)
  }

  return withCredits(withRemainingLines(lyric, remainingLines ?? lyric.lines), additions, unknowns)
}
