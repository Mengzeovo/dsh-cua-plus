import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

const frozen = '06fb98957b03298ee5f56950761c60ef58500829710d155edc8f1107f318262e'

export function readPinned(path, digest) {
  const bytes = readFileSync(path)
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('file digest mismatch')
  return JSON.parse(bytes.toString('utf8'))
}

export function readDeck({ questionsPath, fixture, mode = 'fixture' }) {
  if (!['fixture', 'managed'].includes(mode) || (fixture && mode !== 'fixture')) {
    throw new Error('custom fixtures are offline only')
  }
  const questionsSHA256 = fixture?.questionsSHA256 ?? frozen
  const questions = readPinned(questionsPath, questionsSHA256)
  if (questions.length !== 12 || new Set(questions.map(q => q.id)).size !== 12 ||
      questions.some(q => !q.id || q.input.candidates.length !== 2)) {
    throw new Error('expected twelve unique two-candidate questions')
  }
  return { questionsSHA256, questions }
}

export const lanes = Object.freeze(['main', 'kimi'])
export const deadlineMs = 60_000

export function schedule(questions, enabled) {
  if (!Array.isArray(enabled) || !enabled.length || new Set(enabled).size !== enabled.length ||
      enabled.some(lane => !lanes.includes(lane))) throw new Error('invalid enabled lanes')
  return questions.flatMap(({ id, input }, i) => {
    const order = i % 2 ? [...lanes].reverse() : lanes
    return order.filter(lane => enabled.includes(lane)).map(lane => ({ id, lane, input }))
  })
}
