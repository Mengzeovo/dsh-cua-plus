// 最小无权限试用入口：默认普通 node 离线运行（不读 app.asar、不联网、不碰桌面/profile）；
// 加 --host 时在 ELECTRON_RUN_AS_NODE 隔离子进程里加载真实 DSH 0.3.0-rc.4 Host。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createModelRouteManager } from '../../../fast-control/model-route/index.mjs'

const benchDir = path.dirname(fileURLToPath(import.meta.url))
const worktree = path.resolve(benchDir, '..', '..', '..')
const withHost = process.argv.includes('--host')

function runLocalTrial() {
  const secret = 'sk-trial-secret-999888777'
  const promptRequests = []
  const adapterStats = {
    'offline-trial': { prepareCalls: 0, promptDispatches: 0 },
    'main-route': { prepareCalls: 0, promptDispatches: 0 },
  }
  let allowed = [{ provider: 'offline-trial', model: 'trial-flash' }]
  const llm = {
    listProviders: () => [{ id: 'offline-trial', name: '离线试用测试适配器' }],
    async prepareCall(config, signal) {
      signal?.throwIfAborted()
      const stats = adapterStats[config.provider]
      if (stats) stats.prepareCalls += 1
      let dispatched = false
      return {
        config: { ...config },
        stream: (options) => {
          if (dispatched) throw Object.assign(new Error('reuse'), { code: 'INVALID_PREPARED_CALL' })
          dispatched = true
          if (stats) stats.promptDispatches += 1
          promptRequests.push({ provider: options.provider, model: options.model, hasTools: options.tools !== undefined, text: options.messages[0].content[0].text })
          const p = JSON.parse(options.messages[0].content[0].text)
          return (async function* () {
            yield { type: 'text-delta', index: 0, text: JSON.stringify({ action: 'choose', candidateId: p.candidates[0].candidateId }) }
            yield { type: 'finish', reason: { kind: 'stop' } }
          }
)()
        },
      }
    },
  }
  const manager = createModelRouteManager({ llm }, { policyResolver: () => allowed === undefined ? { status: 'disabled' } : ({ status: 'authorized', routes: allowed, source: 'trial-policy' }) , dedicatedRequestCounter: () => adapterStats['offline-trial'].promptDispatches })
  const grant = {
    enabled: true, permissionSource: 'user-explicit-task-optin',
    route: { provider: 'offline-trial', model: 'trial-flash' },
    reasoningEffort: 'low', reasoningEfforts: ['low'], dataDestination: 'offline-trial',
    maxInputBytes: 2048, maxOutputTokens: 80, timeoutMs: 1000, maxHistoryTurns: 2,
  }
  const mainRoute = { provider: 'main-route', model: 'main-conversation-model' }
  return (async () => {
    const s = manager.startTask({ taskId: 'trial-task', mainRoute, grant })
    const r1 = await s.judge({ subgoal: '选择下载，敏感令牌 ' + secret, candidates: [{ role: 'button', label: '下载 A' }, { role: 'button', label: '取消' }] })
    const r2 = await s.judge({ subgoal: '继续确认', candidates: [{ role: 'button', label: '确认下载' }] })
    assert.equal(r1.outcome, 'proposal'); assert.equal(r2.outcome, 'proposal')
    s.revoke()
    const r3 = await s.judge({ subgoal: '撤销后第三次', candidates: [{ role: 'button', label: '越权按钮' }] })
    assert.equal(r3.outcome, 'refused'); assert.equal(r3.code, 'GRANT_REVOKED')
    assert.equal(promptRequests.length, 2, '撤销后零新增模型请求')

    const sOff = manager.startTask({ taskId: 'trial-off', mainRoute, grant: { ...grant, enabled: false } })
    const rOff = await sOff.judge({ subgoal: '关闭路径', candidates: [{ role: 'button', label: '按钮' }] })
    assert.equal(rOff.code, 'FAST_ROUTE_DISABLED'); assert.equal(promptRequests.length, 2)
    allowed = undefined
    const sPol = manager.startTask({ taskId: 'trial-pol', mainRoute, grant })
    const rPol = await sPol.judge({ subgoal: '策略关闭路径', candidates: [{ role: 'button', label: '按钮' }] })
    assert.equal(rPol.code, 'HOST_POLICY_DISABLED'); assert.equal(promptRequests.length, 2)

    const wireAll = JSON.stringify(promptRequests)
    const auditAll = JSON.stringify(s.audit())
    const mainStats = adapterStats[mainRoute.provider]
    const dedicatedStats = adapterStats[grant.route.provider]
    const sStatus = s.status()
    assert.equal(sStatus.dedicatedRequestsObserved, true)
    assert.equal(sStatus.dedicatedRequests, 2, '专用请求计数须来自离线适配器实际接收次数')
    assert.equal(s.audit().at(-1).dedicatedRequests, 0, '撤销后拒绝判断底层适配器零新增请求')
    assert.ok(!wireAll.includes(secret), '模型边界收到合成密钥标记')
    assert.ok(!auditAll.includes(secret), '审计包含合成密钥标记')
    assert.ok(promptRequests.every((q) => !q.hasTools), '请求不得携带工具')
    manager.close()
    return {
      mode: 'offline-contract-trial', dshHostRuntime: false, realModelTested: false, offlineAdapterOnly: true,
      twoJudgmentsSameRoute: r1.route.provider === r2.route.provider && r1.route.model === r2.route.model,
      revocationsBlockedZeroDispatch: r3.code === 'GRANT_REVOKED' && promptRequests.length === 2,
      disabledAndPolicyBlocked: rOff.code === 'FAST_ROUTE_DISABLED' && rPol.code === 'HOST_POLICY_DISABLED',
      secretAbsentOnWireAndAudit: true,
      // 由真实主适配器计数验证：主模型适配器 prepare 与底层 prompt 派发均为 0，且主路线配置对象未变
      mainRouteUnchanged: mainStats.prepareCalls === 0 && mainStats.promptDispatches === 0 && mainRoute.provider === 'main-route' && mainRoute.model === 'main-conversation-model',
      mainAdapterPrepareCalls: mainStats.prepareCalls,
      mainAdapterPromptDispatches: mainStats.promptDispatches,
      dedicatedRequestsObserved: sStatus.dedicatedRequestsObserved,
      dedicatedRequests: sStatus.dedicatedRequests,
      dedicatedStreamAttempts: s.audit().reduce((n, e) => n + (e.streamAttempts ?? 0), 0),
      redactedAudit: s.audit(),
    }
  })()
}

