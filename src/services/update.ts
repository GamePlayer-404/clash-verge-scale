import {
  check,
  type CheckOptions,
  type Update,
} from '@tauri-apps/plugin-updater'

import { getClashInfo } from '@/services/cmds'

// The plugin's version comparator is overridden in src-tauri/src/lib.rs, so an update
// returned by `check` is already installable and needs no extra filtering here.
export const checkForUpdate = async (
  options?: CheckOptions,
): Promise<Update | null> => {
  const baseOptions: CheckOptions = {
    timeout: 12000,
    ...options,
  }

  try {
    return await check(baseOptions)
  } catch (firstErr) {
    // If direct/mirror check failed and caller didn't force a custom proxy, retry via local Mihomo mixed-port
    if (!options?.proxy) {
      try {
        const info = await getClashInfo()
        if (info?.mixed_port && info.mixed_port > 0) {
          return await check({
            ...baseOptions,
            proxy: `http://127.0.0.1:${info.mixed_port}`,
          })
        }
      } catch {
        // Ignore secondary fallback errors and rethrow primary below
      }
    }
    throw firstErr
  }
}
