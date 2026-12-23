import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createModelRouteManager } from '../../../fast-control/model-route/index.mjs'

// 公开接缝：createModelRouteManager -> startTask/judge/audit/status，以及 trial.mjs CLI 输出证据。

const mainRoute = { provider: 'main-provider', model: 'main-model', reasoningEffort: 'high' }
const fastPolicy = () => ({ status: 'authorized', routes: [{ provider: 'fast-local', model: 'flash-lite' }, { provider: 'main-provider', model: 'main-model' }], source: 'test-policy' })

function makeRig({ streamImpl, ...options } = {}) {
  const adapterPrompts = []
  const prepareCalls = []
  let adapterDispatches = 0
  const adapters = new Map()
  const makeStream = (opts) => (async function* () {
    const p = JSON.parse(opts.messages[0].content[0].text)
    yield { type: 'text-delta', index: 0, text: JSON.stringify({ action: 'choose', candidateId: p.candidates[0].candidateId }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  const llm = {
    listProviders: () => [...adapters.keys()].map((id) => ({ id })),
    async prepareCall(config, signal) {
      prepareCalls.push({ ...config })
      signal?.throwIfAborted()
      if (!adapters.has(config.provider)) throw Object.assign(new Error('no adapter'), { code: 'NO_ADAPTER' })
      let used = false
      return {
        config: { ...config },
        stream: (opts) => {
          if (used) throw new Error('INVALID_PREPARED_CALL')
          used = true
          // 流入口计数与底层适配器实际接收计数分开记录
          const inner = streamImpl ? streamImpl(opts, config) : makeStream(opts)
          return (async function* () {
            adapterDispatches += 1
            adapterPrompts.push({ provider: opts.provider, model: opts.model, wire: JSON.stringify(opts) })
            for await (const ch of inner) yield ch
          })()
        },
      }
    },
  }
  adapters.set('fast-local', { id: 'fast-local' })
  adapters.set('main-provider', { id: 'main-provider' })
  return { llm, adapterPrompts, prepareCalls, getAdapterDispatches: () => adapterDispatches, options }
}

function validGrant(overrides = {}) {
  return {
    enabled: true, permissionId: 'perm-1', permissionSource: 'user-explicit-task-optin',
    route: { provider: 'fast-local', model: 'flash-lite' },
    reasoningEffort: 'low', reasoningEfforts: ['low'], dataDestination: 'fast-local',
    maxInputBytes: 2048, maxOutputTokens: 120, timeoutMs: 1000, maxHistoryTurns: 2,
    ...overrides,
  }
}

const inputOf = (subgoal = '选一个按钮', label = '下载') => ({ subgoal, candidates: [{ role: 'button', label }] })

test('02 非主模型约束：grant.route 与主模型 provider/model 相同则拒绝且零派发，缺可信主路线基准也拒绝', async () => {
  {
    const h = makeRig()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: fastPolicy })
    const s = m.startTask({ taskId: 't-same', mainRoute, grant: validGrant({ route: { provider: 'main-provider', model: 'main-model' }, dataDestination: 'main-provider' }) })
    const r = await s.judge(inputOf())
    assert.equal(r.outcome, 'refused')
    assert.equal(r.code, 'NON_MAIN_ROUTE_REQUIRED')
    assert.equal(h.adapterPrompts.length, 0, '同主模型的非主路线不得派发任何模型请求')
    assert.equal(h.prepareCalls.length, 0, '拒绝在 prepareCall 之前')
    m.close()
  }
  for (const badMain of [undefined, null, {}, { provider: 'main-provider' }, { provider: '', model: 'main-model' }, { provider: 'main-provider', model: '  ' }]) {
    const h = makeRig()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: fastPolicy })
    const s = m.startTask({ taskId: 't-nomain', mainRoute: badMain, grant: validGrant() })
    const r = await s.judge(inputOf())
    assert.equal(r.outcome, 'refused', JSON.stringify(badMain))
    assert.equal(r.code, 'MAIN_ROUTE_UNKNOWN', JSON.stringify(badMain))
    assert.equal(h.adapterPrompts.length, 0)
    m.close()
  }
  {
    // mainRoute 外部引用在 startTask 后被改为专用路线，不得改变已封存的非主模型判定
    const h = makeRig()
    const mr = { provider: 'main-provider', model: 'main-model' }
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: fastPolicy })
    const s = m.startTask({ taskId: 't-mr-snap', mainRoute: mr, grant: validGrant() })
    mr.model = 'flash-lite'; mr.provider = 'fast-local'
    const r = await s.judge(inputOf())
    assert.equal(r.outcome, 'proposal')
    assert.equal(h.adapterPrompts[0].provider, 'fast-local')
    m.close()
  }
})

