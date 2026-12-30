import { test } from 'node:test'
import { crc32 } from 'node:zlib'

import { extractFeatures } from '@root/model/features'
import { loadModel } from '@root/model/loader'
import { runNetwork } from '@root/model/network'
import { LineLabel, postprocess } from '@root/model/postprocess'
import { predict } from '@root/model/predict'

import assert from 'node:assert/strict'

// A small LFLT model allows offline tests without distributing trained weights.
// prettier-ignore
const SIZES = [
  15, 6, 2, 6, 1, 18, 2, 15, 1, 47,
  47, 282, 12, 6, 6, 282, 12, 6, 6, 4,
  4, 48, 12, 16, 4, 4, 4, 12, 3, 12,
  4, 4, 4, 20, 5,
]

const makeModelBytes = () => {
  const directory = 160
  const weights = 736
  const bytes = Buffer.alloc(8192).subarray(3)
  bytes.write('LFLT')
  for (const offset of [4, 6, 8, 10]) {
    bytes.writeUInt16LE(1, offset)
  }
  bytes.writeUInt32LE(1, 12)
  bytes.writeUInt32LE(5, 24)
  bytes.writeUInt32LE(directory, 28)
  bytes.writeUInt32LE(SIZES.length, 32)
  bytes.writeUInt32LE(weights, 36)
  bytes.set([3, 0, 2, 0, 2, 0, 3, 0], 40)
  bytes.set([35, 0, 5, 0, 64, 0, 1, 1], 48)
  bytes.set([2, 0, 1, 0, 2, 0, 1, 0], 56)
  bytes.writeFloatLE(0.534, 64)
  bytes.writeFloatLE(0.75, 68)
  bytes.write('c27a6a770f84d33c', 72, 'hex')
  bytes.writeUInt32LE(65, 128)
  bytes.writeUInt32LE(0x6211, 132)
  bytes.writeUInt32LE(0x1f600, 136)
  bytes.set([4, 0, 2, 0, 3, 0], 140)

  let offset = weights
  let seed = 42
  for (const [id, size] of SIZES.entries()) {
    const entry = directory + id * 16
    const half = id === 0
    const length = size * (half ? 2 : 4)
    bytes.writeUInt16LE(id, entry)
    bytes[entry + 2] = Number(half)
    bytes.writeUInt32LE(size, entry + 4)
    bytes.writeUInt32LE(offset, entry + 8)
    bytes.writeUInt32LE(length, entry + 12)
    for (let i = 0; i < size; i++) {
      seed = Math.imul(seed, 1664525) + 1013904223
      if (half) {
        bytes.writeUInt16LE((seed & 0x8000) | (0x3000 + (seed >>> 21)), offset + i * 2)
      } else {
        bytes.writeFloatLE(((seed >>> 27) - 16) / 32, offset + i * 4)
      }
    }
    offset += Math.ceil(length / 32) * 32
  }
  bytes.writeUInt32LE(offset, 16)
  bytes.writeUInt32LE(crc32(bytes.subarray(128, offset)), 20)
  return bytes.subarray(0, offset)
}

test('loads a mixed-precision byte view and reproduces the reference logits after the input buffer is reused', () => {
  const bytes = makeModelBytes()
  const model = loadModel(bytes)
  bytes.fill(0)
  const lines = [{ text: 'A - 我', start: 0 }, { text: '😀：我唱', start: 4501 }, { text: '我😀A' }, { text: 'A: 好久不见', start: 10500 }]
  const context = { title: '我', artists: ['A'] }

  // The NumPy runtime produced these logits from the same model and song.
  // prettier-ignore
  const expected = [
    0.32979950, -0.64130110, 0.05925367, -0.27471891, 0.44442043, 0.33842146, -0.66559035, 0.04647398, -0.25750473, 0.44606790,
    0.32231566, -0.60661799, 0.10848588, -0.29601446, 0.43848565, 0.29409900, -0.54419452, 0.14890353, -0.34849247, 0.43083632,
  ]
  const logits = runNetwork(model, extractFeatures(lines, model.vocab, context))
  assert.equal(logits.length, expected.length)
  for (const [i, value] of logits.entries()) {
    assert.ok(Math.abs(value - expected[i]!) < 1e-5, 'logit ' + i)
  }

  const predicted = predict(model, lines, context)
  assert.deepEqual(predicted, [
    { label: LineLabel.COPYRIGHT, remove: true },
    { label: LineLabel.COPYRIGHT, remove: true },
    { label: LineLabel.LYRIC, remove: false },
    { label: LineLabel.LYRIC, remove: false },
  ])
  const retained = predict(model, lines, { ...context, keepCopyright: true })
  assert.deepEqual(
    retained,
    predicted.map(({ label }) => {
      return { label, remove: false }
    }),
  )
  assert.deepEqual(predict(model, lines, context), predicted)
})

