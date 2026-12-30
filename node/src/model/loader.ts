export const MAX_LINE_LENGTH = 64
export const FEATURE_COUNT = 35
export const CLASS_COUNT = 5

const HEADER_SIZE = 128
const TENSOR_COUNT = 35
const ENTRY_SIZE = 16
const ALIGNMENT = 32

export interface Layer {
  weight: Float32Array
  bias: Float32Array
}

export interface GruWeights {
  input: Layer
  hidden: Layer
}

export interface LyricModel {
  vocab: ReadonlyMap<string, number>
  threshold: number
  temperature: number
  embeddingSize: number
  hiddenSize: number
  heads: number
  embedding: Float32Array
  convolutions: (Layer & { kernel: number })[]
  inputNorm: Layer
  forward: GruWeights
  backward: GruWeights
  attentionNorm: Layer
  qkv: Layer
  projection: Layer
  feedForwardNorm: Layer
  expand: Layer
  contract: Layer
  outputNorm: Layer
  classifier: Layer
}

const crc32 = (bytes: Uint8Array): number => {
  const table = new Uint32Array(256)
  for (let i = 0; i < table.length; i++) {
    let value = i
    for (let bit = 0; bit < 8; bit++) {
      value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0)
    }
    table[i] = value
  }
  let crc = 0xffffffff
  for (let i = HEADER_SIZE; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ bytes[i]!) & 0xff]!
  }
  return (crc ^ 0xffffffff) >>> 0
}

const readVocab = (view: DataView, size: number): Map<string, number> => {
  // PAD and UNK occupy IDs 0 and 1 without entries in the code point table.
  const count = size - 2
  const ids = HEADER_SIZE + count * 4
  const seen = new Uint8Array(size)
  const vocab = new Map<string, number>()
  let previous = -1
  for (let i = 0; i < count; i++) {
    const point = view.getUint32(HEADER_SIZE + i * 4, true)
    const id = view.getUint16(ids + i * 2, true)
    if (point <= previous || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) || id < 2 || id >= size || seen[id]) {
      throw new Error('Invalid LFLT vocabulary')
    }
    vocab.set(String.fromCodePoint(point), id)
    seen[id] = 1
    previous = point
  }
  return vocab
}

// Some JS runtimes have no DataView.getFloat16.
const decodeHalf = (bits: number): number => {
  const sign = bits & 0x8000 ? -1 : 1
  const exponent = (bits >>> 10) & 31
  const fraction = bits & 1023
  if (exponent === 31) {
    return NaN
  }
  if (exponent === 0) {
    return sign * fraction * 2 ** -24
  }
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15)
}

const align = (offset: number): number => {
  return Math.ceil(offset / ALIGNMENT) * ALIGNMENT
}

/**
 * Validates a little-endian LFLT v1 model and copies all weights into independent FP32 storage.
 *
 * The caller can release or transfer the original byte view after loading.
 */
