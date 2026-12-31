import type { EnrichedLine, EnrichedLyric } from '@gondola-lyrics/model'
import type { ParsedCredit } from './credit'
import type { ModelLine } from './model/features'
import type { LinePrediction } from './model/predict'

import { EnrichedLineType, getEnrichedLineContentText } from '@gondola-lyrics/model'

import { parseMetadataCredits, withCredits } from './credit'
import { withRemainingLines } from './lines'
import { normalizeName, splitNames } from './model/context'
import { loadModel } from './model/loader'
import { LineLabel } from './model/postprocess'
import { predict } from './model/predict'
import { readLinePrefix } from './model/prefix'

export interface CleanLyricOptions {
  /**
   * Supplies track context for this song without inferring missing values from lyric metadata.
   */
  trackInfo?: {
    title?: string
    artists?: readonly string[]
  }
  /**
   * Retains lines classified as copyright notices.
   *
   * @default false
   */
  keepCopyright?: boolean
}

/**
 * Cleans one song synchronously, preserving the input and sharing unchanged lines.
 *
 * @throws {RangeError} The song has more than 512 non-empty normal lines or a non-finite start time.
 */
export type LyricCleaner = (lyric: EnrichedLyric, options?: CleanLyricOptions) => EnrichedLyric

interface LeadLine extends ModelLine {
  index: number
}

const collectLines = (lyric: EnrichedLyric): LeadLine[] => {
  const lines: LeadLine[] = []
  for (const [index, line] of lyric.lines.entries()) {
    if (line.type !== EnrichedLineType.NORMAL) {
      continue
    }
    const text = getEnrichedLineContentText(line.content)
    if (text.trim()) {
      lines.push({ index, text, start: line.time?.start })
    }
  }
  return lines
}

const collectSingers = (lyric: EnrichedLyric, artists: readonly string[]): Set<string> => {
  const singers = new Set(artists.flatMap(splitNames).map(normalizeName))
  for (const agent of lyric.agents) {
    for (const { text } of agent.names) {
      singers.add(normalizeName(text))
    }
  }
  singers.delete('')
  return singers
}

const isVocal = ({ label }: LinePrediction): boolean => {
  return label === LineLabel.LYRIC || label === LineLabel.DUET
}

const isVocalPrefix = (
  line: EnrichedLine,
  text: string,
  fields: readonly ParsedCredit[],
  singers: ReadonlySet<string>,
  inVerse: boolean,
): boolean => {
  const credit = fields[0]
  if (fields.length > 1 || (credit && !credit.vocal)) {
    return false
  }

  const { names } = readLinePrefix(text, text)
  if (!names.length) {
    return false
  }
  const matchesSinger = (name: string): boolean => {
    return singers.has(normalizeName(name))
  }
  if (line.agentIds.length || names.some(matchesSinger)) {
    return true
  }
  // Short speaker cues can be the only evidence of a duet in a song with no artist metadata.
  if (!credit) {
    const short = names.every((name) => {
      return [...name].length === 1
    })
    return short && /[:：].*\S/u.test(text)
  }
  // A known artist after a role is still a credit, even when it follows the last verse.
  return inVerse && !credit.names.some(matchesSinger)
}

const applyPredictions = (
  lyric: EnrichedLyric,
  lines: readonly LeadLine[],
  predictions: readonly LinePrediction[],
  singers: ReadonlySet<string>,
): EnrichedLyric => {
  const lastVocal = predictions.findLastIndex(isVocal)
  const credits: ParsedCredit[] = []
  const removed = new Set<number>()
  let hasVocal = false
  let followsSpeaker = false

  for (const [i, prediction] of predictions.entries()) {
    const { index, text } = lines[i]!
    if (isVocal(prediction)) {
      hasVocal = true
      const nextIsMetadata = predictions[i + 1]?.label === LineLabel.METADATA
      followsSpeaker = prediction.label === LineLabel.DUET || (nextIsMetadata && readLinePrefix(text, text).names.length > 0)
      continue
    }
    const inVerse = followsSpeaker || (hasVocal && i < lastVocal)
    followsSpeaker = false
    if (!prediction.remove) {
      continue
    }
    if (prediction.label === LineLabel.METADATA) {
      const fields = parseMetadataCredits(text)
      if (!fields) {
        continue
      }
      if (isVocalPrefix(lyric.lines[index]!, text, fields, singers, inVerse)) {
        hasVocal = true
        followsSpeaker = true
        continue
      }
      for (const credit of fields) {
        credits.push(credit)
      }
    }
    removed.add(index)
  }

  if (!removed.size) {
    return lyric
  }
  const retained = lyric.lines.filter((_, index) => !removed.has(index))
  return withRemainingLines(withCredits(lyric, credits), retained)
}

/**
 * Parses and validates LFLT model bytes once for reuse across songs.
 * Run initialization and cleaning on a background thread to keep the caller's main thread responsive.
 *
 * @returns A function that merges credits from metadata and removes non-lyric lines in one inference pass.
 *
 * @throws {Error} The model is corrupt or incompatible.
 */
export const createLyricCleaner = (modelBytes: Uint8Array): LyricCleaner => {
  const model = loadModel(modelBytes)

  return (lyric, { trackInfo = {}, keepCopyright = false } = {}) => {
    const lines = collectLines(lyric)
    if (!lines.length) {
      return lyric
    }

    const { title = '', artists = [] } = trackInfo
    const predictions = predict(model, lines, { title, artists, keepCopyright })
    return applyPredictions(lyric, lines, predictions, collectSingers(lyric, artists))
  }
}
