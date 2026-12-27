// The route manager has already sanitized fields and assigned single-use candidate IDs.
export function compactPayload({ subgoal, priorDecisions, candidates }) {
  // Preserve order and text exactly. A previous choice refers only to its own subgoal.
  const memory = priorDecisions.length
    ? priorDecisions.map(item => [item.subgoal, item.choice])
    : undefined
  return JSON.stringify({ subgoal, priorDecisions: memory, candidates })
}
