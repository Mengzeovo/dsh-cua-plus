import { createFormRunner, routes } from './task.mjs'

const text = { type: 'string' }
const choices = { type: 'array', items: text, minItems: 2, maxItems: 2 }
const extraFields = {
  type: 'array', minItems: 2, maxItems: 2,
  description: 'Two more distinct empty Edits, filled in order.',
  items: { type: 'object', additionalProperties: false, properties: { field: text, value: text }, required: ['field', 'value'] },
}

// Model selection belongs to the user; the host attests permission for this task.
export function installFastForm(ctx, bridge, bindCua) {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'cua-fast-form.lifetime')
  const run = createFormRunner({ bridge, bind: exec => bindCua(ctx, exec), models: () => ctx.get('fastModelRoute') })
  ctx.tools.register({
    name: 'cua_fast_form',
    description: 'Opt in once: non-sensitive, authorized independent WinForms window in background. Exact empty Edits, one Button, new Text receipt. Report verified directly (choices: zero-based); never replay handoff, cancellation or unknown.',
    parameters: { type: 'object', additionalProperties: false,
      properties: { enabled: { type: 'boolean' }, taskId: text, appHandle: text, windowId: text, field: text, value: text, extraFields,
        confirm: text, receipt: text, timeoutMs: { type: 'integer', minimum: 1000, maximum: 30000 },
        fieldChoices: choices, confirmChoices: choices,
        route: { type: 'string', enum: routes, description: 'Only for pairs: user-selected, task-approved Low. Omit for local only.' } },
      required: ['enabled', 'taskId', 'appHandle', 'windowId', 'field', 'value', 'confirm', 'receipt', 'timeoutMs'],
    },
    output: { schema: {}, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      if (lifetime.signal.aborted || !exec.agent || ctx.agents.get(exec.agent.id) !== exec.agent) {
        return { outcome: 'handoff', reason: 'AGENT_UNAVAILABLE', writes: 0, observations: 0, modelCalls: 0,
          decisions: [], verifiedSteps: 0, confirmation: 'not-started', guardDisarmed: false }
      }
      const signal = AbortSignal.any([lifetime.signal, exec.signal])
      // The host records termination against the original execution object, not a copy.
      const result = await run(args, { ...exec, signal, concludeTurn: () => exec.concludeTurn() })
      // No model work is distinct from an unavailable audit.
      result.decisions ??= result.modelCalls === 0 ? [] : null
      return result
    },
  })
}
