import { EnrichedLyricStatus, TimingLevel, makeEnrichedLineContentText, makeEnrichedLineNormal, makeEnrichedLyric } from '@gondola-lyrics/model'

/**
 * Uses untimed lead lines to isolate text matching from timing and language updates.
 */
export const makeLyric = (...texts: string[]) => {
  return makeEnrichedLyric({
    status: EnrichedLyricStatus.VALID,
    timing: TimingLevel.NONE,
    lines: texts.map((text) => {
      return makeEnrichedLineNormal({ content: makeEnrichedLineContentText(text) })
    }),
  })
}
