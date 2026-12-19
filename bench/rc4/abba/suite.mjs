import assert from 'node:assert/strict'
import { matrixOperations } from '../../harness/matrix.mjs'
import { plan } from './plan.mjs'

// Suite names matter: several nested tests have identical leaf titles.
function titles(id) {
  const [n, , key, mode] = id.split('-')
  switch (n) {
    case '01': return key === '1' ? ['1 个字段', 'setValue 填一个字段后，网页收到这个值'] :
      [`50 个字段 · ${mode}`, `${mode} 填 50 个字段：全部到达，并记录每个操作的耗时`]
    case '02': return [`${key} 行列表`, '找到倒数第 10 行并按下：网页收到这次点击']
    case '03': return [`按钮在 ${key} 毫秒后出现 · ${mode}`, `${mode} 读法：每轮按钮出现后都被按下，记录反应延迟`]
    case '04': return [`能力矩阵 · ${id.slice(10)}`, '逐项操作并记录是否生效']
    case '05': return ['用户同时在用电脑', `每 ${mode} 毫秒一次鼠标微动：后台 setValue 不受影响，记录打字的成功率和等待时间`]
    case '06': return [`窗口 ${key.replace('x', '×')}`, '截图 5 次：每次都返回图片，记录耗时和图片字节数']
    case '07': return [`两个连接、两个窗口 · home ${key === 'shared' ? '共用' : '分开'}`, '各做 10 次 setValue：依次跑和同时跑都全部生效，记录总耗时']
    case '08': return ['空白面板上的拖拽', '每次拖拽的起点和终点都落在期望位置附近']
  }
}

export function inventory(leaves) {
  const expected = plan()[0].expected.flatMap(({ file, tests }) => tests.map(id => {
    const [suite, name] = titles(id)
    return { id, file, suite, name }
  }))
  const passed = [], invalid = [], actual = []
  for (const row of leaves) {
    const hit = expected.find(t => row.file === t.file && row.suite === t.suite && row.name === t.name)
    if (!hit || actual.includes(hit.id) || row.status !== 'pass' || !Number.isFinite(row.ms) || row.ms < 0) invalid.push(row)
    else passed.push(hit.id)
    actual.push(hit?.id ?? null)
  }
  return { expected, actual, passed, invalid, missing: expected.map(t => t.id).filter(id => !actual.includes(id)) }
}

// The one-field test has a target assertion, but no record() row. Never infer it from another row.
export function extract(rows, { regular = false } = {}) {
  const expected = inventory([]).missing.filter(id => id !== '01-form-1-setValue' && !(regular && id.startsWith('05-')))
  assert.deepEqual(rows.map(r => r.caseId).sort(), expected.sort(), 'missing, duplicated or unexpected record')
  const metrics = {}
  const elapsed = x => Number.isFinite(x) && x >= 0
  for (const r of rows) {
    const id = r.caseId
    const add = (key, ...xs) => {
      assert.ok(xs.length && xs.every(elapsed), `${id}.${key} invalid time`)
      metrics[`${id}.${key}`] = xs
    }
    switch (id.slice(0, 2)) {
      case '01':
        assert.equal(id, `01-form-50-${r.method}`)
        assert.equal(r.correct, 50)
        assert.equal(r.fields, 50)
        assert.equal(r.ops.length, 50)
        assert.ok(Number.isInteger(r.userActiveRetries) && r.userActiveRetries >= 0)
        add('total', r.totalMs)
        add('op', ...r.ops)
        break
      case '02':
        assert.equal(id, `02-list-${r.items}`)
        assert.equal(r.target, `item-${r.items - 9}`)
        assert.equal(r.attempts.at(-1)?.found, true)
        add('read', r.attempts.at(-1).ms)
        add('call', r.callMs)
        break
      case '03':
        assert.equal(id, `03-dynamic-${r.delayMs}-${r.strategy}`)
        assert.deepEqual(r.rounds.map(t => t.round), [1, 2, 3, 4, 5])
        add('reaction', ...r.rounds.map(t => t.reactionMs))
        break
      case '04':
        assert.equal(id, `04-matrix-${r.target}`)
        assert.deepEqual(r.rows.map(t => t.op), matrixOperations.map(t => t.name))
        assert.deepEqual(r.rows[0].missing, [])
        for (const t of r.rows) {
          assert.equal(typeof t.effective, 'boolean')
          if (r.target !== 'wpf' || !['click 按钮（模拟点击）', '组合键 Ctrl+A 再 Delete 清空文本框'].includes(t.op)) {
            assert.ok(t.effective && !t.error, `${id} capability lost: ${t.op}`)
          }
        }
        add('read', r.rows[0].ms)
        break
      case '05': {
        assert.equal(id, `05-user-active-${r.intervalMs}`)
        assert.equal(r.rows.length, 10)
        const bg = r.rows.slice(0, 5), typing = r.rows.slice(5)
        assert.ok(bg.every(t => t.name === 'setValue' && t.ok === true))
        assert.ok(typing.every(t => t.name === 'click+typeText' && elapsed(t.ms) &&
          (t.ok === true || (t.ok === false && t.code === 'USER_ACTIVE'))))
        assert.equal(r.setValue.ok, 5)
        assert.equal(r.typing.ok, typing.filter(t => t.ok).length)
        add('setValue', ...bg.map(t => t.ms))
        break
      }
      case '06':
        assert.equal(id, `06-screenshot-${r.window.width}x${r.window.height}`)
        assert.equal(r.shots.length, 5)
        assert.ok(r.shots.every(t => t.width > 0 && t.height > 0 && t.images === 1 && t.bytes > 0 && t.mime === 'image/png'))
        add('shot', ...r.shots.map(t => t.ms))
        break
      case '07':
        assert.equal(id, `07-parallel-${r.homes}`)
        assert.equal(r.n, 10)
        for (const phase of ['sequential', 'parallel']) {
          assert.deepEqual(r[phase].map(t => [t.side, t.op.n]), [['winforms', 10], ['wpf', 10]])
          add(phase, r[phase + 'Ms'])
        }
        break
      case '08':
        assert.deepEqual(r.rows.map(t => [t.from, t.to]), [
          [[250, 300], [750, 700]], [[800, 200], [200, 800]], [[500, 500], [520, 480]],
        ])
        assert.ok(r.rows.every(t => !t.error && t.moves > 0 && [t.downOffPx, t.upOffPx].every(x => elapsed(x) && x <= 10)))
        add('drag', ...r.rows.map(t => t.dragMs))
    }
  }
  return metrics
}
