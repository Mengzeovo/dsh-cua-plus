/** Source-checkout and installed Windows helper resolution. */
import { constants, existsSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as nativeBuild from '@deepseek-ai/dsh-cua/native-build'
import type { NativeHelperSpec } from '@deepseek-ai/dsh-cua/native-build'

/** Architectures supported by the Windows helper payload. */
export type NativeArchitecture = NativeHelperSpec['architecture']

/**
 * Validate the native Windows runtime host.
 * @param platform Node host platform.
 * @param architecture Node process architecture.
 * @returns Supported Windows architecture.
 */
export function nativeHostArchitecture(platform: string, architecture: string): NativeArchitecture {
  if (platform !== 'win32' || (architecture !== 'arm64' && architecture !== 'x64'))
    throw new Error('The Windows Computer Use provider requires Windows on x64 or ARM64')
  return architecture
}

/**
 * Locate an installed package's helper, using Electron's unpacked payload when applicable.
 * @param packageRoot Directory containing the Windows provider manifest.
 * @param architecture Architecture of the process running the helper.
 * @returns Absolute payload path.
 */
export function nativeExecutablePath(packageRoot: string, architecture: NativeArchitecture): string {
  const root = packageRoot.replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
  return join(root, 'native', 'bin', `win-${architecture}`, 'dsh-cua-windows.exe')
}

/**
 * Locate the bundled application-capture helper shipped beside an installed Windows CUA helper.
 * @param packageRoot Directory containing the Windows provider manifest.
 * @param architecture Architecture of the process running the helper.
 * @returns Absolute companion payload path.
 */
export function appCastExecutablePath(packageRoot: string, architecture: NativeArchitecture): string {
  const root = packageRoot.replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked')
  return join(root, 'native', 'bin', `win-${architecture}`, 'dsh-app-cast-helper.exe')
}

/** Locate the disabled built-in provider’s companion, never a sibling of a helperPath override. */
export function hostAppCastExecutablePath(architecture: NativeArchitecture): string | undefined {
  try {
    const core = dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-cua/package.json')))
    const windows = dirname(fileURLToPath(import.meta.resolve('@deepseek-ai/dsh-cua-windows/package.json')))
    // Both Desktop and npm ship the providers together. Ignore unrelated copies on a parent search path.
    if (dirname(windows) !== dirname(core)) return undefined
    const helper = appCastExecutablePath(windows, architecture)
    return existsSync(helper) ? helper : undefined
  } catch {
    // Older hosts may not expose a Windows package manifest. Capture remains optional.
    return undefined
  }
}

/**
 * Resolve the source build selection or installed executable for the Windows host.
 * @param spec Package location and host architecture.
 * @returns The executable, or undefined when the source build explicitly skipped it.
 * @throws When the selected executable is unavailable.
 */
export async function resolveNativeExecutable(spec: NativeHelperSpec): Promise<string | undefined> {
  if (await nativeBuild.sourceNativePackage(spec.packageRoot, 'packages/computer-use/cua-windows')) {
    // The installed Plus bundle also runs on rc.4, which has no sourceNativeHelper export.
    if (!('sourceNativeHelper' in nativeBuild) || typeof nativeBuild.sourceNativeHelper !== 'function')
      throw new Error('The Windows Computer Use source checkout requires a prebuilt helper selector')
    return nativeBuild.sourceNativeHelper(spec, 'windows')
  }
  const executable = nativeExecutablePath(spec.packageRoot, spec.architecture)
  // Windows archives omit POSIX execute bits; WSL stages an executable copy before launch.
  await access(executable, constants.R_OK)
  return executable
}
