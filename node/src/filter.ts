import type { EnrichedLyric } from '@gondola-lyrics/model'

import { EnrichedLineType, getEnrichedLineContentText } from '@gondola-lyrics/model'

import { withRemainingLines } from './lines'
import { matchNonLyricCategory, selectNonLyricGroups } from './rule/filter'
import { toMusicInfoMatchKey } from './rule/normalize'

export interface FilterLinesOptions {
  /**
   * Removes lines matching any of these categories.
   * An empty list disables category filtering while leaving musicInfo active.
   *
   * @default NON_LYRIC_CATEGORIES
   */
  categories?: readonly string[]
  /**
   * Checks the first non-empty normal line against explicitly supplied song titles and artists.
   * Both lists need a non-empty value, and lyric metadata is never used as a fallback.
   */
  musicInfo?: {
    titles?: readonly string[]
    artists?: readonly string[]
  }
}

const matchesMusicInfo = (text: string, musicInfo: NonNullable<FilterLinesOptions['musicInfo']>): boolean => {
  const parts = text.split(' - ', 3)
  if (parts.length !== 2) {
    return false
  }
  const left = toMusicInfoMatchKey(parts[0]!)
  const right = toMusicInfoMatchKey(parts[1]!)
  const titles = (musicInfo.titles ?? []).map(toMusicInfoMatchKey).filter(Boolean)
  const artists = (musicInfo.artists ?? []).map(toMusicInfoMatchKey).filter(Boolean)
  const matches = (titlePart: string, artistPart: string): boolean => {
    return titles.some((title) => titlePart.includes(title)) && artists.some((artist) => artistPart.includes(artist))
  }
  return matches(left, right) || matches(right, left)
}

/**
 * Removes matching normal lead lines together with their backgrounds and annotations.
 * Optional song information must contain a known title and artist on opposite sides of a single literal " - " separator.
 *
 * Run extractCredits first to preserve credits on lines that also match a filter rule.
 *
 * @returns The input when unchanged, or a new lyric sharing all retained lines with updated language counts and timing.
 */
export const filterLines = (lyric: EnrichedLyric, options: FilterLinesOptions = {}): EnrichedLyric => {
  const groups = selectNonLyricGroups(options.categories)
  let musicInfo = options.musicInfo
  if (!groups.length && !musicInfo) {
    return lyric
  }

  const lines = lyric.lines.filter((line) => {
    if (line.type !== EnrichedLineType.NORMAL || (!groups.length && !musicInfo)) {
      return true
    }
    const text = getEnrichedLineContentText(line.content)
    if (musicInfo) {
      const trimmed = text.trim()
      if (trimmed) {
        // A category match on the first line must not shift the header check to the next line.
        const matched = matchesMusicInfo(trimmed, musicInfo)
        musicInfo = undefined
        if (matched) {
          return false
        }
      }
    }
    return !groups.length || matchNonLyricCategory(text, groups) === undefined
  })
  return withRemainingLines(lyric, lines)
}
