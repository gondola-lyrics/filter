import { test } from 'node:test'
import {
  CreditRole,
  EnrichedLyricStatus,
  TimingLevel,
  deriveEnrichedLanguageUsages,
  makeEnrichedLineBackground,
  makeEnrichedLineContentText,
  makeEnrichedLineContentWords,
  makeEnrichedLineNormal,
  makeEnrichedLyric,
  makeEnrichedWordNormal,
  makeMeta,
} from '@gondola-lyrics/model'

import { extractCredits } from '@root/index'

import assert from 'node:assert/strict'

const makeLyric = (...texts: string[]) => {
  return makeEnrichedLyric({
    status: EnrichedLyricStatus.VALID,
    timing: TimingLevel.NONE,
    lines: texts.map((text) => {
      return makeEnrichedLineNormal({ content: makeEnrichedLineContentText(text) })
    }),
  })
}

test('extracts complete and bilingual labels, leaving conflicting, partial and nameless lines intact', () => {
  const lyric = makeLyric(
    '\u0085词 曲　： 周一 ',
    '混音师MiXING Engineer: A  B',
    '母带工程师 Mastering Engineer：陈二',
    '录音室经理：张三',
    '词 Composer：李四',
    '作词附注：王五',
    '作曲：　/ + ：',
    '这一行是歌词',
  )
  const result = extractCredits(lyric, { removeSourceLines: true })

  assert.deepEqual(result.meta?.credits, [
    { raw: '词 曲', role: CreditRole.LYRICIST, names: [{ text: '周一' }] },
    { raw: '词 曲', role: CreditRole.COMPOSER, names: [{ text: '周一' }] },
    { raw: '混音师MiXING Engineer', role: CreditRole.MIXING_ENGINEER, names: [{ text: 'A  B' }] },
    { raw: '母带工程师 Mastering Engineer', role: CreditRole.MASTERING_ENGINEER, names: [{ text: '陈二' }] },
    { raw: '录音室经理', role: CreditRole.OTHER, names: [{ text: '张三' }] },
  ])
  assert.deepEqual(result.lines, lyric.lines.slice(4))
  assert.equal(extractCredits(result, { removeSourceLines: true }), result)
})

test('merges distinct names by original label and role without changing existing credits or source lines', () => {
  const lyric = makeLyric('作词：甲 / 乙 + 乙：丙', '作词:丙/丁', '词：甲')
  const name = { text: '甲', language: 'zh' }
  const composer = { raw: '作曲', role: CreditRole.COMPOSER, names: [{ text: '乙' }] }
  lyric.meta = makeMeta({ credits: [{ raw: '作词', role: CreditRole.LYRICIST, names: [name] }, composer] })
  const original = structuredClone(lyric)

  const result = extractCredits(lyric)

  assert.deepEqual(result.meta?.credits, [
    { raw: '作词', role: CreditRole.LYRICIST, names: [name, { text: '乙' }, { text: '丙' }, { text: '丁' }] },
    composer,
    { raw: '词', role: CreditRole.LYRICIST, names: [{ text: '甲' }] },
  ])
  assert.equal(result.meta?.credits[0]?.names[0], name)
  assert.equal(result.meta?.credits[1], composer)
  assert.equal(result.lines, lyric.lines)
  assert.equal(extractCredits(result), result)
  const removed = extractCredits(result, { removeSourceLines: true })
  assert.equal(removed.meta, result.meta)
  assert.deepEqual(removed.lines, [])
  assert.deepEqual(lyric, original)
})

test('consumes only readable unknown metadata when enabled and gives longer literal separators priority', () => {
  const lyric = makeLyric('正文')
  const unknowns = [
    { key: '备注', value: '保留' },
    { key: ' Guitar ', value: 'Ada|+Bo|Cy / Dee' },
    { key: 'Composer', value: ' | ' },
  ]
  lyric.meta = makeMeta({ unknowns })
  assert.equal(extractCredits(lyric), lyric)
  const result = extractCredits(lyric, { matchUnknowns: true, nameSeparators: ['|', '|+', ''] })

  assert.deepEqual(result.meta?.credits, [
    { raw: 'Guitar', role: CreditRole.PERFORMER, names: [{ text: 'Ada' }, { text: 'Bo' }, { text: 'Cy / Dee' }] },
  ])
  assert.deepEqual(result.meta?.unknowns, [unknowns[0], unknowns[2]])
  assert.equal(lyric.meta.unknowns.length, 3)
})

test('keeps a contributor name intact when splitting is disabled', () => {
  const result = extractCredits(makeLyric('Producer: A+B/C：D'), { nameSeparators: [] })
  assert.deepEqual(result.meta?.credits[0]?.names, [{ text: 'A+B/C：D' }])
})

test('removes a word-timed credit and its attachments, refreshing languages and falling back to line timing', () => {
  const source = makeEnrichedLineNormal({
    time: { start: 0, end: 600 },
    languages: ['zh'],
    content: makeEnrichedLineContentWords([
      makeEnrichedWordNormal({ text: '编', time: { start: 0, end: 100 } }),
      makeEnrichedWordNormal({ text: '曲：', time: { start: 100, end: 200 } }),
      makeEnrichedWordNormal({ text: '小李', time: { start: 200, end: 600 } }),
    ]),
    annotation: { translations: [{ text: 'Arranger' }], romans: [] },
    backgrounds: [makeEnrichedLineBackground({ time: { start: 0, end: 600 }, content: makeEnrichedLineContentText('伴唱') })],
  })
  const body = makeEnrichedLineNormal({ time: { start: 600 }, languages: ['en'], content: makeEnrichedLineContentText('Listen') })
  const lines = [source, body]
  const lyric = makeEnrichedLyric({
    status: EnrichedLyricStatus.VALID,
    timing: TimingLevel.WORD,
    lines,
    languageUsages: deriveEnrichedLanguageUsages(lines),
  })
  const original = structuredClone(lyric)
  const result = extractCredits(lyric, { removeSourceLines: true })

  assert.deepEqual(result.meta?.credits, [{ raw: '编曲', role: CreditRole.ARRANGER, names: [{ text: '小李' }] }])
  assert.deepEqual(result.lines, [body])
  assert.equal(result.lines[0], body)
  assert.deepEqual(result.languageUsages, [{ tag: 'en', lineCount: 1 }])
  assert.equal(result.timing, TimingLevel.LINE)
  assert.deepEqual(lyric, original)
})

test('keeps word timing when the only remaining words are in a background and ignores its credit-like text', () => {
  const time = { start: 100, end: 500 }
  const background = makeEnrichedLineBackground({
    time,
    content: makeEnrichedLineContentWords([makeEnrichedWordNormal({ text: '词：乙', time })]),
  })
  const body = makeEnrichedLineNormal({ time, content: makeEnrichedLineContentText('正文'), backgrounds: [background] })
  const lyric = makeEnrichedLyric({
    status: EnrichedLyricStatus.VALID,
    timing: TimingLevel.WORD,
    lines: [makeEnrichedLineNormal({ time: { start: 0, end: 100 }, content: makeEnrichedLineContentText('词：甲') }), body],
  })
  const result = extractCredits(lyric, { removeSourceLines: true })

  assert.equal(result.timing, TimingLevel.WORD)
  assert.deepEqual(result.meta?.credits, [{ raw: '词', role: CreditRole.LYRICIST, names: [{ text: '甲' }] }])
  assert.equal(result.lines[0], body)
})
