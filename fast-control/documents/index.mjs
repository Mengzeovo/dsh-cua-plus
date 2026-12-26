// Only the host can supply top-level window identities. Distinct IDs are not proof
// of safe background navigation or download; no such provider is admitted yet.
export function checkDocumentTask(input) {
  const valid = input && ['D0', 'D1'].includes(input.kind) &&
    Object.keys(input).every(key => ['kind', 'windowA', 'windowB'].includes(key))
  let reason
  if (!valid) reason = 'INVALID_DOCUMENT_TASK'
  else if (![input.windowA, input.windowB].every(id => typeof id === 'string' && id.trim())) {
    reason = 'WINDOW_IDENTITY_UNKNOWN'
  } else if (input.windowA === input.windowB) reason = 'SAME_WINDOW'
  else reason = 'BROWSER_BACKGROUND_UNSUPPORTED'
  return {
    kind: valid ? input.kind : null, supported: false, reason,
    documents: [1, 2, 3].map(position => ({
      position, status: 'not-started', observations: 0, returnedBytes: 0,
    })),
  }
}