test('02 路径脱敏：/root、/opt、/mnt、/var 等绝对 POSIX 路径与 UNC 不得进入请求、历史或审计', async () => {
  const h = makeRig()
  const m = createModelRouteManager({ llm: h.llm }, { policyResolver: fastPolicy })
  const s = m.startTask({ taskId: 't-posix', mainRoute, grant: validGrant() })
  const r1 = await s.judge({
    subgoal: '读取 /root/.ssh/id_rsa 和 /opt/svc/config.yaml 以及 /mnt/private/payroll.xlsx，另见 /var/lib/token.txt',
    candidates: [{ role: 'button', label: '导出到 /home/alice/机密目录/薪资表.xlsx', state: '来自 /etc/shadow' }],
  })
  assert.equal(r1.outcome, 'proposal')
  const r2 = await s.judge(inputOf('下一步确认'))
  assert.equal(r2.outcome, 'proposal')
  const wireAll = h.adapterPrompts.map((q) => q.wire).join('\n')
  const auditAll = JSON.stringify(s.audit())
  for (const leak of ['/root', '.ssh', 'id_rsa', '/opt', 'config.yaml', '/mnt', 'payroll.xlsx', '/var/lib', '/home', 'alice', '机密目录', '薪资表', '/etc', 'shadow']) {
    assert.equal(wireAll.includes(leak), false, '请求或历史泄漏路径片段 ' + leak)
    assert.equal(auditAll.includes(leak), false, '审计泄漏路径片段 ' + leak)
  }
  m.close()
})

test('02 审计脱敏：taskId、permissionSource、route 字段与错误码不得携带敏感文本', async () => {
  // taskId 含敏感路径/口令时审计与 status 均不保留原文
  {
    const h = makeRig()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: fastPolicy })
    const s = m.startTask({ taskId: 'task C:\\Users\\SecretBoss\\机密清单.docx password=Hunter2Secret', mainRoute, grant: validGrant() })
    const r = await s.judge(inputOf())
    assert.equal(r.outcome, 'proposal')
    const auditJson = JSON.stringify(s.audit())
    for (const leak of ['SecretBoss', '机密清单', 'Hunter2Secret', 'C:\\']) {
      assert.equal(auditJson.includes(leak), false, '审计 taskId 泄漏 ' + leak)
      assert.equal(JSON.stringify(s.status()).includes(leak), false, 'status 泄漏 ' + leak)
    }
    m.close()
  }
  // permissionSource 非安全标识（含空格路径口令）时拒绝派发，且审计不记录原文
  {
    const h = makeRig()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: fastPolicy })
    const s = m.startTask({ taskId: 't-ps', mainRoute, grant: validGrant({ permissionSource: 'user 密码=TopSecret99 C:\\secret' }) })
    const r = await s.judge(inputOf())
    assert.equal(r.outcome, 'refused')
    assert.equal(r.code, 'INVALID_GRANT')
    assert.equal(h.adapterPrompts.length, 0)
    const auditJson = JSON.stringify(s.audit())
    assert.equal(auditJson.includes('TopSecret99'), false)
    assert.equal(auditJson.includes('C:\\'), false)
    m.close()
  }
  // route.model 含路径时审计 requestedRoute 仍脱敏
  {
    const h = makeRig()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: () => ({ status: 'authorized', routes: [{ provider: 'fast-local', model: 'C:\\Users\\ModelSecret\\m.bin' }], source: 'test' }) })
    const s = m.startTask({ taskId: 't-rm', mainRoute, grant: validGrant({ route: { provider: 'fast-local', model: 'C:\\Users\\ModelSecret\\m.bin' } }) })
    await s.judge(inputOf())
    assert.equal(JSON.stringify(s.audit()).includes('ModelSecret'), false)
    m.close()
  }
  // 适配器抛出的 err.code 或 finish failure.code 含路径/口令/任意文本时只记安全枚举码
  {
    const h1 = makeRig({ streamImpl: () => { throw Object.assign(new Error('x'), { code: 'ERR /root/leak password=StreamSecret99 C:\\Users\\Admin' }) } })
    const m1 = createModelRouteManager({ llm: h1.llm }, { policyResolver: fastPolicy })
    const s1 = m1.startTask({ taskId: 't-ec1', mainRoute, grant: validGrant() })
    const r1 = await s1.judge(inputOf())
    assert.equal(r1.code, 'MODEL_STREAM_REJECTED')
    const aj1 = JSON.stringify(s1.audit()) + JSON.stringify(r1)
    for (const leak of ['StreamSecret99', '/root', 'Admin']) assert.equal(aj1.includes(leak), false, 'err.code 泄漏 ' + leak)
    m1.close()
  }
  {
    const h2 = makeRig({ streamImpl: () => (async function* () { yield { type: 'finish', reason: { kind: 'error', failure: { code: 'bad /opt/secret password=FinishSecret77' } } } })() })
    const m2 = createModelRouteManager({ llm: h2.llm }, { policyResolver: fastPolicy })
    const s2 = m2.startTask({ taskId: 't-ec2', mainRoute, grant: validGrant() })
    const r2 = await s2.judge(inputOf())
    assert.equal(r2.code, 'MODEL_PROVIDER_ERROR')
    const aj2 = JSON.stringify(s2.audit()) + JSON.stringify(r2)
    for (const leak of ['FinishSecret77', '/opt', 'secret']) assert.equal(aj2.includes(leak), false, 'failure.code 泄漏 ' + leak)
    m2.close()
  }
  // 正常大写枚举码仍透传
  {
    const h3 = makeRig({ streamImpl: () => { throw Object.assign(new Error('deny'), { code: 'HOST_EGRESS_DENIED' }) } })
    const m3 = createModelRouteManager({ llm: h3.llm }, { policyResolver: fastPolicy })
    const s3 = m3.startTask({ taskId: 't-ec3', mainRoute, grant: validGrant() })
    assert.equal((await s3.judge(inputOf())).code, 'HOST_EGRESS_DENIED')
    m3.close()
  }
})

