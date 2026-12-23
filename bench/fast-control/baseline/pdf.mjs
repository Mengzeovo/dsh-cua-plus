// 自包含的最小 PDF 1.4 构造与标记读取（无外部依赖；文本流未压缩，便于离线字节核验）。
const escapePdf = s => String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')

export function makePdfBuffer({ docNo, roundToken, body = '' }) {
  if (!docNo || !roundToken) throw new Error('makePdfBuffer 需要 docNo 与 roundToken')
  const lines = [
    'BT /F1 11 Tf 24 760 Td (' + escapePdf('DOCID:' + docNo) + ') Tj',
    '0 -18 Td (' + escapePdf('ROUND:' + roundToken) + ') Tj',
    '0 -24 Td (' + escapePdf(String(body).slice(0, 400)) + ') Tj ET',
  ].join('\n')
  const stream = Buffer.from(lines + '\n', 'utf8')
  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  let length = chunks[0].length
  const offsets = [0]
  const addObj = (num, bodyBuf) => {
    offsets[num] = length
    const b = Buffer.isBuffer(bodyBuf) ? bodyBuf : Buffer.from(bodyBuf, 'utf8')
    const part = Buffer.concat([Buffer.from(num + ' 0 obj\n', 'ascii'), b, Buffer.from('\nendobj\n', 'ascii')])
    chunks.push(part)
    length += part.length
  }
  addObj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  addObj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  addObj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>')
  addObj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  addObj(5, Buffer.concat([Buffer.from('<< /Length ' + stream.length + ' >>\nstream\n', 'ascii'), stream, Buffer.from('endstream', 'ascii')]))
  const xrefOffset = length
  let xref = 'xref\n0 6\n0000000000 65535 f \n'
  for (let i = 1; i <= 5; i++) xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n'
  xref += 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xrefOffset + '\n%%EOF\n'
  chunks.push(Buffer.from(xref, 'ascii'))
  return Buffer.concat(chunks)
}

export function isPdfBuffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return false
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return false
  return buf.subarray(Math.max(0, buf.length - 1024)).toString('latin1').includes('%%EOF')
}

export function pdfMarkers(buf) {
  const latin = buf.toString('latin1')
  const docIds = [...latin.matchAll(/\(DOCID:([^)\r\n]+)\)/g)].map(m => m[1])
  const roundTokens = [...latin.matchAll(/\(ROUND:([^)\r\n]+)\)/g)].map(m => m[1])
  return { docIds: [...new Set(docIds)], roundTokens: [...new Set(roundTokens)] }
}
