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
 * Merges credits from normal lead lines into meta.credits by original label and role.
 * The first ASCII or fullwidth colon separates the label from the names.
 * Label matching ignores whitespace and ASCII case without changing the stored spelling.
 *
 * @returns The input when unchanged, or a new lyric sharing unchanged nodes.
 */
export const extractCredits = (lyric: EnrichedLyric, options: ExtractCreditsOptions = {}): EnrichedLyric => {
  const separators = prepareSeparators(options.nameSeparators)
  const originalCredits = lyric.meta?.credits ?? []
  let credits = originalCredits
  let index: CreditIndex | undefined

  const addCredit = (label: string, value: string): boolean => {
    const raw = trimRuleWhitespace(label)
    const roles = matchCreditLabel(raw)
    if (!roles) {
      return false
    }
    const names = readNames(value, separators)
    if (!names.length) {
      return false
    }

    index ??= indexCredits(originalCredits)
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
    // A valid source can be removed even if all its names were already in metadata.
    return true
  }

  const originalUnknowns = lyric.meta?.unknowns ?? []
  let unknowns = originalUnknowns
  if (options.matchUnknowns) {
    const remaining = originalUnknowns.filter(({ key, value }) => {
      return !addCredit(key, value)
    })
    if (remaining.length !== originalUnknowns.length) {
      unknowns = remaining
    }
  }

  let remainingLines: EnrichedLine[] | undefined
  for (const [position, line] of lyric.lines.entries()) {
    const text = readLeadText(line)
    const colon = text.search(/[:：]/)
    const matched = colon !== -1 && addCredit(text.slice(0, colon), text.slice(colon + 1))
    if (matched && options.removeSourceLines) {
      remainingLines ??= lyric.lines.slice(0, position)
    } else {
      remainingLines?.push(line)
    }
  }

  const result = withRemainingLines(lyric, remainingLines ?? lyric.lines)
  if (credits === originalCredits && unknowns === originalUnknowns) {
    return result
  }
  const meta = lyric.meta ? { ...lyric.meta, credits, unknowns } : makeMeta({ credits, unknowns })
  return { ...result, meta }
}
