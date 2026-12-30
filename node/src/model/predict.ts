import type { SongContext } from './context'
import type { ModelLine } from './features'
import type { LyricModel } from './loader'

import { extractFeatures } from './features'
import { CLASS_COUNT } from './loader'
import { runNetwork, softmax } from './network'
import { LineLabel, postprocess } from './postprocess'

const MAX_SONG_LINES = 512

interface PredictOptions extends SongContext {
  keepCopyright?: boolean
  aggressiveness?: number
}

export interface LinePrediction {
  label: LineLabel
  remove: boolean
}

/**
 * Classifies one complete song with a previously loaded model, preserving input order.
 *
 * Run this synchronous computation on the caller's background thread.
 *
 * @throws {RangeError} The song exceeds 512 lines or a timestamp, aggressiveness value or model score is non-finite.
 */
export const predict = (model: LyricModel, lines: readonly ModelLine[], options: PredictOptions = {}): LinePrediction[] => {
  if (!lines.length) {
    return []
  }
  if (lines.length > MAX_SONG_LINES) {
    throw new RangeError('Lyric model accepts at most ' + MAX_SONG_LINES + ' lines per song')
  }

  const features = extractFeatures(lines, model.vocab, options)
  const scores = runNetwork(model, features)
  for (let offset = 0; offset < scores.length; offset += CLASS_COUNT) {
    softmax(scores.subarray(offset, offset + CLASS_COUNT))
  }

  const labels = postprocess(scores, model.threshold, options.aggressiveness)
  return labels.map((label) => {
    const remove = label === LineLabel.METADATA || label === LineLabel.SPAM || (label === LineLabel.COPYRIGHT && !options.keepCopyright)
    return { label, remove }
  })
}
