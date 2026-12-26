import { createFormRunner, routes } from './task.mjs'

const text = { type: 'string' }
const choices = { type: 'array', items: text, minItems: 2, maxItems: 2 }

// A single logical task. Only a trusted host service can attest model admission.
export function installFastForm(ctx, bridge, bindCua) {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'cua-fast-form.lifetime')
  const run = createFormRunner({ bridge, bind: exec => bindCua(ctx, exec), models: () => ctx.get('fastModelRoute') })
  ctx.tools.register({
    name: 'cua_fast_form',
    description: 'Opt in once for a non-sensitive background WinForms form in an already authorized independent window. Exact Edit and Button names, initially empty field, expected new Text receipt. Never retry a handoff or unknown. Optional two-label choices require prior host admission for a Low route.',
    parameters: { type: 'object', additionalProperties: false,
      properties: { enabled: { type: 'boolean' }, taskId: text, appHandle: text, windowId: text, field: text, value: text,
        confirm: text, receipt: text, timeoutMs: { type: 'integer', minimum: 1000, maximum: 30000 },
        fieldChoices: choices, confirmChoices: choices, route: { type: 'string', enum: routes } },
      required: ['enabled', 'taskId', 'appHandle', 'windowId', 'field', 'value', 'confirm', 'receipt', 'timeoutMs'],
    },
    output: { schema: {}, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    async execute(args, exec) {
      if (lifetime.signal.aborted || !exec.agent || ctx.agents.get(exec.agent.id) !== exec.agent) {
        return { outcome: 'handoff', reason: 'AGENT_UNAVAILABLE', writes: 0, observations: 0, modelCalls: 0 }
      }
      const signal = AbortSignal.any([lifetime.signal, exec.signal])
      return run(args, { ...exec, signal })
    },
  })
}
