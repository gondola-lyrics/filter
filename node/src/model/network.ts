import type { SongFeatures } from './features'
import type { GruWeights, Layer, LyricModel } from './loader'

import { CLASS_COUNT, FEATURE_COUNT, MAX_LINE_LENGTH } from './loader'

const dot = (a: Float32Array, startA: number, b: Float32Array, startB: number, size: number): number => {
  let sum = 0
  for (let i = 0; i < size; i++) {
    sum += a[startA + i]! * b[startB + i]!
  }
  return sum
}

const linear = (input: Float32Array, { weight, bias }: Layer, output = new Float32Array(bias.length)): Float32Array => {
  for (let i = 0; i < bias.length; i++) {
    output[i] = Math.fround(dot(input, 0, weight, i * input.length, input.length)) + bias[i]!
  }
  return output
}

const normalize = (input: Float32Array, { weight, bias }: Layer): Float32Array => {
  let sum = 0
  for (let i = 0; i < input.length; i++) {
    sum += input[i]!
  }
  const mean = sum / input.length
  let variance = 0
  for (let i = 0; i < input.length; i++) {
    const diff = input[i]! - mean
    variance += diff * diff
  }
  const scale = 1 / Math.sqrt(variance / input.length + 1e-5)
  const output = new Float32Array(input.length)
  for (let i = 0; i < input.length; i++) {
    const value = Math.fround((input[i]! - mean) * scale)
    output[i] = Math.fround(value * weight[i]!) + bias[i]!
  }
  return output
}

/**
 * Normalizes one row in place, shifting by the maximum to keep exponentials bounded.
 */
export const softmax = (scores: Float32Array): void => {
  let max = -Infinity
  for (let i = 0; i < scores.length; i++) {
    const score = scores[i]!
    if (!Number.isFinite(score)) {
      throw new RangeError('Non-finite lyric model score')
    }
    max = Math.max(max, score)
  }
  let sum = 0
  for (let i = 0; i < scores.length; i++) {
    scores[i] = Math.exp(scores[i]! - max)
    sum += scores[i]!
  }
  for (let i = 0; i < scores.length; i++) {
    scores[i] = scores[i]! / sum
  }
}

const encodeLines = (model: LyricModel, { ids, meta }: SongFeatures): Float32Array[] => {
  const { embeddingSize, embedding, convolutions, inputNorm } = model
  // The five-token kernel uses zero vectors outside the window and the PAD embedding for unused positions inside it.
  const padded = new Float32Array((MAX_LINE_LENGTH + 4) * embeddingSize)
  const fused = new Float32Array(inputNorm.bias.length)
  const positions = new Uint16Array(MAX_LINE_LENGTH)
  const rows: Float32Array[] = []
  for (let line = 0; line < ids.length / MAX_LINE_LENGTH; line++) {
    let count = 0
    for (let i = 0; i < MAX_LINE_LENGTH; i++) {
      const id = ids[line * MAX_LINE_LENGTH + i]!
      if (id !== 0) {
        positions[count++] = i
      }
      const source = id * embeddingSize
      const target = (i + 2) * embeddingSize
      for (let e = 0; e < embeddingSize; e++) {
        padded[target + e] = embedding[source + e]!
      }
    }
    let column = 0
    for (const { kernel, weight, bias } of convolutions) {
      // The even kernel starts at the current token and pads on the right only.
      const start = 2 - Math.floor((kernel - 1) / 2)
      const width = kernel * embeddingSize
      for (let c = 0; c < bias.length; c++) {
        let max = 0
        let sum = 0
        for (let i = 0; i < count; i++) {
          const offset = (positions[i]! + start) * embeddingSize
          const value = Math.max(0, dot(padded, offset, weight, c * width, width) + bias[c]!)
          max = Math.max(max, value)
          sum += value
        }
        fused[column + c] = max
        fused[column + bias.length + c] = sum / Math.max(count, 1)
      }
      column += bias.length * 2
    }
    fused.set(meta.subarray(line * FEATURE_COUNT, (line + 1) * FEATURE_COUNT), column)
    rows.push(normalize(fused, inputNorm))
  }
  return rows
}

