import {
  extBridgeMihomoSnapshot,
  extBridgeRuntimeSnapshot,
  extBridgeStorageDelete,
  extBridgeStorageGet,
  extBridgeStorageKeys,
  extBridgeStorageSet,
  type ExtensionPermission,
  type JsonValue,
} from '@/services/cmds'
import { errorDetail } from '@/services/notice-service'

export const SCALE_MOD_CHANNEL = 'scale-mod-v1'

export type ModSlot = 'page' | 'homeCard'

export interface ModBridgeTheme {
  mode: 'light' | 'dark'
  primary: string
  secondary: string
  background: string
  surface: string
  textPrimary: string
  textSecondary: string
  divider: string
}

export interface ModBridgeInitPayload {
  modId: string
  slot: ModSlot
  theme: ModBridgeTheme
  locale: string
  scaleVersion: string
  permissions: ExtensionPermission[]
}

export type ModBridgeEventName = 'init' | 'theme' | 'locale'

interface ModBridgeRequestMessage {
  channel: typeof SCALE_MOD_CHANNEL
  kind: 'request'
  id: string
  method: string
  params?: Record<string, unknown>
}

interface AttachModBridgeOptions {
  getIframeWindow: () => Window | null
  getInitPayload: () => ModBridgeInitPayload
  onReady?: () => void
  onOpenFullPage?: (modId: string) => void
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isRequestMessage = (value: unknown): value is ModBridgeRequestMessage => {
  if (!isRecord(value)) return false
  return (
    value.channel === SCALE_MOD_CHANNEL &&
    value.kind === 'request' &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    typeof value.method === 'string' &&
    value.method.length > 0
  )
}

export function postModBridgeEvent(
  targetWindow: Window | null,
  event: ModBridgeEventName,
  payload: unknown,
): void {
  if (!targetWindow) return
  try {
    targetWindow.postMessage(
      {
        channel: SCALE_MOD_CHANNEL,
        kind: 'event',
        event,
        payload,
      },
      '*',
    )
  } catch (err) {
    console.warn(`[extensions-bridge] Failed to post ${event} event:`, err)
  }
}

const postResponse = (
  targetWindow: Window | null,
  id: string,
  result: { ok: true; data: unknown } | { ok: false; error: string },
) => {
  if (!targetWindow) return
  try {
    targetWindow.postMessage(
      {
        channel: SCALE_MOD_CHANNEL,
        kind: 'response',
        id,
        ...result,
      },
      '*',
    )
  } catch (err) {
    console.warn('[extensions-bridge] Failed to post response:', err)
  }
}

const assertPermission = (
  permissions: readonly ExtensionPermission[],
  required: ExtensionPermission,
) => {
  if (!permissions.includes(required)) {
    throw new Error(`Permission denied: "${required}" is not declared`)
  }
}

const requireStringParam = (
  params: Record<string, unknown>,
  name: string,
): string => {
  const value = params[name]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Invalid parameter "${name}": expected non-empty string`)
  }
  return value
}

export function attachModBridge(options: AttachModBridgeOptions): () => void {
  let disposed = false

  const handleRequest = async (msg: ModBridgeRequestMessage) => {
    const init = options.getInitPayload()
    const { modId, permissions } = init
    const params = isRecord(msg.params) ? msg.params : {}

    try {
      let data: unknown

      switch (msg.method) {
        case 'sdk.ready': {
          options.onReady?.()
          data = init
          break
        }
        case 'runtime.getSnapshot': {
          assertPermission(permissions, 'runtime:read')
          data = await extBridgeRuntimeSnapshot(modId)
          break
        }
        case 'mihomo.getSnapshot': {
          assertPermission(permissions, 'mihomo:read')
          data = await extBridgeMihomoSnapshot(modId)
          break
        }
        case 'storage.get': {
          assertPermission(permissions, 'storage')
          const key = requireStringParam(params, 'key')
          data = await extBridgeStorageGet(modId, key)
          break
        }
        case 'storage.set': {
          assertPermission(permissions, 'storage')
          const key = requireStringParam(params, 'key')
          const value = (
            'value' in params ? (params.value ?? null) : null
          ) as JsonValue
          await extBridgeStorageSet(modId, key, value)
          data = { ok: true }
          break
        }
        case 'storage.delete': {
          assertPermission(permissions, 'storage')
          const key = requireStringParam(params, 'key')
          data = await extBridgeStorageDelete(modId, key)
          break
        }
        case 'storage.keys': {
          assertPermission(permissions, 'storage')
          data = await extBridgeStorageKeys(modId)
          break
        }
        case 'ui.openFullPage': {
          options.onOpenFullPage?.(modId)
          data = { ok: true }
          break
        }
        default: {
          throw new Error(`Unsupported SDK method: ${msg.method}`)
        }
      }

      if (disposed) return
      const targetWindow = options.getIframeWindow()
      postResponse(targetWindow, msg.id, { ok: true, data })

      if (msg.method === 'sdk.ready' && targetWindow) {
        postModBridgeEvent(targetWindow, 'theme', init.theme)
        postModBridgeEvent(targetWindow, 'locale', { locale: init.locale })
      }
    } catch (err) {
      if (disposed) return
      postResponse(options.getIframeWindow(), msg.id, {
        ok: false,
        error: errorDetail(err) || 'SDK request failed',
      })
    }
  }

  const onMessage = (event: MessageEvent) => {
    const expectedWindow = options.getIframeWindow()
    if (!expectedWindow || event.source !== expectedWindow) return
    if (!isRequestMessage(event.data)) return
    void handleRequest(event.data)
  }

  window.addEventListener('message', onMessage)
  return () => {
    disposed = true
    window.removeEventListener('message', onMessage)
  }
}
