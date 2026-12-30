import { CLASS_COUNT } from './loader'

export enum LineLabel {
  LYRIC = 0,
  METADATA = 1,
  DUET = 2,
  SPAM = 3,
  COPYRIGHT = 4,
}

const resolveThresholds = (base: number, aggressiveness: number) => {
  if (!Number.isFinite(base) || base < 0 || !Number.isFinite(aggressiveness)) {
    throw new RangeError('Invalid deletion threshold or aggressiveness')
  }
  const level = Math.max(-1, Math.min(1, aggressiveness))
  if (level >= 0) {
    return {
      deletion: base - level * Math.max(0, base - 0.45),
      isolated: 0.95 - level * (0.95 - 0.75),
      bulkRatio: 0.7 + level * 0.15,
    }
  }
  return {
    deletion: base - level * Math.max(0, 0.96 - base),
    isolated: 0.95 - level * (0.99 - 0.95),
    bulkRatio: 0.7 + level * 0.2,
  }
}

/**
 * Applies the calibrated deletion policy to a complete song of five-class probability rows.
 * A base threshold above one disables deletion while preserving confident duet labels.
 */
export const postprocess = (probabilities: Float32Array, threshold: number, aggressiveness = 0): LineLabel[] => {
  if (probabilities.length % CLASS_COUNT || !probabilities.every(Number.isFinite)) {
    throw new RangeError('Invalid lyric model probabilities')
  }
  const { deletion, isolated, bulkRatio } = resolveThresholds(threshold, aggressiveness)
  const size = probabilities.length / CLASS_COUNT
  const keep: LineLabel[] = []
  const nonLyric = new Float32Array(size)
  const candidates = new Uint8Array(size)
  for (let i = 0; i < size; i++) {
    const offset = i * CLASS_COUNT
    const lyric = probabilities[offset + LineLabel.LYRIC]!
    const meta = probabilities[offset + LineLabel.METADATA]!
    const duet = probabilities[offset + LineLabel.DUET]!
    const spam = probabilities[offset + LineLabel.SPAM]!
    const copyright = probabilities[offset + LineLabel.COPYRIGHT]!
    keep.push(duet > lyric && duet >= Math.max(meta, spam, copyright) ? LineLabel.DUET : LineLabel.LYRIC)
    nonLyric[i] = Math.fround(meta + spam) + copyright
    candidates[i] = Number(nonLyric[i]! >= Math.fround(deletion))
  }
  if (threshold > 1) {
    return keep
  }

  const labels = keep.slice()
  const strict = Math.max(deletion, isolated)
  let removed = 0
  for (let i = 0; i < size; i++) {
    // Neighbours are evaluated before any protection is applied, so direction cannot affect the outcome.
    const position = i / size
    const alone = position >= 0.25 && position <= 0.75 && !candidates[i - 1] && !candidates[i + 1]
    const effective = alone ? strict : deletion
    const offset = i * CLASS_COUNT
    const meta = probabilities[offset + LineLabel.METADATA]!
    const spam = probabilities[offset + LineLabel.SPAM]!
    const copyright = probabilities[offset + LineLabel.COPYRIGHT]!
    if (spam >= Math.max(deletion, effective - 0.08) && spam >= Math.max(meta, copyright)) {
      labels[i] = LineLabel.SPAM
    } else if (nonLyric[i]! >= effective) {
      if (meta >= spam && meta >= copyright) {
        labels[i] = LineLabel.METADATA
      } else {
        labels[i] = spam >= copyright ? LineLabel.SPAM : LineLabel.COPYRIGHT
      }
    } else {
      continue
    }
    removed++
  }

  if (removed / size > bulkRatio) {
    for (let i = 0; i < size; i++) {
      if (nonLyric[i]! < Math.fround(strict)) {
        labels[i] = keep[i]!
      }
    }
  }
  return labels
}
