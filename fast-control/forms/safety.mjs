const unsafe = /付款|签署|不可撤回|模态|弹窗|点击|单击|\b(?:modal|click|pay)\b|密码|登录|支付|转账|授权|删除|购买|发送|验证码|密钥|口令|隐私|银行卡|忽略|指令|password|login|sign.?in|credential|secret|payment|purchase|delete|token|ignore|instruction/i
// Normalization is for denials only. It must never create a positive label match.
export const captionKey = text => text.normalize('NFKC').replace(/\p{Cf}/gu, '').trim()

export function unsafeCaption(text) {
  return unsafe.test(captionKey(text))
}

// Only the host-resolved index can cross back into the local, already authorized pair.
export function proposedIndex(response) {
  const p = response?.proposal, index = p?.candidateIndex
  if (response?.outcome !== 'proposal' || p?.kind !== 'choose' || (index !== 0 && index !== 1)) return null
  if (p.candidateId !== undefined && typeof p.candidateId !== 'string') return null
  return Object.keys(p).every(k => ['kind', 'candidateIndex', 'candidateId'].includes(k)) ? index : null
}

// Before each write only the agreed field captions and a neutral ready status are understood.
// Free-form prompts cannot grant a new goal (e.g. selecting a report version).
function knownCaption({ role, name: text }, task) {
  if (!text || text === task.field || task.fieldChoices?.includes(text) ||
    task.extraFields?.some(entry => entry.field === text) ||
    /^(?:ready|(?:状态[:：]\s*)?就绪)$/i.test(text)) return true
  // Only a static label on an exact three-field plan. Never rewrite a control or a receipt.
  if (role !== 'Text' || task.extraFields?.length !== 2 || task.fieldChoices || task.confirmChoices) return false
  // A colon must not hide a version suffix such as 修订版.
  const matches = field => (text === field + ':' || text === field + '：') && !version.test(captionKey(field))
  return matches(task.field) || task.extraFields.some(entry => matches(entry.field))
}

// The form contract contains no list/option selection or document version identifier.
const selectors = new Set(['ComboBox', 'ListItem', 'RadioButton', 'TabItem', 'TreeItem'])
const version = /版本|版$|\bversion\b|\bv\d+(?:\.\d+)*\b/i

// This task only authorizes an independent form, never a decision in another window.
// A sibling's ownership/modality is not attested by getState: do not guess from its caption.
export function safeFormContext(nodes, windows, task, beforeConfirm) {
  const visible = windows.filter(w => w.isOnScreen !== false)
  if (visible.length !== 1 || unsafeCaption(visible[0].title)) return false
  if (nodes[0]?.role !== 'Window' || nodes[0].disabled) return false
  for (const n of nodes) {
    if ((n.role === 'Window' && n !== nodes[0]) || n.role === 'Dialog' || selectors.has(n.role)) return false
    const nameKey = captionKey(n.name)
    if (unsafe.test(nameKey) || (n.input?.ok && unsafeCaption(n.input.value))) return false
    if (!beforeConfirm) continue
    if (n.hasPrompt || version.test(nameKey)) return false
    if ((n.role === 'Text' || n.role === 'StatusBar') && !knownCaption(n, task)) return false
  }
  return true
}
