import { normalizeName, splitNames, trimModelWhitespace, withModelWhitespace } from './context'

// Restrict keys to LRC fields so a bracketed speaker and line are not mistaken for metadata.
const LRC_META = withModelWhitespace(
  /^\[\s*(?:ti|ar|al|by|au|lr|la|offset|kana|re|ve|length|total|id|hash|sign|qq|tool|version|encoding|x-[a-z0-9_-]+)\s*:[^\]]*\]$/iu,
)
const TAG_ROLE = withModelWhitespace(/^[\[【（(][^\]】）)]{1,24}[\]】）)]\s*[^:：\[【（(]{1,42}[:：]$/u)
const BRACKET_COLON = withModelWhitespace(/^[\[【（(]([^\]】）)]{1,36})[\]】）)]\s*[:：]/u)
const NAME_COLON = withModelWhitespace(/^(?:[\[【（(][^\]】）)]{1,24}[\]】）)]\s*)?([^:：\[【（(]{1,42})[:：]/u)
const BRACKET_NAME = /^[\[【（(]([^\]】）)]{1,36})[\]】）)]/u
const BRACKET_PREFIX = withModelWhitespace(/^[\[【]([^\]】]{1,36})[\]】]\s*[^\p{White_Space}\u001c-\u001f:：][^\n]*\n?$/u)
const PURE_BRACKET = withModelWhitespace(/^[\[【（(]([^\]】）)]{1,36})[\]】）)](?:\s*[:：])?\s*$/u)
const PAREN_PREFIX = withModelWhitespace(/^([（(])\s*([^:：()（）\[【\]】]{1,36})\s*[:：]([^\n]*)([)）])$/u)

const isCandidate = (value: string): boolean => {
  return value.length > 0 && !/^\p{N}+$/u.test(value) && !/[。！？!?:：]/u.test(value)
}

const splitPrefix = (text: string) => {
  const paren = PAREN_PREFIX.exec(text)
  if (paren) {
    const [, open, name, body, close] = paren
    const paired = open === '(' ? close === ')' : close === '）'
    return paired ? { name: name!, body: body!, parenthesized: true } : undefined
  }

  // Prefer a name before a colon over a leading tag when both are present.
  const match = BRACKET_COLON.exec(text) ?? NAME_COLON.exec(text) ?? BRACKET_NAME.exec(text)
  if (!match) {
    return undefined
  }
  return { name: match[1]!, body: text.slice(match[0].length), parenthesized: false }
}

/**
 * Only the colon and bracket flags use `leadingText` so truncation cannot change singer names or LRC field detection.
 */
export const readLinePrefix = (text: string, leadingText = text) => {
  const trimmed = trimModelWhitespace(text)
  const meta = LRC_META.test(trimmed)
  const prefix = meta ? undefined : splitPrefix(trimmed)
  const name = trimModelWhitespace(prefix?.name ?? '')
  const names = isCandidate(name) ? splitNames(name).filter(isCandidate) : []
  const endsWithColon = /[:：]$/u.test(trimmed)
  const bracket = meta ? null : PURE_BRACKET.exec(text)
  const noColon = meta || endsWithColon ? null : BRACKET_PREFIX.exec(text)
  return {
    names,
    signature: normalizeName(names.length ? names.join('/') : (bracket?.[1] ?? '')),
    meta,
    hasColon: !meta && /[:：]/u.test(leadingText),
    hasBracket: !meta && /[\[\]【】()（）]/u.test(leadingText),
    bracketColon: !meta && BRACKET_COLON.test(text),
    bracketPrefix: !!noColon && isCandidate(trimModelWhitespace(noColon[1]!)),
    pureBracket: !!bracket,
    parenDuet: !!prefix?.parenthesized,
    trailingHeader: endsWithColon && names.length > 0 && prefix?.body === '',
    tagRole: !meta && endsWithColon && TAG_ROLE.test(trimmed),
  }
}
