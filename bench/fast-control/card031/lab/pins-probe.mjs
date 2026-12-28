import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { guestFiles } from '../driver/guest.mjs'
import { DSH_ASAR_SHA256, DSH_VERSION } from './plan.mjs'

export function computeGuestPins({ root, side, read, guestFilesImpl = guestFiles }) {
  assert.ok(side === 'S' || side === 'P')
  const r = typeof read === 'function' ? read : p => readFileSync(p)
  const measured = guestFilesImpl(root, side, r)
  assert.equal(measured.dsh, DSH_VERSION)
  assert.equal(measured.files.asar, DSH_ASAR_SHA256, 'measured app.asar is not pinned 0.4.0-rc.1')
  return { dsh: measured.dsh, files: measured.files }
}

// CLI: run under Electron-as-Node (ELECTRON_RUN_AS_NODE=1) before host spawn so asar paths are readable.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [root, side] = process.argv.slice(2)
  assert.ok(root && (side === 'S' || side === 'P'))
  const original = createRequire(import.meta.url)('original-fs')
  const read = p => p.endsWith('app.asar') ? original.readFileSync(p) : readFileSync(p)
  const out = computeGuestPins({ root, side, read })
  process.stdout.write(JSON.stringify(out))
}
