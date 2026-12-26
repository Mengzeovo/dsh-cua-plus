// Only copied to <disposable package>/lib. The provider binary remains byte-for-byte unchanged.
import { apply as provider } from './windows.js'
import { installRequest } from '../../bench/fast-control/verify031/request.mjs'
export * from './windows.js'

export async function apply(ctx, config) {
  await provider(ctx, config)
  installRequest(ctx)
}
