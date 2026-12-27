import { captionKey, unsafeCaption } from '../forms/safety.mjs'

function validField({ field, value }) {
  return typeof field === 'string' && /^[\p{L}0-9 _-]{1,40}$/u.test(field) && field.trim() === field && !unsafeCaption(field) &&
    typeof value === 'string' && /^[\p{L}0-9 _.-]{1,96}$/u.test(value) && !!value.trim() && !unsafeCaption(value)
}

export function planFields(task) {
  if (!task || !validField(task)) return null
  const { field, value, extraFields } = task
  const steps = [{ field, value }]
  if (!Object.hasOwn(task, 'extraFields')) return steps
  if (!Array.isArray(extraFields) || extraFields.length !== 2 ||
    !Object.hasOwn(extraFields, 0) || !Object.hasOwn(extraFields, 1) || Object.keys(extraFields).length !== 2) return null

  // A semantic choice may bind either first-field label. Reserve both, but keep exact names for execution.
  const reserved = new Set([captionKey(field)])
  if (task.fieldChoices !== undefined) {
    if (!Array.isArray(task.fieldChoices) || task.fieldChoices.length !== 2) return null
    for (const name of task.fieldChoices) {
      if (typeof name !== 'string') return null
      reserved.add(captionKey(name))
    }
  }
  for (const entry of extraFields) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || Object.keys(entry).length !== 2 ||
      !Object.hasOwn(entry, 'field') || !Object.hasOwn(entry, 'value') || !validField(entry)) return null
    const key = captionKey(entry.field)
    if (reserved.has(key)) return null
    reserved.add(key)
    steps.push({ field: entry.field, value: entry.value })
  }
  return steps
}
