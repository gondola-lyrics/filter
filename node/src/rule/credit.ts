import { CreditRole } from '@gondola-lyrics/model'

import { findRuleMatchCuts, toRuleMatchKey } from './normalize'

import enRules from '@rule/credits/en.json'
import zhHansRules from '@rule/credits/zh-hans.json'

const CREDIT_ROLES = new Map<string, CreditRole>([
  ['OTHER', CreditRole.OTHER],
  ['LYRICIST', CreditRole.LYRICIST],
  ['COMPOSER', CreditRole.COMPOSER],
  ['ARRANGER', CreditRole.ARRANGER],
  ['PRODUCER', CreditRole.PRODUCER],
  ['PERFORMER', CreditRole.PERFORMER],
  ['MIXER', CreditRole.MIXING_ENGINEER],
  ['MASTERING', CreditRole.MASTERING_ENGINEER],
])

interface CreditRule {
  roles: readonly CreditRole[]
  roleKey: string
  vocal: boolean
}

const creditRules = new Map<string, CreditRule>()
let maxRuleLength = 0

for (const ruleSet of [zhHansRules, enRules]) {
  for (const group of ruleSet.groups) {
    const roles = group.roles.map((name) => {
      const role = CREDIT_ROLES.get(name)
      if (role === undefined) {
        throw new TypeError('Unsupported credit role: ' + name)
      }
      return role
    })
    // Instrument credits also use PERFORMER but cannot introduce a sung part.
    const vocal = group.kind === 'role' && roles.length === 1 && roles[0] === CreditRole.PERFORMER
    const rule = { roles, roleKey: [...roles].sort().join(','), vocal }
    for (const word of group.words) {
      const key = toRuleMatchKey(word)
      if (!creditRules.has(key)) {
        creditRules.set(key, rule)
        maxRuleLength = Math.max(maxRuleLength, key.length)
      }
    }
  }
}

interface CreditMatch {
  rule: CreditRule
  count: number
}

/**
 * Prefers a complete alias, then accepts adjacent aliases only if they agree on every role.
 * Equally short interpretations with different roles leave the label unmatched.
 */
export const matchCreditLabel = (label: string): CreditRule | undefined => {
  const key = toRuleMatchKey(label)
  const exact = creditRules.get(key)
  if (exact) {
    return exact
  }
  const cuts = findRuleMatchCuts(label)
  if (!cuts) {
    return undefined
  }

  // Each suffix keeps the shortest complete match for each role set, so a partial alias cannot consume a line.
  const last = cuts.length - 1
  const matches = Array.from({ length: last }, () => {
    return new Map<string, CreditMatch>()
  })
  for (let from = last - 1; from >= 0; from -= 1) {
    const current = matches[from]!
    for (let to = from + 1; to <= last; to += 1) {
      if (cuts[to]! - cuts[from]! > maxRuleLength) {
        break
      }
      const rule = creditRules.get(key.slice(cuts[from]!, cuts[to]!))
      if (!rule) {
        continue
      }
      const remaining = to === last ? 0 : matches[to]!.get(rule.roleKey)?.count
      if (remaining === undefined) {
        continue
      }
      const count = remaining + 1
      const previous = current.get(rule.roleKey)
      // On a tie, preserve the role order of the longer initial alias.
      if (!previous || count <= previous.count) {
        current.set(rule.roleKey, { rule, count })
      }
    }
  }

  let bestCount = Infinity
  let best: CreditRule | undefined
  for (const match of matches[0]!.values()) {
    if (match.count < bestCount) {
      bestCount = match.count
      best = match.rule
    } else if (match.count === bestCount) {
      best = undefined
    }
  }
  return best
}
