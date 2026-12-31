import { useCallback } from 'react'

import {
  extExportPackage,
  extInstallLocalDir,
  extInstallPackage,
  extList,
  extOpenExtensionsDir,
  extReloadLocal,
  extSetEnabled,
  extUninstall,
  type InstalledExtension,
} from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { revalidateQuery, useQuery } from '@/services/query-client'

const EXT_LIST_QUERY_KEY = ['extList'] as const
const EMPTY_EXTENSIONS: InstalledExtension[] = []

export const useExtensions = () => {
  const { data, isLoading, error } = useQuery({
    queryKey: EXT_LIST_QUERY_KEY,
    queryFn: extList,
    staleTime: 5000,
  })

  const refresh = useCallback(async () => {
    await revalidateQuery(EXT_LIST_QUERY_KEY)
  }, [])

  const installPackage = useCallback(async (path: string) => {
    const res = await mutate(() => extInstallPackage(path), {
      id: 'ext-install-package',
      revalidate: [EXT_LIST_QUERY_KEY],
      successNotice: 'layout.extensions.notices.installed',
    })
    return res.value
  }, [])

  const installLocalDir = useCallback(async (dirPath: string) => {
    const res = await mutate(() => extInstallLocalDir(dirPath), {
      id: 'ext-install-local',
      revalidate: [EXT_LIST_QUERY_KEY],
      successNotice: 'layout.extensions.notices.installed',
    })
    return res.value
  }, [])

  const setEnabled = useCallback(async (modId: string, enabled: boolean) => {
    const res = await mutate(() => extSetEnabled(modId, enabled), {
      id: `ext-toggle:${modId}`,
      revalidate: [EXT_LIST_QUERY_KEY],
      successNotice: enabled
        ? 'layout.extensions.notices.enabled'
        : 'layout.extensions.notices.disabled',
    })
    return res.value
  }, [])

  const reloadLocal = useCallback(async (modId: string) => {
    const res = await mutate(() => extReloadLocal(modId), {
      id: `ext-reload:${modId}`,
      revalidate: [EXT_LIST_QUERY_KEY],
      successNotice: 'layout.extensions.notices.reloaded',
    })
    return res.value
  }, [])

  const uninstall = useCallback(
    async (modId: string, purgeStorage: boolean) => {
      await mutate(() => extUninstall(modId, purgeStorage), {
        id: `ext-uninstall:${modId}`,
        revalidate: [EXT_LIST_QUERY_KEY],
        successNotice: 'layout.extensions.notices.uninstalled',
      })
    },
    [],
  )

  const exportPackage = useCallback(
    async (modId: string, outputPath: string) => {
      const res = await mutate(() => extExportPackage(modId, outputPath), {
        id: `ext-export:${modId}`,
        successNotice: 'layout.extensions.notices.exported',
      })
      return res.value
    },
    [],
  )

  const openDir = useCallback(async () => {
    try {
      await extOpenExtensionsDir()
    } catch (err) {
      showNotice.error(err)
    }
  }, [])

  return {
    extensions: data ?? EMPTY_EXTENSIONS,
    isLoading,
    error,
    installPackage,
    installLocalDir,
    setEnabled,
    reloadLocal,
    uninstall,
    exportPackage,
    openDir,
    refresh,
  }
}
