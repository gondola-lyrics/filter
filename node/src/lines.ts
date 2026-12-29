import type { EnrichedLine, EnrichedLyric } from '@gondola-lyrics/model'

import { TimingLevel, deriveEnrichedLanguageUsages, hasEnrichedLineWords } from '@gondola-lyrics/model'

/**
 * Recomputes derived fields after deletion because the removed lines may have held the only timed words.
 */
export const withRemainingLines = (lyric: EnrichedLyric, lines: EnrichedLine[]): EnrichedLyric => {
  if (lines.length === lyric.lines.length) {
    return lyric
  }

  let timing = lyric.timing
  if (timing === TimingLevel.WORD) {
    const hasWords = lines.some((line) => {
      return hasEnrichedLineWords(line) || line.backgrounds.some(hasEnrichedLineWords)
    })
    if (!hasWords) {
      timing = TimingLevel.LINE
    }
  }
  return { ...lyric, lines, timing, languageUsages: deriveEnrichedLanguageUsages(lines) }
}
