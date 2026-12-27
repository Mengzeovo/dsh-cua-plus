import { createModelRouteManager } from './index.mjs'

/** Cordis 插件身份：仅声明 llm 服务，不声明或挂载任何电脑操作、文件或子代理能力。 */
export const name = 'cua-plus-fast-model-route'
export const inject = ['llm']

/**
 * 在隔离或宿主 Cordis 上下文挂载任务级受限模型路线管理器。
 * 默认关闭语义由 startTask 的 grant.enabled 与宿主 subagentModelSelection 策略共同把关；
 * 本插件不读取、不修改任何全局模型设置，不注册工具，不替换主会话模型。
 */
export function apply(ctx, config = {}) {
  const manager = createModelRouteManager(ctx, {
    bindAgent: true, subscription: config.subscription, compactContext: config.compactContext,
  })
  ctx.provide('fastModelRoute', manager)
  ctx.effect(() => () => { manager.close() }, 'fastModelRoute.close')
}

/** Host only: the Windows provider never registers a model-facing tool or selects a default route. */
export function installTaskModelRoute(ctx, { subscription, compactContext } = {}) {
  ctx.inject(['agents', 'llm', 'subagentModelSelection'], host => apply(host, { subscription, compactContext }))
}
