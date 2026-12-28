import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

// Exact captionKey call counter via module load hook. Avoids counting unrelated .normalize() calls.
export const captionCounter = { captionKeyCalls: 0, normChars: 0 }
globalThis.__rt031CaptionCounter = captionCounter
const anchor = "export const captionKey = text => text.normalize('NFKC').replace(/\\p{Cf}/gu, '').trim()"
const wrapped = "export const captionKey = text => { globalThis.__rt031CaptionCounter.captionKeyCalls++; globalThis.__rt031CaptionCounter.normChars += text.length; return text.normalize('NFKC').replace(/\\p{Cf}/gu, '').trim() }"

export const captionHook = registerHooks({
  load(url, context, next) {
    const loaded = next(url, context)
    if (!url.endsWith('/fast-control/forms/safety.mjs')) return loaded
    const source = Buffer.from(loaded.source).toString('utf8')
    assert.equal(source.split(anchor).length, 2, 'captionKey anchor must appear exactly once')
    return { ...loaded, source: source.replace(anchor, () => wrapped) }
  },
})