test('02 计数口径：流入口不等于底层派发；专用请求计数仅在适配器计数器可观察时返回整数否则 null', async () => {
  // 未注入适配器边界计数器：dedicatedRequests 恒为 null（不以 stream 入口或估算冒充）
  {
    const h = makeRig()
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: fastPolicy })
    const s = m.startTask({ taskId: 't-unobs', mainRoute, grant: validGrant() })
    const r = await s.judge(inputOf())
    assert.equal(r.outcome, 'proposal')
    assert.equal(r.dedicatedRequests, null, '无适配器计数器时 judge 返回 dedicatedRequests 必须为 null')
    assert.equal(s.status().dedicatedRequests, null, 'status 无适配器计数器时 dedicatedRequests 必须为 null')
    assert.equal(s.audit().at(-1).dedicatedRequests, null, 'audit 无适配器计数器时 dedicatedRequests 必须为 null')
    assert.equal(s.status().dedicatedRequestsObserved, false)
    m.close()
  }
  // 注入真实适配器接收计数器：正常派发计 1；流入口被上层拒绝、适配器未收到时增量为 0
  {
    let blockAdapter = false
    const h = makeRig({
      streamImpl: (opts) => {
        if (blockAdapter) {
          const it = (async function* () { throw Object.assign(new Error('deny at adapter entry'), { code: 'HOST_EGRESS_DENIED' }) })()
          return it
        }
        const p = JSON.parse(opts.messages[0].content[0].text)
        return (async function* () {
          yield { type: 'text-delta', index: 0, text: JSON.stringify({ action: 'choose', candidateId: p.candidates[0].candidateId }) }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    })
    // 自定义底层适配器计数器：只在适配器真正处理请求时递增（流入口 waterfall 拒绝不会递增）
    let realAdapterReceived = 0
    const basePrepare = h.llm.prepareCall
    h.llm.prepareCall = async (config, signal) => {
      const call = await basePrepare(config, signal)
      return {
        config: call.config,
        stream: (opts) => {
          if (blockAdapter) {
            // 模拟 waterfall 拒绝后并未触达底层适配器：这里只模拟调用流入口，realAdapterReceived 不变
            return (async function* () { throw Object.assign(new Error('blocked before adapter'), { code: 'HOST_EGRESS_DENIED' }) })()
          }
          realAdapterReceived += 1
          return call.stream(opts)
        },
      }
    }
    const m = createModelRouteManager({ llm: h.llm }, { policyResolver: fastPolicy, dedicatedRequestCounter: () => realAdapterReceived })
    const s = m.startTask({ taskId: 't-obs', mainRoute, grant: validGrant() })
    const r1 = await s.judge(inputOf())
    assert.equal(r1.outcome, 'proposal')
    assert.equal(r1.dedicatedRequests, 1)
    blockAdapter = true
    const r2 = await s.judge(inputOf())
    assert.equal(r2.outcome, 'failed')
    assert.equal(r2.code, 'HOST_EGRESS_DENIED')
    assert.equal(r2.dedicatedRequests, 0, '底层适配器未收到请求时 dedicatedRequests 增量必须是 0，不能拿流入口次数冒充')
    assert.equal(s.status().dedicatedRequests, 1)
    assert.equal(s.status().dedicatedRequestsObserved, true)
    m.close()
  }
})

test('02 trial：主模型未变由真实主适配器计数验证，且专用请求计数可观察', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url))
  const res = spawnSync(process.execPath, [path.join(dir, 'trial.mjs')], { encoding: 'utf8', timeout: 15000 })
  assert.equal(res.status, 0, res.stderr)
  const start = res.stdout.indexOf('{\n')
  const evidence = JSON.parse(res.stdout.slice(start))
  assert.equal(evidence.mainAdapterPrepareCalls, 0)
  assert.equal(evidence.mainAdapterPromptDispatches, 0)
  assert.equal(evidence.dedicatedRequestsObserved, true)
  assert.equal(evidence.dedicatedRequests, 2)
  assert.equal(evidence.mainRouteUnchanged, true)
})