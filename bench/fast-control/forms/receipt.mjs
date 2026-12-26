// Recorded contract: arm, then one request binding, final write check and self-dispatch per write.
export function snapshot(lease, methods) {
  const events = [{ kind: 'arm', windowId: lease.windowId }]
  for (const method of methods) {
    for (const kind of ['request-bound', 'write-check', 'self-dispatch']) {
      events.push({ windowId: lease.windowId, actorKind: 'task-self', kind, detail: 'before-' + method })
    }
  }
  return { ...lease, events }
}
