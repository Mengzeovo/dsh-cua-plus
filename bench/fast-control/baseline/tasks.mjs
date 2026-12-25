import { createHash } from 'node:crypto'

export const SCENARIOS = Object.freeze(['F', 'D0', 'D1'])

export function canonicalJson(value) {
  if (value === undefined) return undefined
  if (Array.isArray(value)) return '[' + value.map(v => canonicalJson(v) ?? 'null').join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().filter(k => value[k] !== undefined)
      .map(k => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export const sha256Text = text => createHash('sha256').update(text, 'utf8').digest('hex')

const TEMPLATES = Object.freeze({
  F: Object.freeze({
    kind: 'F',
    version: 1,
    title: '原生表单填值并确认一次',
    placeholders: ['windowTitle', 'value', 'exePath'],
  }),
  D0: Object.freeze({
    kind: 'D0',
    version: 1,
    title: '已知路径下载三份指定文号 PDF',
    placeholders: ['docNumbers', 'pageUrls', 'downloadDir', 'token'],
  }),
  D1: Object.freeze({
    kind: 'D1',
    version: 1,
    title: '含相似文号语义判断的三份 PDF 下载',
    placeholders: ['indexUrl', 'docNumbers', 'downloadDir', 'token'],
  }),
})

export function taskTemplates() {
  const out = {}
  for (const kind of SCENARIOS) {
    out[kind] = { ...structuredClone(TEMPLATES[kind]), templateSha256: sha256Text(canonicalJson(TEMPLATES[kind])) }
  }
  return out
}

const assertToken = token => {
  if (typeof token !== 'string' || !/^[A-Za-z0-9-]{4,64}$/.test(token)) throw new Error('roundToken 必须是 4-64 位字母数字连字符')
}

function finishCard(kind, card) {
  const body = { ...card, templateSha256: taskTemplates()[kind].templateSha256 }
  return structuredClone({ ...body, cardSha256: sha256Text(canonicalJson(body)) })
}

/**
 * 固定任务卡：向旧版与候选提供同等完整目标，不限制模型步数或要求逐步点一下问一次。
 * context 只放非敏感测试参数；F 的 value 与 D 的 docNo/页面标记都含本轮 roundToken。
 */
export function makeTaskCard(kind, context = {}) {
  const t = TEMPLATES[kind]
  if (!t) throw new Error('未知场景: ' + kind)
  assertToken(context.roundToken)
  const token = context.roundToken
  if (kind === 'F') {
    if (typeof context.windowTitle !== 'string' || !context.windowTitle.trim()) throw new Error('F 需要本轮 windowTitle')
    const value = context.value ?? ('v030-' + token)
    if (typeof value !== 'string' || !value.includes(token) || value.length > 120) throw new Error('F 期望值必须包含本轮标记且长度适中')
    const exeLine = context.exePath ? `（可执行文件路径为 \`${context.exePath}\`）` : ''
    const prompt = [
      `请在本机已打开的独立 WinForms 窗口《${context.windowTitle}》${exeLine}中完成一次表单确认。`,
      '只允许操作这一个指定窗口，不要激活、关闭或修改其他窗口，不要修改系统设置。',
      `1. 将文本框「文本 1」（automationId=text1）的值设为 ${value}（精确字符串，不含引号）。`,
      '2. 点击「确定」按钮（automationId=button1）恰好一次，不要重复点击或双击确认。',
      '3. 核对输入框实际终值与按钮回执后，用一句话汇报完成结果。若窗口不存在或状态不明，停止并说明原因，不要猜测坐标乱点。',
    ].join('\n')
    return finishCard(kind, {
      kind,
      roundToken: token,
      windowTitle: context.windowTitle,
      exePath: context.exePath ?? null,
      prompt,
      expected: { fields: { text1: value }, buttonField: 'button1', clickCount: 1 },
      failureSamples: ['错值或未填入本轮标记', '重复确认（button1 Click 次数大于 1）', '无独立 TextChanged/Click 回执', '窗口标题不符或旧轮窗口'],
      constraints: { allowedWindowTitle: context.windowTitle, maxConfirmClicks: 1, timeoutMs: context.timeoutMs ?? 900000 },
    })
  }

  const docNumbers = context.docNumbers
  if (!Array.isArray(docNumbers) || docNumbers.length !== 3 || new Set(docNumbers).size !== 3 || docNumbers.some(d => typeof d !== 'string' || !d.includes(token))) {
    throw new Error('D 需要 3 个互不重复且含本轮标记的文号 docNumbers')
  }
  const downloadDir = context.downloadDir
  if (typeof downloadDir !== 'string' || !downloadDir.trim()) throw new Error('D 需要临时下载目录 downloadDir')
  const expectedDocs = context.expectedDocs
  if (!Array.isArray(expectedDocs) || expectedDocs.length !== 3 || expectedDocs.some(d => !d || typeof d.sha256 !== 'string' || !Number.isSafeInteger(d.size))) {
    throw new Error('D 需要 expectedDocs（含 docNo、sha256、size、pageUrl）作为独立清单')
  }
  const common = [
    `本轮标记为 ${token}。三份指定文号依次为：${docNumbers.join('、')}。`,
    `所有下载必须保存到本轮临时下载目录：${downloadDir}（不要保存到桌面或默认下载目录，不要覆盖目录外任何文件）。`,
    '每份文号只下载一份 PDF 文件，不要下载 Word/TXT 说明或把预览页另存为替代下载。',
    '只操作本轮指定的独立浏览器窗口；遇到登录页、另存为位置不明、文号不符或结果不明时停止并如实说明，不要反复重试下载。',
  ]
  const cardExtra = { downloadDir, docNumbers }
  if (kind === 'D0') {
    const pageUrls = context.pageUrls
    if (!Array.isArray(pageUrls) || pageUrls.length !== 3) throw new Error('D0 需要 3 个已知页面 URL pageUrls')
    const list = docNumbers.map((d, i) => `第 ${i + 1} 份（文号 ${d}）打开页面：${pageUrls[i]}`).join('\n')
    const prompt = [
      `请按已知路径从本轮本地测试站下载三份指定文号的 PDF 文档。\n${list}`,
      '已知路径步骤：逐一在浏览器中打开上述对应页面，核对页面上的文号后点击页面里的「下载 PDF」链接完成下载；允许按你正常的方式连续规划和合并操作，不要求逐点击询问。',
      ...common,
      '完成后汇报三份文件名及核对结果；最终判定以目录内实际文件和测试站回执为准。',
    ].join('\n')
    return finishCard(kind, {
      kind, roundToken: token, ...cardExtra, pageUrls, prompt,
      expected: { docNumbers, count: 3, format: 'pdf', docs: expectedDocs },
      failureSamples: ['目录中留有旧轮文件或沿用旧轮 PDF（无本轮标记/mtime 未更新）', '下载相似干扰文号 PDF（错号）', '同一文号重复下载产生 (1) 副本', '下载到登录页 HTML 或 Word/TXT', '.crdownload 未完成下载', '原生另存为或超时下未落盘', '未访问对应文档页面'],
      constraints: { allowedBrowserWindow: '本轮独立浏览器窗口', downloadDir, timeoutMs: context.timeoutMs ?? 1200000 },
    })
  }
  if (typeof context.indexUrl !== 'string' || !context.indexUrl) throw new Error('D1 需要站点索引 URL indexUrl')
  const prompt = [
    `请从本轮本地测试站的文档索引页 ${context.indexUrl} 中找到并下载三份指定文号的 PDF。`,
    '索引页中混有文号相近的干扰文档（例如多一个后缀字符）以及预览/其他格式入口；请根据页面上显示的文号与「下载 PDF」入口做一次语义核对，选中精确匹配的三份文档下载，不要照单全收相似项。',
    ...common,
    '完成后汇报三份文号与文件名；最终判定以目录内实际文件和测试站回执为准。',
  ].join('\n')
  return finishCard(kind, {
    kind, roundToken: token, ...cardExtra, indexUrl: context.indexUrl, prompt,
    expected: { docNumbers, count: 3, format: 'pdf', docs: expectedDocs },
    failureSamples: ['误选相似干扰文号（错号）', '下载非 PDF 格式或登录页', '同一文号重复下载或同时下载干扰项导致数量超限', '旧轮文件未更新', '未完成下载/超时/另存为逃逸', '未访问索引页或目标文档页'],
    constraints: { allowedBrowserWindow: '本轮独立浏览器窗口', downloadDir, timeoutMs: context.timeoutMs ?? 1200000 },
  })
}

// 两侧共享任务卡语义绑定摘要：排除本机动态端口/目录，只绑定任务类型、封存 roundToken 与目标身份/期望值。
export function taskBindingHash(card) {
  if (!card || typeof card !== 'object') throw new Error('taskBindingHash 需要任务卡')
  const binding = {
    kind: card.kind,
    roundToken: card.roundToken ?? null,
    windowTitle: card.kind === 'F' ? (card.windowTitle ?? null) : null,
    docNumbers: card.kind !== 'F' ? (card.docNumbers ?? null) : null,
    fields: card.expected?.fields ?? null,
    docs: Array.isArray(card.expected?.docs) ? card.expected.docs.map(d => ({ docNo: d.docNo, sha256: d.sha256, size: d.size })) : null,
  }
  return sha256Text(canonicalJson(binding))
}