test('rejects corrupt bytes and inconsistent sections even with a valid payload checksum', () => {
  const bytes = makeModelBytes()
  assert.throws(() => {
    return loadModel(bytes.subarray(0, 127))
  }, /header/)
  assert.throws(() => {
    return loadModel(bytes.subarray(0, -1))
  }, /size/)
  bytes.writeUInt16LE(2, 8)
  assert.throws(() => {
    return loadModel(bytes)
  }, /version/)
  bytes.writeUInt16LE(1, 8)
  bytes.writeUInt32LE(0, 72)
  assert.throws(() => {
    return loadModel(bytes)
  }, /feature order/)

  const duplicate = makeModelBytes()
  duplicate.writeUInt16LE(2, 140)
  assert.throws(() => {
    return loadModel(duplicate)
  }, /CRC32/)
  duplicate.writeUInt32LE(crc32(duplicate.subarray(128)), 20)
  assert.throws(() => {
    return loadModel(duplicate)
  }, /vocabulary/)

  const overlap = makeModelBytes()
  const first = overlap.readUInt32LE(28)
  overlap.writeUInt32LE(overlap.readUInt32LE(36), first + 16 + 8)
  overlap.writeUInt32LE(crc32(overlap.subarray(128)), 20)
  assert.throws(() => {
    return loadModel(overlap)
  }, /tensor entry/)
})

test('keeps repeated prefixes, artist aliases and time boundaries when character IDs are truncated', () => {
  const vocab = new Map([
    ['😀', 2],
    ['我', 3],
  ])
  const { ids, meta } = extractFeatures(
    [
      { text: '回声 - A.B.', start: 0 },
      { text: '【甲乙】我', start: 4500 },
      { text: '甲乙：' + '😀'.repeat(64) + '回声', start: 9001 },
      { text: '😀'.repeat(63) + '我：甲乙' },
    ],
    vocab,
    { title: '回声 (Live)', artists: ['甲乙 (A.B.)', '丙丁'] },
  )

  assert.deepEqual([...ids.slice(-3)], [2, 2, 3])
  assert.deepEqual([...meta.slice(28, 35)], [1, 1, 0.5, 0, 0, 0, 1])
  const second = meta.subarray(35, 70)
  assert.deepEqual([...second.slice(4, 8)], [Math.fround(Math.log1p(4500) / 10), Math.fround(Math.log1p(4501) / 10), 0, 1])
  assert.equal(second[12], 1)
  assert.equal(second[16], 1)
  assert.equal(second[31], 1)
  const third = meta.subarray(70, 105)
  assert.equal(third[5], -1)
  assert.equal(third[16], 1)
  assert.equal(third[29], 1)
  const fourth = meta.subarray(105)
  assert.equal(fourth[9], 0)
  assert.equal(fourth[26], 1)
  assert.equal(fourth[30], 0.5)
  assert.equal(fourth[31], 0)
})

