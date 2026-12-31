import type { CreditRole, EnrichedLine, EnrichedLyric, MetaCredit } from '@gondola-lyrics/model'

import { EnrichedLineType, getEnrichedLineContentText, makeMeta, makeMetaCredit, makeText } from '@gondola-lyrics/model'

import { withRemainingLines } from './lines'
import { matchCreditLabel } from './rule/credit'
import { trimRuleWhitespace } from './rule/normalize'

export const DEFAULT_CREDIT_NAME_SEPARATORS = ['+', '：', '/'] as const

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
   * Splits names at literal separators, giving longer separators priority.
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

const readNames = (text: string, separators: readonly string[]): string[] => {
  let names = [text]
  for (const separator of separators) {
    if (text.includes(separator)) {
      names = names.flatMap((name) => {
        return name.split(separator)
      })
    }
  }
  return names.map(trimRuleWhitespace).filter(Boolean)
}

export interface ParsedCredit {
  raw: string
  roles: readonly CreditRole[]
  vocal: boolean
  names: string[]
}

const parseCredit = (label: string, value: string, separators: readonly string[] = DEFAULT_CREDIT_NAME_SEPARATORS): ParsedCredit | undefined => {
  const raw = trimRuleWhitespace(label)
  const rule = matchCreditLabel(raw)
  if (!rule) {
    return undefined
  }
  const names = readNames(value, separators)
  return names.length ? { raw, roles: rule.roles, vocal: rule.vocal, names } : undefined
}

const findFieldBoundary = (text: string): number => {
  // Prefer the complete role in a label such as "作曲/编曲" over its last component.
  for (const { index } of text.matchAll(/[/;；|]/g)) {
    if (matchCreditLabel(text.slice(index + 1))) {
      return index
    }
  }
  return -1
}

/**
 * Resolves each role before splitting names because a slash can also belong to a combined role.
 *
 * @returns No credits for ordinary metadata, or undefined to preserve an ambiguous group in full.
 */
export const parseMetadataCredits = (text: string): ParsedCredit[] | undefined => {
  const parts = text.split(/[:：]/)
  if (parts.length === 1) {
    return []
  }

  const fields: ParsedCredit[] = []
  let label = parts[0]!
  for (let i = 1; i < parts.length; i++) {
    const part = parts[i]!
    const end = i === parts.length - 1 ? part.length : findFieldBoundary(part)
    if (end === -1) {
      return undefined
    }
    const field = parseCredit(label, part.slice(0, end))
    if (!field) {
      return parts.length === 2 ? [] : undefined
    }
    fields.push(field)
    label = part.slice(end + 1)
  }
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
 * Merges credits from normal lead lines into meta.credits by original label and role.
 * The first ASCII or fullwidth colon separates the label from the names.
 * Label matching ignores whitespace and ASCII case without changing the stored spelling.
 *
 * @returns The input when unchanged, or a new lyric sharing unchanged nodes.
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
    const text = readLeadText(line)
    const colon = text.search(/[:：]/)
    const credit = colon === -1 ? undefined : parseCredit(text.slice(0, colon), text.slice(colon + 1), separators)
    if (credit) {
      additions.push(credit)
    }
    if (credit && options.removeSourceLines) {
      remainingLines ??= lyric.lines.slice(0, position)
    } else {
      remainingLines?.push(line)
    }
  }

  return withCredits(withRemainingLines(lyric, remainingLines ?? lyric.lines), additions, unknowns)
}
