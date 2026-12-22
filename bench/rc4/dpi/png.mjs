import assert from 'node:assert/strict'
import { crc32, inflateSync } from 'node:zlib'

// Only the 8-bit non-interlaced RGB(A) subset used by these rc.4 screenshots.
// Decode the bytes delivered by MCP, not an independent desktop capture or UIA bounds.
export function target(png, width, height) {
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  let channels, end = false
  const chunks = []
  for (let offset = 8; offset < png.length;) {
    const n = png.readUInt32BE(offset)
    const type = png.toString('ascii', offset + 4, offset + 8)
    const data = png.subarray(offset + 8, offset + 8 + n)
    assert.equal(crc32(png.subarray(offset + 4, offset + 8 + n)), png.readUInt32BE(offset + 8 + n))
    if (offset === 8) assert.equal(type, 'IHDR')
    if (type === 'IHDR') {
      assert.equal(offset, 8)
      assert.equal(data.length, 13)
      assert.equal(data.readUInt32BE(0), width)
      assert.equal(data.readUInt32BE(4), height)
      assert.ok(width > 0 && height > 0 && width <= 2048 && height <= 2048)
      assert.ok(data[9] === 2 || data[9] === 6)
      assert.deepEqual([...data.subarray(8)], [8, data[9], 0, 0, 0])
      channels = data[9] === 2 ? 3 : 4
    } else if (type === 'IDAT') chunks.push(data)
    else if (type === 'IEND') {
      assert.equal(n, 0); assert.equal(offset + 12, png.length); end = true
    } else assert.ok(/^[a-z]/.test(type), `unsupported critical chunk: ${type}`)
    offset += n + 12
  }
  assert.ok(end && chunks.length)
  const stride = width * channels + 1
  const raw = inflateSync(Buffer.concat(chunks), { maxOutputLength: height * stride })
  assert.equal(raw.length, height * stride)
  let left = width, right = -1, top = height, bottom = -1, count = 0
  for (let y = 0; y < height; y++) {
    const row = y * stride, filter = raw[row]
    assert.ok(filter <= 4)
    for (let i = row + 1; i < row + stride; i++) {
      const a = i > row + channels ? raw[i - channels] : 0
      const b = y ? raw[i - stride] : 0
      const c = y && i > row + channels ? raw[i - stride - channels] : 0
      if (filter === 1) raw[i] += a
      if (filter === 2) raw[i] += b
      if (filter === 3) raw[i] += (a + b) >> 1
      if (filter === 4) {
        const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
        raw[i] += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
    }
    for (let x = 0, i = row + 1; x < width; x++, i += channels) {
      if (raw[i] < 245 || raw[i+1] > 10 || raw[i+2] < 245 || (channels === 4 && raw[i+3] < 245)) continue
      left = Math.min(left, x); right = Math.max(right, x)
      top = Math.min(top, y); bottom = Math.max(bottom, y); count++
    }
  }
  const w = right - left + 1, h = bottom - top + 1
  assert.ok(w >= 16 && w <= 100 && Math.abs(w - h) <= 2 && count >= w*h*0.96, 'missing or ambiguous target')
  return [Math.round((left + right)/2), Math.round((top + bottom)/2)]
}
