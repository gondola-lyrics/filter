import { test } from 'node:test'
import {
  CreditRole,
  EnrichedLyricStatus,
  TimingLevel,
  deriveEnrichedLanguageUsages,
  makeEnrichedLineBackground,
  makeEnrichedLineContentText,
  makeEnrichedLineContentWords,
  makeEnrichedLineInstrumental,
  makeEnrichedLineNormal,
  makeEnrichedLyric,
  makeEnrichedWordNormal,
  makeEnrichedWordSpace,
  makeMeta,
} from '@gondola-lyrics/model'

import { NON_LYRIC_CATEGORIES, extractCredits, filterLines } from '@root/index'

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

test('filters whole labels and embedded notices only in selected categories', () => {
  const lyric = makeLyric(
    'DiscoVer',
    ' C O V E R ',
    '本曲仅供　学习',
    '© All\u0085Rights RESERVED.',
    '发行公司：甲',
    'Recording Studio: B',
    'Test Studio',
  )
  const [song, cover, disclaimer, copyright, label, studio, ending] = lyric.lines

  assert.equal(filterLines(lyric, { categories: [] }), lyric)
  assert.equal(filterLines(lyric, { categories: ['unknown'] }), lyric)
  assert.deepEqual(filterLines(lyric, { categories: ['copyright', 'studio'] }).lines, [song, cover, disclaimer, label, ending])
  assert.deepEqual(filterLines(lyric, { categories: ['adaptation'] }).lines, [song, disclaimer, copyright, label, studio, ending])
  const result = filterLines(lyric)
  assert.deepEqual(result.lines, [song, ending])
  assert.deepEqual(filterLines(lyric, { categories: NON_LYRIC_CATEGORIES }), result)
  assert.equal(filterLines(result), result)
})

test('matches explicit song information only on the first non-empty normal line, in either order', () => {
  const musicInfo = { titles: ['Café Song'], artists: ['A Band'] }
  for (const header of ['Cafe\u0301  Song (Live) - A BAND / Guest', 'Guest / A  Band - Café Song']) {
    const lyric = makeLyric('  ', header, '版权所有', 'Café Song - A Band')
    lyric.meta = makeMeta({ titles: [{ text: 'Café Song' }], artists: [{ text: 'A Band' }] })
    const [blank, , notice, repeated] = lyric.lines
    assert.equal(filterLines(lyric, { categories: [] }), lyric)
    assert.equal(filterLines(lyric, { categories: [], musicInfo: { titles: musicInfo.titles } }), lyric)
    const result = filterLines(lyric, { categories: [], musicInfo })
    assert.deepEqual(result.lines, [blank, notice, repeated])
    assert.equal(result.meta, lyric.meta)
  }
})

test('requires a single literal separator and keeps the original header position during category filtering', () => {
  const musicInfo = { titles: ['Title'], artists: ['Artist'] }
  for (const text of ['Title-Artist', 'Title - Guest - Artist', 'Title Artist - Guest', 'Title - Guest']) {
    const lyric = makeLyric(text, 'Title - Artist')
    assert.equal(filterLines(lyric, { musicInfo }), lyric)
  }
  const lyric = makeLyric('版权所有', 'Title - Artist')
  assert.deepEqual(filterLines(lyric, { musicInfo }).lines, [lyric.lines[1]])
})

test('removes a word-timed header and its attachments without changing the remaining line or instrumental interval', () => {
  const intro = makeEnrichedLineInstrumental({ time: { start: 0, end: 100 } })
  const time = { start: 100, end: 300 }
  const header = makeEnrichedLineNormal({
    time,
    languages: ['zh'],
    content: makeEnrichedLineContentWords([
      makeEnrichedWordNormal({ text: '歌名', time: { start: 100, end: 180 } }),
      makeEnrichedWordSpace({ text: ' ' }),
      makeEnrichedWordNormal({ text: '-', time: { start: 180, end: 200 } }),
      makeEnrichedWordSpace({ text: ' ' }),
      makeEnrichedWordNormal({ text: '歌手', time: { start: 200, end: 300 } }),
    ]),
    annotation: { translations: [{ text: 'Title' }], romans: [] },
    backgrounds: [makeEnrichedLineBackground({ time, content: makeEnrichedLineContentText('伴唱') })],
  })
  const body = makeEnrichedLineNormal({
    time: { start: 300 },
    languages: ['en'],
    content: makeEnrichedLineContentText('Stay'),
    annotation: { translations: [{ text: '版权所有' }], romans: [] },
  })
  const lines = [intro, header, body]
  const lyric = makeEnrichedLyric({
    status: EnrichedLyricStatus.VALID,
    timing: TimingLevel.WORD,
    lines,
    languageUsages: deriveEnrichedLanguageUsages(lines),
  })
  const original = structuredClone(lyric)
  const result = filterLines(lyric, { musicInfo: { titles: ['歌名'], artists: ['歌手'] } })

  assert.deepEqual(result.lines, [intro, body])
  assert.equal(result.lines[1], body)
  assert.deepEqual(result.languageUsages, [{ tag: 'en', lineCount: 1 }])
  assert.equal(result.timing, TimingLevel.LINE)
  assert.deepEqual(lyric, original)
})

test('preserves previously extracted credits when their source lines also match studio rules', () => {
  const lyric = extractCredits(makeLyric('录音室经理：张三', '混音师：李四@Test Studio', '正文'))
  const result = filterLines(lyric, { categories: ['studio'] })

  assert.deepEqual(result.lines, lyric.lines.slice(1))
  assert.equal(result.meta, lyric.meta)
  assert.deepEqual(result.meta?.credits[0], { raw: '录音室经理', role: CreditRole.OTHER, names: [{ text: '张三' }] })
})