const sigmoid = (value: number): number => {
  return 1 / (1 + Math.exp(-value))
}

const runGru = (inputs: Float32Array[], sequence: Float32Array[], weights: GruWeights, reverse: boolean): void => {
  const size = weights.hidden.bias.length / 3
  const state = new Float32Array(size)
  const input = new Float32Array(size * 3)
  const hidden = new Float32Array(size * 3)
  for (let step = 0; step < inputs.length; step++) {
    const index = reverse ? inputs.length - 1 - step : step
    linear(inputs[index]!, weights.input, input)
    linear(state, weights.hidden, hidden)
    // LFLT uses PyTorch's reset, update, new gate order, including the reset on the hidden bias.
    for (let i = 0; i < size; i++) {
      const reset = sigmoid(input[i]! + hidden[i]!)
      const update = sigmoid(input[size + i]! + hidden[size + i]!)
      const candidate = Math.tanh(input[2 * size + i]! + reset * hidden[2 * size + i]!)
      state[i] = (1 - update) * candidate + update * state[i]!
    }
    sequence[index]!.set(state, reverse ? size : 0)
  }
}

const gelu = (value: number): number => {
  // The reference runtime uses Abramowitz and Stegun 7.1.26 for erf.
  const x = value * Math.SQRT1_2
  const t = 1 / (1 + 0.3275911 * Math.abs(x))
  const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t
  const erf = Math.sign(x) * (1 - poly * Math.exp(-x * x))
  return 0.5 * value * (1 + erf)
}

const addResidual = (row: Float32Array, delta: Float32Array): void => {
  for (let i = 0; i < row.length; i++) {
    row[i] = row[i]! + delta[i]!
  }
}

const applyAttention = (sequence: Float32Array[], model: LyricModel): void => {
  const width = model.hiddenSize * 2
  const headSize = width / model.heads
  const scale = Math.fround(1 / Math.sqrt(headSize))
  const qkv = sequence.map((row) => {
    return linear(normalize(row, model.attentionNorm), model.qkv)
  })
  // A single score row per head avoids storing a quadratic attention matrix.
  const scores = new Float32Array(sequence.length)
  const context = new Float32Array(width)
  for (const [i, row] of sequence.entries()) {
    context.fill(0)
    for (let head = 0; head < width; head += headSize) {
      for (let j = 0; j < qkv.length; j++) {
        scores[j] = dot(qkv[i]!, head, qkv[j]!, width + head, headSize) * scale
      }
      softmax(scores)
      for (let j = 0; j < qkv.length; j++) {
        const values = qkv[j]!
        const score = scores[j]!
        for (let d = head; d < head + headSize; d++) {
          context[d] = context[d]! + score * values[2 * width + d]!
        }
      }
    }
    addResidual(row, linear(context, model.projection))
    const middle = linear(normalize(row, model.feedForwardNorm), model.expand)
    for (let j = 0; j < middle.length; j++) {
      middle[j] = gelu(middle[j]!)
    }
    addResidual(row, linear(middle, model.contract))
  }
}

/**
 * Runs a single song through the CNN, bidirectional GRU and global attention.
 *
 * @returns Each row contains five temperature-scaled logits in the model's class order.
 */
export const runNetwork = (model: LyricModel, features: SongFeatures): Float32Array => {
  const inputs = encodeLines(model, features)
  const sequence = inputs.map(() => {
    return new Float32Array(model.hiddenSize * 2)
  })
  runGru(inputs, sequence, model.forward, false)
  runGru(inputs, sequence, model.backward, true)
  applyAttention(sequence, model)

  const logits = new Float32Array(sequence.length * CLASS_COUNT)
  for (const [i, row] of sequence.entries()) {
    const scores = linear(normalize(row, model.outputNorm), model.classifier)
    for (let c = 0; c < CLASS_COUNT; c++) {
      logits[i * CLASS_COUNT + c] = scores[c]! / model.temperature
    }
  }
  return logits
}
