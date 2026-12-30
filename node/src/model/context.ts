export interface SongContext {
  title?: string
  artists?: readonly string[]
}

interface Title {
  name: string
  length: number
  characters: Set<string>
}

interface Alias {
  raw: string
  name: string
  single: boolean
}

const PARENTHESES = /[（(\[【]([^）)\]】]+)[）)\]】]/gu
const WORD_SEPARATOR = /[\p{White_Space}\u001c-\u001f/&＆,，、:：\[\]【】()（）]+/u
const WHITESPACE = /[\p{White_Space}\u001c-\u001f]/u

/**
 * Expands standalone whitespace escapes in model patterns to match the training tokenizer.
 */
export const withModelWhitespace = (pattern: RegExp): RegExp => {
  return new RegExp(pattern.source.replaceAll('\\s', WHITESPACE.source), pattern.flags)
}

const HEADER_SEPARATOR = withModelWhitespace(/\s*(?:—|–|-{1,2}|\|)\s*|\s+[·~]\s+/gu)
const NAME_SEPARATOR = withModelWhitespace(/[/&＆+、,，×]\s*|\s+[和与]\s+/u)

/**
 * The training tokenizer strips control separators and U+0085 but preserves U+FEFF.
 */
export const trimModelWhitespace = (text: string): string => {
  let start = 0
  let end = text.length
  while (start < end && WHITESPACE.test(text[start]!)) {
    start++
  }
  while (end > start && WHITESPACE.test(text[end - 1]!)) {
    end--
  }
  return text.slice(start, end)
}

/**
 * Matches the training tokenizer, where punctuation disappears from names but accents and spelling survive.
 */
export const normalizeName = (text: string): string => {
  return text.replace(/[\p{White_Space}\u001c-\u001f《》「」『』【】\[\]()（）·・\-—–_.:：/&＆,，、×]+/gu, '').toLowerCase()
}

/**
 * Splits artist metadata and duet prefixes on the same delimiters.
 */
export const splitNames = (text: string): string[] => {
  return trimModelWhitespace(text).split(NAME_SEPARATOR).map(trimModelWhitespace).filter(Boolean)
}

const titleVariants = (title: string): Title[] => {
  const names = new Set([normalizeName(title), normalizeName(title.replace(PARENTHESES, ' '))])
  names.delete('')
  return Array.from(names, (name) => {
    return { name, length: [...name].length, characters: new Set(name) }
  })
}

const artistAliases = (raw: string): Alias[] => {
  const aliases = new Map<string, Alias>()
  const add = (value: string): void => {
    const name = normalizeName(value)
    if (name && !aliases.has(name)) {
      aliases.set(name, { raw: trimModelWhitespace(value).toLowerCase(), name, single: [...name].length === 1 })
    }
  }

  add(raw)
  const outer = trimModelWhitespace(raw.replace(PARENTHESES, ' '))
  add(outer)
  for (const match of raw.matchAll(PARENTHESES)) {
    for (const part of splitNames(match[1]!)) {
      add(part)
    }
  }

  const base = outer || raw
  const cjk = base.match(/[぀-ヿ㐀-䶿一-鿿가-힯]+/gu)
  const latin = base.match(/[A-Za-z0-9À-ɏ]+(?:[\p{White_Space}\u001c-\u001f.'\-][A-Za-z0-9À-ɏ]+)*/gu)
  if (cjk && latin) {
    for (const part of [cjk.join(''), latin.join(' ')]) {
      if (normalizeName(part).length >= 2) {
        add(part)
      }
    }
  }
  return [...aliases.values()]
}

const titleOverlap = (text: string, title: Title): number => {
  if (title.characters.size < 2) {
    return 0
  }
  let matches = 0
  for (const ch of title.characters) {
    if (text.includes(ch)) {
      matches++
    }
  }
  return matches / title.characters.size
}

const matchesTitle = (side: string, titles: Title[]): boolean => {
  const length = [...side].length
  return titles.some((title) => {
    if (title.length === 1) {
      return title.name === side
    }
    if (side.includes(title.name)) {
      return length <= Math.max(title.length * 3, title.length + 18)
    }
    return length <= Math.max(title.length * 2, title.length + 12) && titleOverlap(side, title) >= 0.75
  })
}

const countArtists = (text: string, name: string, artists: Alias[][]): number => {
  // A single-character alias must match a whole word to avoid counting every substring.
  const words = new Set(text.toLowerCase().split(WORD_SEPARATOR))
  let count = 0
  for (const group of artists) {
    if (
      group.some((alias) => {
        return alias.single ? words.has(alias.raw) : name.includes(alias.name)
      })
    ) {
      count++
    }
  }
  return count
}

const isTitleArtistPair = (text: string, titles: Title[], artists: Alias[][]): boolean => {
  if (!titles.length || !artists.length || /[:：]$/u.test(text) || text.length > 240 || [...text].length > 120) {
    return false
  }
  for (const match of text.matchAll(HEADER_SEPARATOR)) {
    const start = match.index
    const end = start + match[0].length
    if (!start || end === text.length) {
      continue
    }
    // A hyphen inside an ASCII name must not split the title from the artist.
    if (match[0] === '-' && /[A-Za-z0-9]/.test(text[start - 1]!) && /[A-Za-z0-9]/.test(text[end]!)) {
      continue
    }
    const left = trimModelWhitespace(text.slice(0, start))
    const right = trimModelWhitespace(text.slice(end))
    const leftName = normalizeName(left)
    const rightName = normalizeName(right)
    if (!leftName || !rightName) {
      continue
    }
    if (
      (matchesTitle(leftName, titles) && countArtists(right, rightName, artists) > 0) ||
      (matchesTitle(rightName, titles) && countArtists(left, leftName, artists) > 0)
    ) {
      return true
    }
  }
  return false
}

/**
 * Prepares aliases once per song so multiple spellings of one artist count as a single match.
 */
export const prepareContext = ({ title = '', artists = [] }: SongContext) => {
  const titles = titleVariants(title)
  const groups = artists
    .flatMap(splitNames)
    .map(artistAliases)
    .filter((group) => group.length > 0)
  const aliases = groups.flat()
  if (!titles.length && !groups.length) {
    return undefined
  }

  return (text: string, agents: string[]) => {
    const name = normalizeName(text)
    let titleScore = 0
    for (const variant of titles) {
      if (name.includes(variant.name)) {
        titleScore = 1
        break
      }
      titleScore = Math.max(titleScore, titleOverlap(name, variant))
    }
    const artistScore = groups.length && name ? countArtists(text, name, groups) / groups.length : 0
    const prefixMatches = agents.some((agent) => {
      const prefix = normalizeName(agent)
      const long = [...prefix].length >= 2
      return aliases.some((alias) => {
        return prefix === alias.name || (long && !alias.single && (prefix.includes(alias.name) || alias.name.includes(prefix)))
      })
    })
    return { titleScore, artistScore, prefixMatches, pair: isTitleArtistPair(trimModelWhitespace(text), titles, groups) }
  }
}