export const loadModel = (bytes: Uint8Array): LyricModel => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.byteLength < HEADER_SIZE || view.getUint32(0) !== 0x4c464c54) {
    throw new Error('Invalid LFLT header')
  }
  const u16 = (offset: number): number => {
    return view.getUint16(offset, true)
  }
  const u32 = (offset: number): number => {
    return view.getUint32(offset, true)
  }

  // The four binary versions are independent of the training code's feature and policy versions.
  if (u16(4) !== 1 || u16(6) !== 1 || u16(8) !== 1 || u16(10) !== 1 || u32(12) > 1) {
    throw new Error('Unsupported LFLT version or flags')
  }
  if (u32(16) !== view.byteLength || u32(20) !== crc32(bytes)) {
    throw new Error('LFLT file size or payload CRC32 mismatch')
  }
  // LFLT identifies the feature order by the first eight SHA-256 bytes of the newline-separated feature names.
  if (u32(72) !== 0x776a7ac2 || u32(76) !== 0x3cd3840f) {
    throw new Error('Incompatible LFLT feature order')
  }

  const vocabSize = u32(24)
  const directory = u32(28)
  const weights = u32(36)
  if (
    vocabSize < 2 ||
    vocabSize > 65535 ||
    u32(32) !== TENSOR_COUNT ||
    directory !== align(HEADER_SIZE + (vocabSize - 2) * 6) ||
    weights !== align(directory + TENSOR_COUNT * ENTRY_SIZE) ||
    weights > view.byteLength
  ) {
    throw new Error('Invalid LFLT section layout')
  }

  const embeddingSize = u16(40)
  const hiddenSize = u16(42)
  const heads = u16(44)
  const feedForwardSize = u16(46)
  const channels = [u16(56), u16(58), u16(60), u16(62)]
  const width = hiddenSize * 2
  if (
    !embeddingSize ||
    !hiddenSize ||
    !heads ||
    width % heads ||
    !feedForwardSize ||
    channels.includes(0) ||
    u16(48) !== FEATURE_COUNT ||
    u16(50) !== CLASS_COUNT ||
    u16(52) !== MAX_LINE_LENGTH ||
    view.getUint8(54) !== 1 ||
    view.getUint8(55) !== 1
  ) {
    throw new Error('Unsupported LFLT architecture')
  }
  const threshold = view.getFloat32(64, true)
  const temperature = view.getFloat32(68, true)
  if (!Number.isFinite(threshold) || threshold < 0 || !Number.isFinite(temperature) || temperature <= 0) {
    throw new Error('Invalid LFLT calibration')
  }

  let tensorId = 0
  let cursor = weights
  let hasHalf = false
  const readTensor = (size: number): Float32Array => {
    const entry = directory + tensorId * ENTRY_SIZE
    const dtype = view.getUint8(entry + 2)
    const offset = u32(entry + 8)
    const length = u32(entry + 12)
    if (
      u16(entry) !== tensorId ||
      dtype > 1 ||
      view.getUint8(entry + 3) !== 0 ||
      u32(entry + 4) !== size ||
      length !== size * (dtype === 1 ? 2 : 4) ||
      offset !== cursor ||
      offset + length > view.byteLength
    ) {
      throw new Error('Invalid LFLT tensor entry ' + tensorId)
    }
    const data = new Float32Array(size)
    for (let i = 0; i < size; i++) {
      const value = dtype === 1 ? decodeHalf(u16(offset + i * 2)) : view.getFloat32(offset + i * 4, true)
      if (!Number.isFinite(value)) {
        throw new Error('Non-finite LFLT tensor ' + tensorId)
      }
      data[i] = value
    }
    hasHalf ||= dtype === 1
    cursor = align(offset + length)
    tensorId++
    return data
  }

  const vocab = readVocab(view, vocabSize)
  const embedding = readTensor(vocabSize * embeddingSize)
  let fusedSize = FEATURE_COUNT
  const convolutions = [1, 2, 3, 5].map((kernel, i) => {
    const count = channels[i]!
    fusedSize += count * 2
    const source = readTensor(count * embeddingSize * kernel)
    // Pack each window contiguously once so every convolution uses a linear dot product.
    const weight = new Float32Array(source.length)
    for (let c = 0; c < count; c++) {
      for (let k = 0; k < kernel; k++) {
        for (let e = 0; e < embeddingSize; e++) {
          weight[(c * kernel + k) * embeddingSize + e] = source[(c * embeddingSize + e) * kernel + k]!
        }
      }
    }
    return { kernel, weight, bias: readTensor(count) }
  })

  const readLayer = (size: number, inputs = 1): Layer => {
    return { weight: readTensor(size * inputs), bias: readTensor(size) }
  }
  const readGru = (): GruWeights => {
    const gates = hiddenSize * 3
    const input = readTensor(gates * fusedSize)
    const hidden = readTensor(gates * hiddenSize)
    return {
      input: { weight: input, bias: readTensor(gates) },
      hidden: { weight: hidden, bias: readTensor(gates) },
    }
  }

  const model = {
    vocab,
    threshold,
    temperature,
    embeddingSize,
    hiddenSize,
    heads,
    embedding,
    convolutions,
    inputNorm: readLayer(fusedSize),
    forward: readGru(),
    backward: readGru(),
    attentionNorm: readLayer(width),
    qkv: readLayer(width * 3, width),
    projection: readLayer(width, width),
    feedForwardNorm: readLayer(width),
    expand: readLayer(feedForwardSize, width),
    contract: readLayer(width, feedForwardSize),
    outputNorm: readLayer(width),
    classifier: readLayer(CLASS_COUNT, width),
  }
  if (cursor !== view.byteLength || hasHalf !== (u32(12) === 1)) {
    throw new Error('Inconsistent LFLT tensor payload')
  }

  return model
}