function runHostTrial() {
  const electronExe = process.env.DSH_ELECTRON_EXECUTABLE || process.env.DSH_NODE_EXECUTABLE
  const dshInstall = process.env.DSH_INSTALL_DIR
  if (!electronExe || !dshInstall) throw new Error('缺少 DSH_NODE_EXECUTABLE 或 DSH_INSTALL_DIR 环境锚点，拒绝用无关 node 或猜测安装目录代替')
  const child = spawnSync(electronExe, ['--expose-internals', path.join(benchDir, 'isolated-host-worker.mjs')], {
    cwd: worktree, encoding: 'utf8', timeout: 30000, windowsHide: true,
    env: {
      ...process.env, ELECTRON_RUN_AS_NODE: '1', T02_DSH_INSTALL_DIR: dshInstall,
      T02_PLUGIN_URL: pathToFileURL(path.join(worktree, 'fast-control', 'model-route', 'plugin.mjs')).href,
    },
  })
  if (child.status !== 0) throw new Error('隔离宿主试用失败: ' + child.stderr + '\n' + child.stdout)
  const line = child.stdout.split(/\r?\n/).find((l) => l.startsWith('T02_EVIDENCE='))
  const ev = JSON.parse(line.slice('T02_EVIDENCE='.length))
  assert.equal(ev.ok, true)
  return ev
}

if (withHost) {
  let ev
  try { ev = runHostTrial() } catch (err) {
    process.stderr.write('试用拒绝：' + (err && err.message ? err.message : String(err)) + '\n')
    process.exit(2)
  }
  process.stdout.write([
    '受限模型路线无权限试用（--host 隔离真实宿主模式）',
    `隔离宿主运行：通过（DSH 版本：${ev.dshVersion}，Node ${ev.nodeVersion}）`,
    `宿主内断言检查点：${ev.checksPassed} 项通过；桌面/工具服务挂载：${ev.desktopServicesPresent ? '有' : '无'}；主会话模型派发：${ev.mainRoutePromptDispatches} 次`,
    '真实获准模型已验证：否（使用离线 LlmAdapter 测试替身，不能放行工单 04）',
    JSON.stringify(ev, null, 2),
  ].join('\n') + '\n')
} else {
  const result = await runLocalTrial()
  process.stdout.write([
    '受限模型路线无权限试用（默认离线契约测试模式，无网络/桌面/外部依赖）',
    `同一非主模型路线连续两次判断：${result.twoJudgmentsSameRoute ? '通过' : '未通过'}；撤销后零派发：${result.revocationsBlockedZeroDispatch ? '通过' : '未通过'}；关闭与宿主策略拦截：${result.disabledAndPolicyBlocked ? '通过' : '未通过'}`,
    `敏感标记未进入请求或审计：${result.secretAbsentOnWireAndAudit ? '通过' : '未通过'}；主会话模型不变（主适配 prepare ${result.mainAdapterPrepareCalls}/派发 ${result.mainAdapterPromptDispatches}）：${result.mainRouteUnchanged ? '通过' : '未通过'}；专用底层派发计数：${result.dedicatedRequests}`,
    '真实获准模型已验证：否（需另行模型费用与联网授权，且离线测试适配器不计入）',
    JSON.stringify(result, null, 2),
  ].join('\n') + '\n')
}