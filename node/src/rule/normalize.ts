import { getScriptGroup } from './language'

// The shared rules include U+0085 in addition to ECMAScript whitespace.
const RULE_WHITESPACE = /[\s\u0085]/

/**
 * Keeps internal whitespace in the original labels and contributor names.
 */
export const trimRuleWhitespace = (text: string): string => {
  let start = 0
  let end = text.length
  while (start < end && RULE_WHITESPACE.test(text[start]!)) {
    start += 1
  }
  while (end > start && RULE_WHITESPACE.test(text[end - 1]!)) {
    end -= 1
  }
  return text.slice(start, end)
}

const lowerAscii = (text: string): string => {
  return text.replace(/[A-Z]+/g, (run) => {
    return run.toLowerCase()
  })
}

/**
 * Folds only ASCII letters so every language implementation matches the same aliases.
 */
export const toRuleMatchKey = (text: string): string => {
  return lowerAscii(text.replace(/[\s\u0085]/g, ''))
}

/**
 * Keeps word boundaries in song titles and artist names while tolerating spacing and Unicode variants.
 */
export const toMusicInfoMatchKey = (text: string): string => {
  return lowerAscii(text.normalize('NFC').trim().replace(/\s+/gu, ' '))
}

/**
 * Locates whitespace and script boundaries in the source before normalization erases them.
 *
 * @returns A splittable key yields UTF-16 offsets including both ends, and an unsplittable key yields `undefined`.
 */
export const findRuleMatchCuts = (text: string): number[] | undefined => {
  const cuts = [0]
  let offset = 0
  let script = -1
  let afterSpace = false
  for (const character of text) {
    if (RULE_WHITESPACE.test(character)) {
      afterSpace = true
      continue
    }
    const next = getScriptGroup(character)
    if (offset > 0 && (afterSpace || (next !== -1 && script !== -1 && next !== script))) {
      cuts.push(offset)
    }
    if (next !== -1) {
      script = next
    }
    afterSpace = false
    offset += character.length
  }
  if (cuts.length === 1) {
    return undefined
  }
  cuts.push(offset)
  return cuts
}
