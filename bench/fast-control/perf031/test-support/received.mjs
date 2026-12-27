// Public receiver output captured in the same shape as forms-host/fixture.mjs (all values synthetic).
export function delivered({ args, variant }, index = 0) {
  const aux = args.confirmChoices ? 2 : args.fieldChoices ? 1 : 0
  const writes = [{ field: aux ? '文号' : '编号', value: args.value }, ...args.extraFields]
  const fields = Object.fromEntries(writes.map(e => [e.field, e.value]))
  if (aux) fields.名称 = ''
  const observed = { method: 'getState', outputBytes: 20 }
  const calls = [observed, observed, ...writes.flatMap(() => [{ method: 'setValue' }, observed]), { method: 'invoke' }, observed]
  for (let i = 0; i < aux; i++) calls.splice(2, 0, observed)
  return {
    wallMs: (variant === 'steps' ? 2 : 1) * (Math.floor(index / 2) + 1), outerCalls: 1, isError: false, inputBytes: 81, outputBytes: 98,
    calls, attempted: calls, bridge: { arm: 1, status: 9 + 2 * aux, disarm: 1, cancel: 0 },
    result: { outcome: 'verified', verifiedSteps: 4, reason: 'OK', confirmation: 'verified', guardDisarmed: true,
      observations: 6 + aux, writes: 4, modelCalls: aux },
    received: { writes, fields, confirmations: [aux === 2 ? 'Confirm' : '确认'], atConfirmation: [{ ...fields }], initialReceipt: null, receipt: args.receipt },
    modelRequests: aux, modelSessions: aux ? 1 : 0,
    judgments: Array.from({ length: aux }, (_, i) => ({ inputBytes: 64, outputBytes: 32, payloadBytes: 48, priorDecisions: i })),
  }
}
