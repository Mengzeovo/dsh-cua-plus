import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { checkV030GitFacts, scenario, v030ExtraSources } from './scenarios.mjs'
const INT_PLUS = '7cfea443047494e2ab0e01fdce6f4de2e0fa2782'
const V022_PLUS = 'e417c971cffff76ce776121b6bb4977cb0375591'

const validGit = {
  branch: 'v030/lab-unattended',
  revision: 'd'.repeat(40),
  integrationHead: INT_PLUS,
  isAncestor: true,
  clean: true,
}

test('v030 发起前 Git 事实守卫：干净、含集成分支祖先、在审/集成分支、40 位修订', () => {
  assert.doesNotThrow(() => checkV030GitFacts(validGit))
  assert.doesNotThrow(() => checkV030GitFacts({ ...validGit, branch: 'integration/v030-fast-control' }))
  for (const bad of [
    { clean: false }, { isAncestor: false }, { branch: 'main' }, { branch: 'fix/v022-rc4-com' },
    { branch: 'HEAD' }, { revision: 'HEAD' }, { revision: 'abc' }, { integrationHead: '7cfea44' },
    { integrationHead: 'e'.repeat(40), isAncestor: false },
  ]) assert.throws(() => checkV030GitFacts({ ...validGit, ...bad }))
})

test('v030 表单复用既有 native 场景零额外源文件；T1 仅打包封闭靶子与场景文件', () => {
  assert.deepEqual(v030ExtraSources(scenario('v030-form-v022')), [])
  assert.deepEqual(v030ExtraSources(scenario('v030-form-integration')), [])
  assert.deepEqual(v030ExtraSources(scenario('v030-t1-v022')), [
    'bench/fast-control/interference/Fixture03.cs',
    'bench/fast-control/interference/lab-unattended/t1-guard.mjs',
    'bench/fast-control/interference/lab-unattended/t1-scene.mjs',
  ])
  assert.throws(() => v030ExtraSources(scenario('builtin-native')))
  assert.throws(() => v030ExtraSources({ ...scenario('v030-form-v022'), labKind: 'other' }))
  assert.equal(V022_PLUS, scenario('v030-form-v022').backendRevision)
})

test('verify.mjs 与 guest.mjs 已接入 v030 分支/证据/修订核对与 T1 路由，旧入口参数不变', () => {
  const verify = readFileSync(new URL('./verify.mjs', import.meta.url), 'utf8')
  const guest = readFileSync(new URL('./guest.mjs', import.meta.url), 'utf8')
  assert.ok(verify.includes("assert.equal(process.argv.length, 3"), '入口仍只收一个模式名')
  assert.match(verify, /mode\.v030\s*\?\s*v030EvidenceDir\(main,\s*mode,\s*id\)/)
  assert.match(verify, /checkV030GitFacts\(/)
  assert.match(verify, /v030ExtraSources\(mode\)/)
  assert.match(verify, /report\.build\.backendRevision\s*,\s*mode\.backendRevision/)
  assert.ok(verify.includes('checkNative(g.native, id)'), '表单仍复核 native 结果')
  for (const file of ['verify.mjs', 'guest.mjs', 'scenarios.mjs']) {
    const p = fileURLToPath(new URL('./' + file, import.meta.url))
    assert.equal(spawnSync(process.execPath, ['--check', p], { encoding: 'utf8' }).status, 0, file + ' syntax check')
  }
  assert.ok(guest.includes("(await import('./native.mjs')).smoke"), '非 T1 v030 模式在 guest 仍走默认 native.mjs')
})