test('splits multiple names at the first colon while encoding the whole line in the LFLT layout', () => {
  const vocab = new Map([
    ['甲', 2],
    ['乙', 3],
    ['我', 4],
    ['你', 5],
    [':', 6],
  ])
  const { ids, meta } = extractFeatures(
    [{ text: '甲/乙:我:你!' }, { text: '【甲 & 乙】：我' }, { text: '（甲：我）' }, { text: '【甲】乙：' }],
    vocab,
    { artists: ['甲', '乙'] },
  )
  assert.deepEqual([...ids.slice(0, 8)], [2, 1, 3, 6, 4, 6, 5, 1])
  // The first row fixes the column positions on both sides of the four unused keyword inputs.
  // prettier-ignore
  assert.deepEqual([...meta.slice(0, 35)], [
    0, 0.75, 1, 1, -1, -1, 1, 0, 0, 1,
    0, 0, 0, 0, 0, 1, 1, 0, 0, 0,
    0, 0, 0.5, 0, 0, 0.5, 0.125, 1, 1, 0,
    1, 1, 0, 0, 0,
  ])
  assert.equal(meta[35 + 11], 1)
  assert.equal(meta[35 + 16], 1)
  assert.equal(meta[70 + 14], 1)
  assert.deepEqual([...meta.slice(105 + 31, 105 + 34)], [1, 1, 1])
})

test('uses supplied names without assigning keyword features to familiar labels or notices', () => {
  const { meta } = extractFeatures([{ text: '[Chorus]' }, { text: '作曲: 甲' }, { text: '版权所有' }, { text: '谢谢欣赏' }], new Map(), {
    artists: ['Chorus', '作曲'],
  })
  for (let offset = 0; offset < meta.length; offset += 35) {
    assert.deepEqual([...meta.slice(offset + 17, offset + 21)], [0, 0, 0, 0])
  }
  assert.equal(meta[31], 1)
  assert.equal(meta[35 + 31], 1)
})

test('distinguishes LRC fields from bracketed text and ignores numeric names', () => {
  const { meta } = extractFeatures(
    [{ text: '\u0085[ti:Song]\u001d' }, { text: '\ufeff[ti:Song]' }, { text: '【①】合唱' }, { text: '[All: Hi]' }],
    new Map(),
  )
  assert.equal(meta[8], 1)
  assert.equal(meta[35 + 8], 0)
  assert.equal(meta[70 + 12], 0)
  assert.equal(meta[105 + 8], 0)
  assert.equal(meta[105 + 13], 1)
})

test('protects isolated middle lines while accepting adjacent metadata and high-confidence spam', () => {
  const lyric = [1, 0, 0, 0, 0]
  const meta = [0.2, 0.8, 0, 0, 0]
  const spam = [0.1, 0, 0, 0.9, 0]
  const rows = new Float32Array([...lyric, ...lyric, ...meta, ...lyric, ...spam, ...lyric, ...meta, ...meta])
  assert.deepEqual(postprocess(rows, 0.46), [0, 0, 0, 0, 3, 0, 1, 1])
  assert.deepEqual(postprocess(rows, 0.46, 1), [0, 0, 1, 0, 3, 0, 1, 1])
})

test('restores uncertain lyrics and duets on bulk deletion and respects a disabled threshold', () => {
  const duet = [0.1, 0.25, 0.4, 0.25, 0]
  const metadata = [0.1, 0.8, 0.1, 0, 0]
  const copyright = [0, 0, 0, 0, 1]
  const rows = new Float32Array([...duet, ...metadata, ...copyright])
  assert.deepEqual(postprocess(rows, 0.46), [2, 0, 4])
  assert.deepEqual(postprocess(rows, 1.1), [2, 0, 0])
})

test('returns no decisions for empty songs and rejects oversized or non-finite input', () => {
  const model = loadModel(makeModelBytes())
  assert.deepEqual(predict(model, []), [])
  assert.throws(() => {
    return predict(model, Array(513).fill({ text: '歌' }))
  }, /512/)
  assert.throws(() => {
    return predict(model, [{ text: '歌', start: NaN }])
  }, /start time/)
  assert.throws(() => {
    return postprocess(new Float32Array([0, NaN, 0, 0, 0]), 0.8)
  }, /probabilities/)
})
