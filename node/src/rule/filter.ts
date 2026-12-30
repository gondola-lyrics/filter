import { toRuleMatchKey } from './normalize'

import enRules from '@rule/filters/en.json'
import zhHansRules from '@rule/filters/zh-hans.json'

interface NonLyricGroup {
  category: string
  match: 'whole' | 'contains'
  words: readonly string[]
}

const groups = [zhHansRules, enRules].flatMap((ruleSet) => {
  return ruleSet.groups.map(({ category, match, words }): NonLyricGroup => {
    if (match !== 'whole' && match !== 'contains') {
      throw new TypeError('Unsupported filter match: ' + match)
    }
    return { category, match, words: words.map(toRuleMatchKey) }
  })
})

const categoryNames = groups.map((group) => {
  return group.category
})

/**
 * Lists the available categories in the order they first appear in the bundled rules.
 */
export const NON_LYRIC_CATEGORIES: readonly string[] = [...new Set(categoryNames)]

/**
 * Keeps rule priority independent of the order in which the caller selects categories.
 */
export const selectNonLyricGroups = (categories?: readonly string[]): readonly NonLyricGroup[] => {
  if (!categories) {
    return groups
  }
  return groups.filter((group) => categories.includes(group.category))
}

/**
 * Returns the first matching category, treating whole-line labels such as "Cover" separately from notices.
 */
export const matchNonLyricCategory = (text: string, selected: readonly NonLyricGroup[]): string | undefined => {
  const key = toRuleMatchKey(text)
  if (!key) {
    return undefined
  }
  for (const group of selected) {
    const matches = group.match === 'whole' ? group.words.includes(key) : group.words.some((word) => key.includes(word))
    if (matches) {
      return group.category
    }
  }
  return undefined
}
