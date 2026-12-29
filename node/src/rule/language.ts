const SCRIPT_GROUPS = [
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
  /\p{Script=Latin}/u,
  /\p{Script=Hangul}/u,
  /\p{Script=Cyrillic}/u,
  /\p{Script=Greek}/u,
  /\p{Script=Arabic}/u,
  /\p{Script=Hebrew}/u,
  /\p{Script=Devanagari}/u,
  /\p{Script=Thai}/u,
]

/**
 * Groups Han and kana together to keep Japanese labels intact.
 * A neutral character returns -1 so punctuation inside a label does not introduce a boundary.
 */
export const getScriptGroup = (character: string): number => {
  return SCRIPT_GROUPS.findIndex((pattern) => pattern.test(character))
}
