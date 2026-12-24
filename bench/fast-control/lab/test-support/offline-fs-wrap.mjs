// Only intercepts readFileSync of the hardcoded VMware .vmx; all other fs operations delegate to real fs.
import * as real from 'node:fs'

export const copyFileSync = real.copyFileSync
export const existsSync = real.existsSync
export const lstatSync = real.lstatSync
export const mkdirSync = real.mkdirSync
export const readdirSync = real.readdirSync
export const rmSync = real.rmSync
export const writeFileSync = real.writeFileSync
export const appendFileSync = real.appendFileSync
export const statSync = real.statSync
export const unlinkSync = real.unlinkSync
export default real

export function readFileSync(path, options) {
  if (String(path).replaceAll('\\', '/').endsWith('dsh-cua-win11.vmx')) {
    const host = process.env.OFFLINE_MAIN
    const write = process.env.OFFLINE_SHARE_WRITE === '1' ? 'TRUE' : 'FALSE'
    return [
      'sharedFolder0.enabled = "TRUE"',
      'sharedFolder0.present = "TRUE"',
      'sharedFolder0.readAccess = "TRUE"',
      `sharedFolder0.writeAccess = "${write}"`,
      'sharedFolder0.guestName = "plus"',
      `sharedFolder0.hostPath = "${host}"`,
      '',
    ].join('\n')
  }
  return real.readFileSync(path, options)
}
