import {
  ArrowBackRounded,
  DashboardOutlined,
  DeleteOutlineRounded,
  DownloadOutlined,
  ExtensionOutlined,
  FolderOpenOutlined,
  LaunchOutlined,
  RefreshRounded,
  UploadFileOutlined,
  WebAssetOutlined,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Checkbox,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Grid,
  IconButton,
  Switch,
  Tooltip,
  Typography,
  alpha,
  useTheme,
} from '@mui/material'
import {
  open as openDialog,
  save as saveDialog,
} from '@tauri-apps/plugin-dialog'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'

import { BasePage } from '@/components/base'
import { ExtensionInstallDialog } from '@/components/extensions/extension-install-dialog'
import { ModSandboxFrame } from '@/components/extensions/mod-sandbox-frame'
import { useExtensions } from '@/hooks/use-extensions'
import {
  extInspectSource,
  type ExtensionPermission,
  type ExtensionPreview,
  type InstalledExtension,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import { openExternalUrl } from '@/utils/open-external-url'

const OFFICIAL_EXTENSION_REPO_URL =
  'https://github.com/GamePlayer-404/clash-verge-scale-official-extension'

type PendingInstall =
  | { kind: 'package'; path: string; preview: ExtensionPreview }
  | { kind: 'localDir'; path: string; preview: ExtensionPreview }

const ModIcon = ({ iconUrl, alt }: { iconUrl?: string; alt: string }) => {
  const theme = useTheme()
  const [failed, setFailed] = useState(false)

  return (
    <Box
      sx={{
        width: 40,
        height: 40,
        borderRadius: 1.5,
        flexShrink: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: alpha(theme.palette.primary.main, 0.1),
        color: 'primary.main',
        overflow: 'hidden',
      }}
    >
      {iconUrl && !failed ? (
        <Box
          component="img"
          src={iconUrl}
          alt={alt}
          onError={() => setFailed(true)}
          sx={{ width: 24, height: 24, objectFit: 'contain' }}
        />
      ) : (
        <ExtensionOutlined sx={{ fontSize: 22 }} />
      )}
    </Box>
  )
}

const ExtensionsPage = () => {
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'
  const { t, i18n } = useTranslation()
  const isZh = (i18n.language || 'zh').toLowerCase().startsWith('zh')

  const [searchParams, setSearchParams] = useSearchParams()
  const activeModId = searchParams.get('mod')

  const {
    extensions,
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
  } = useExtensions()

  const [pendingInstall, setPendingInstall] = useState<PendingInstall | null>(
    null,
  )
  const [installing, setInstalling] = useState(false)
  const [busyModId, setBusyModId] = useState<string | null>(null)
  const [uninstallTarget, setUninstallTarget] =
    useState<InstalledExtension | null>(null)
  const [purgeStorage, setPurgeStorage] = useState(false)
  const [uninstalling, setUninstalling] = useState(false)
  const [frameReloadTick, setFrameReloadTick] = useState(0)

  const enabledCount = useMemo(
    () => extensions.filter((ext) => ext.enabled).length,
    [extensions],
  )
  const activeMod = useMemo(
    () =>
      activeModId
        ? (extensions.find((ext) => ext.id === activeModId) ?? null)
        : null,
    [activeModId, extensions],
  )

  const getLocalizedName = useCallback(
    (mod: InstalledExtension) =>
      (isZh && mod.manifest.nameZh) || mod.manifest.name,
    [isZh],
  )

  const getLocalizedDesc = useCallback(
    (mod: InstalledExtension) =>
      (isZh && mod.manifest.descriptionZh) || mod.manifest.description,
    [isZh],
  )

  const getPermissionLabel = useCallback(
    (perm: ExtensionPermission) => {
      switch (perm) {
        case 'runtime:read':
          return t('layout.extensions.permissions.runtimeRead.label')
        case 'mihomo:read':
          return t('layout.extensions.permissions.mihomoRead.label')
        case 'storage':
          return t('layout.extensions.permissions.storage.label')
      }
    },
    [t],
  )

  const getSourceLabel = useCallback(
    (mod: InstalledExtension) => {
      switch (mod.source.kind) {
        case 'package':
          return t('layout.extensions.sources.package')
        case 'localDir':
          return t('layout.extensions.sources.localDir')
      }
    },
    [t],
  )

  const handlePickPackage = async () => {
    try {
      const selected = await openDialog({
        multiple: false,
        filters: [
          {
            name: 'Scale Mod Package',
            extensions: ['cvsmod', 'zip'],
          },
        ],
      })
      if (!selected || Array.isArray(selected)) return
      const preview = await extInspectSource(selected)
      setPendingInstall({ kind: 'package', path: selected, preview })
    } catch (err) {
      showNotice.error(err)
    }
  }

  const handlePickLocalDir = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
      })
      if (!selected || Array.isArray(selected)) return
      const preview = await extInspectSource(selected)
      setPendingInstall({ kind: 'localDir', path: selected, preview })
    } catch (err) {
      showNotice.error(err)
    }
  }

  const handleOpenOfficialRepo = () => {
    openExternalUrl(OFFICIAL_EXTENSION_REPO_URL).catch(showNotice.error)
  }

  const handleConfirmInstall = async () => {
    if (!pendingInstall) return
    try {
      setInstalling(true)
      if (pendingInstall.kind === 'package') {
        await installPackage(pendingInstall.path)
      } else {
        await installLocalDir(pendingInstall.path)
      }
      setPendingInstall(null)
    } catch {
      // mutate() already displays the error notice
    } finally {
      setInstalling(false)
    }
  }

  const handleToggleEnabled = async (
    mod: InstalledExtension,
    nextEnabled: boolean,
  ) => {
    try {
      setBusyModId(mod.id)
      await setEnabled(mod.id, nextEnabled)
    } catch {
      // mutate() already displays the error notice
    } finally {
      setBusyModId(null)
    }
  }

  const handleReloadLocal = async (mod: InstalledExtension) => {
    try {
      setBusyModId(mod.id)
      await reloadLocal(mod.id)
    } catch {
      // mutate() already displays the error notice
    } finally {
      setBusyModId(null)
    }
  }

  const handleExport = async (mod: InstalledExtension) => {
    try {
      const outputPath = await saveDialog({
        defaultPath: `${mod.id}-${mod.manifest.version}.cvsmod`,
        filters: [
          {
            name: 'Scale Mod Package',
            extensions: ['cvsmod', 'zip'],
          },
        ],
      })
      if (!outputPath) return
      setBusyModId(mod.id)
      await exportPackage(mod.id, outputPath)
    } catch {
      // mutate() already displays the error notice
    } finally {
      setBusyModId(null)
    }
  }

  const handleConfirmUninstall = async () => {
    if (!uninstallTarget) return
    const targetId = uninstallTarget.id
    try {
      setUninstalling(true)
      await uninstall(targetId, purgeStorage)
      setUninstallTarget(null)
      setPurgeStorage(false)
      if (activeModId === targetId) {
        setSearchParams({})
      }
    } catch {
      // mutate() already displays the error notice
    } finally {
      setUninstalling(false)
    }
  }

  const openModPage = useCallback(
    (modId: string) => {
      setSearchParams({ mod: modId })
    },
    [setSearchParams],
  )

  const closeModPage = useCallback(() => {
    setSearchParams({})
  }, [setSearchParams])

  const cardSurface = isDark ? '#282A36' : '#FFFFFF'
  const liveDotColor = isDark ? '#30D158' : '#28A745'

  // Active Mod View (/extensions?mod=<id>)
  if (activeModId) {
    const canRender = Boolean(
      activeMod && activeMod.enabled && activeMod.manifest.contributions.page,
    )
    const activeTitle = activeMod
      ? getLocalizedName(activeMod)
      : t('layout.extensions.page.title')

    return (
      <BasePage
        full
        title={
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Tooltip title={t('layout.extensions.actions.back')} arrow>
              <IconButton size="small" onClick={closeModPage} color="inherit">
                <ArrowBackRounded fontSize="small" />
              </IconButton>
            </Tooltip>
            <Typography sx={{ fontSize: 18, fontWeight: 700 }} noWrap>
              {activeTitle}
            </Typography>
            {activeMod && (
              <Typography
                sx={{
                  fontSize: 12,
                  color: 'text.secondary',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                v{activeMod.manifest.version}
              </Typography>
            )}
          </Box>
        }
        header={
          activeMod ? (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
              {activeMod.manifest.permissions.map((perm) => (
                <Chip
                  key={perm}
                  size="small"
                  variant="outlined"
                  label={getPermissionLabel(perm)}
                  sx={{ height: 24, fontSize: 12 }}
                />
              ))}
              <Tooltip title={t('layout.extensions.actions.reload')} arrow>
                <IconButton
                  size="small"
                  color="inherit"
                  disabled={busyModId === activeMod.id}
                  onClick={() => {
                    if (activeMod.source.kind === 'localDir') {
                      void handleReloadLocal(activeMod)
                    } else {
                      setFrameReloadTick((prev) => prev + 1)
                    }
                  }}
                >
                  <RefreshRounded fontSize="small" />
                </IconButton>
              </Tooltip>
            </Box>
          ) : null
        }
        contentStyle={{ height: '100%' }}
      >
        {canRender && activeMod ? (
          <Box sx={{ width: '100%', height: '100%' }}>
            <ModSandboxFrame
              key={`${activeMod.id}:${frameReloadTick}`}
              mod={activeMod}
              slot="page"
              height="100%"
            />
          </Box>
        ) : (
          <Box
            sx={{
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 1.5,
              p: 3,
              textAlign: 'center',
            }}
          >
            <ExtensionOutlined sx={{ fontSize: 36, color: 'text.secondary' }} />
            <Typography sx={{ fontSize: 15, fontWeight: 600 }}>
              {t('layout.extensions.empty.notFoundTitle')}
            </Typography>
            <Typography sx={{ fontSize: 13, color: 'text.secondary' }}>
              {t('layout.extensions.empty.notFoundDesc')}
            </Typography>
            <Button
              variant="outlined"
              size="small"
              startIcon={<ArrowBackRounded />}
              onClick={closeModPage}
            >
              {t('layout.extensions.actions.back')}
            </Button>
          </Box>
        )}
      </BasePage>
    )
  }

  // Manager View (/extensions)
  return (
    <BasePage
      title={t('layout.extensions.page.title')}
      header={
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Button
            size="small"
            variant="contained"
            disableElevation
            startIcon={<UploadFileOutlined fontSize="small" />}
            onClick={() => void handlePickPackage()}
          >
            {t('layout.extensions.actions.importPackage')}
          </Button>
          <Button
            size="small"
            variant="outlined"
            startIcon={<FolderOpenOutlined fontSize="small" />}
            onClick={() => void handlePickLocalDir()}
          >
            {t('layout.extensions.actions.loadLocalDir')}
          </Button>
          <Button
            size="small"
            variant="outlined"
            startIcon={<LaunchOutlined fontSize="small" />}
            onClick={handleOpenOfficialRepo}
          >
            {t('layout.extensions.actions.installDemo')}
          </Button>
          <Tooltip title={t('layout.extensions.actions.openDir')} arrow>
            <IconButton
              size="small"
              color="inherit"
              onClick={() => void openDir()}
            >
              <FolderOpenOutlined fontSize="small" />
            </IconButton>
          </Tooltip>
          <Tooltip title={t('layout.extensions.actions.refresh')} arrow>
            <IconButton
              size="small"
              color="inherit"
              onClick={() => void refresh()}
            >
              <RefreshRounded fontSize="small" />
            </IconButton>
          </Tooltip>
        </Box>
      }
      contentStyle={{ padding: '4px 6px 16px' }}
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 1,
            px: 0.5,
          }}
        >
          <Typography sx={{ fontSize: 13, color: 'text.secondary' }}>
            {t('layout.extensions.page.subtitle')}
          </Typography>
          <Typography
            sx={{
              fontSize: 12,
              color: 'text.secondary',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {t('layout.extensions.page.count', {
              count: extensions.length,
              enabled: enabledCount,
            })}
          </Typography>
        </Box>

        {isLoading && extensions.length === 0 ? (
          <Box
            sx={{
              py: 8,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 1.5,
              color: 'text.secondary',
            }}
          >
            <CircularProgress size={20} />
            <Typography sx={{ fontSize: 13 }}>
              {t('layout.extensions.sandbox.loading')}
            </Typography>
          </Box>
        ) : error && extensions.length === 0 ? (
          <Box
            sx={{
              p: 4,
              borderRadius: 2,
              bgcolor: cardSurface,
              border: '1px solid',
              borderColor: 'divider',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 1.25,
              textAlign: 'center',
            }}
          >
            <Typography sx={{ fontSize: 15, fontWeight: 600 }}>
              {t('layout.extensions.notices.loadFailed')}
            </Typography>
            <Button
              size="small"
              variant="outlined"
              startIcon={<RefreshRounded />}
              onClick={() => void refresh()}
            >
              {t('layout.extensions.actions.retry')}
            </Button>
          </Box>
        ) : extensions.length === 0 ? (
          <Box
            sx={{
              p: 5,
              borderRadius: 2,
              bgcolor: cardSurface,
              border: '1px solid',
              borderColor: 'divider',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 1.5,
              textAlign: 'center',
            }}
          >
            <Box
              sx={{
                width: 48,
                height: 48,
                borderRadius: 2,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                bgcolor: alpha(theme.palette.primary.main, 0.1),
                color: 'primary.main',
              }}
            >
              <ExtensionOutlined sx={{ fontSize: 26 }} />
            </Box>
            <Typography sx={{ fontSize: 16, fontWeight: 600 }}>
              {t('layout.extensions.empty.title')}
            </Typography>
            <Typography
              sx={{
                fontSize: 13,
                color: 'text.secondary',
                maxWidth: 460,
                lineHeight: 1.55,
              }}
            >
              {t('layout.extensions.empty.description')}
            </Typography>
            <Box sx={{ display: 'flex', gap: 1, mt: 1, flexWrap: 'wrap' }}>
              <Button
                variant="contained"
                disableElevation
                startIcon={<UploadFileOutlined fontSize="small" />}
                onClick={() => void handlePickPackage()}
              >
                {t('layout.extensions.actions.importPackage')}
              </Button>
              <Button
                variant="outlined"
                startIcon={<LaunchOutlined fontSize="small" />}
                onClick={handleOpenOfficialRepo}
              >
                {t('layout.extensions.actions.installDemo')}
              </Button>
            </Box>
          </Box>
        ) : (
          <Grid container spacing={1.5} columns={{ xs: 6, sm: 6, md: 12 }}>
            {extensions.map((mod) => {
              const name = getLocalizedName(mod)
              const desc = getLocalizedDesc(mod)
              const hasPage = Boolean(mod.manifest.contributions.page)
              const hasHomeCard = Boolean(mod.manifest.contributions.homeCard)
              const isBusy = busyModId === mod.id

              return (
                <Grid size={6} key={mod.id}>
                  <Box
                    sx={{
                      boxSizing: 'border-box',
                      height: '100%',
                      p: 2,
                      borderRadius: 2,
                      bgcolor: cardSurface,
                      border: '1px solid',
                      borderColor: 'divider',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 1.5,
                    }}
                  >
                    <Box
                      sx={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 1.25,
                      }}
                    >
                      <Box
                        sx={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          justifyContent: 'space-between',
                          gap: 1.5,
                        }}
                      >
                        <Box
                          sx={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 1.25,
                            minWidth: 0,
                          }}
                        >
                          <ModIcon
                            key={mod.iconUrl ?? 'default'}
                            iconUrl={mod.iconUrl}
                            alt={name}
                          />
                          <Box sx={{ minWidth: 0 }}>
                            <Box
                              sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 0.75,
                                flexWrap: 'wrap',
                              }}
                            >
                              <Typography
                                noWrap
                                sx={{ fontSize: 15, fontWeight: 600 }}
                                title={name}
                              >
                                {name}
                              </Typography>
                              <Typography
                                sx={{
                                  fontSize: 12,
                                  color: 'text.secondary',
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                v{mod.manifest.version}
                              </Typography>
                            </Box>
                            <Box
                              sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 1,
                                mt: 0.25,
                                flexWrap: 'wrap',
                              }}
                            >
                              <Box
                                sx={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 0.5,
                                }}
                              >
                                <Box
                                  sx={{
                                    width: 7,
                                    height: 7,
                                    borderRadius: '50%',
                                    bgcolor: mod.enabled
                                      ? liveDotColor
                                      : 'text.disabled',
                                  }}
                                />
                                <Typography
                                  sx={{
                                    fontSize: 12,
                                    color: 'text.secondary',
                                  }}
                                >
                                  {mod.enabled
                                    ? t('layout.extensions.status.enabled')
                                    : t('layout.extensions.status.disabled')}
                                </Typography>
                              </Box>
                              <Typography
                                sx={{
                                  fontSize: 12,
                                  color: 'text.secondary',
                                  fontFamily: 'monospace',
                                }}
                                noWrap
                              >
                                {mod.id}
                              </Typography>
                            </Box>
                          </Box>
                        </Box>

                        <Switch
                          size="small"
                          checked={mod.enabled}
                          disabled={isBusy}
                          onChange={(_, checked) =>
                            void handleToggleEnabled(mod, checked)
                          }
                          slotProps={{
                            input: {
                              'aria-label': name,
                            },
                          }}
                        />
                      </Box>

                      <Typography
                        sx={{
                          fontSize: 13,
                          color: 'text.secondary',
                          lineHeight: 1.5,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {desc}
                      </Typography>

                      <Box
                        sx={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          gap: 0.75,
                        }}
                      >
                        <Chip
                          size="small"
                          label={getSourceLabel(mod)}
                          sx={{
                            height: 22,
                            fontSize: 11,
                            bgcolor: alpha(theme.palette.text.primary, 0.06),
                          }}
                        />
                        {hasPage && (
                          <Chip
                            size="small"
                            variant="outlined"
                            icon={<WebAssetOutlined sx={{ fontSize: 14 }} />}
                            label={t('layout.extensions.contributions.page')}
                            sx={{ height: 22, fontSize: 11 }}
                          />
                        )}
                        {hasHomeCard && (
                          <Chip
                            size="small"
                            variant="outlined"
                            icon={<DashboardOutlined sx={{ fontSize: 14 }} />}
                            label={t(
                              'layout.extensions.contributions.homeCard',
                            )}
                            sx={{ height: 22, fontSize: 11 }}
                          />
                        )}
                        {mod.manifest.permissions.map((perm) => (
                          <Chip
                            key={perm}
                            size="small"
                            variant="outlined"
                            label={getPermissionLabel(perm)}
                            sx={{ height: 22, fontSize: 11 }}
                          />
                        ))}
                      </Box>
                    </Box>

                    <Box
                      sx={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 1,
                        pt: 1.25,
                        borderTop: '1px solid',
                        borderColor: 'divider',
                      }}
                    >
                      <Box
                        sx={{ display: 'flex', alignItems: 'center', gap: 1 }}
                      >
                        {hasPage && (
                          <Button
                            size="small"
                            variant="contained"
                            disableElevation
                            disabled={!mod.enabled || isBusy}
                            startIcon={<LaunchOutlined sx={{ fontSize: 15 }} />}
                            onClick={() => openModPage(mod.id)}
                          >
                            {t('layout.extensions.actions.open')}
                          </Button>
                        )}
                        {mod.source.kind === 'localDir' && (
                          <Button
                            size="small"
                            variant="outlined"
                            disabled={isBusy}
                            startIcon={<RefreshRounded sx={{ fontSize: 15 }} />}
                            onClick={() => void handleReloadLocal(mod)}
                          >
                            {t('layout.extensions.actions.reload')}
                          </Button>
                        )}
                      </Box>

                      <Box
                        sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}
                      >
                        <Tooltip
                          title={t('layout.extensions.actions.export')}
                          arrow
                        >
                          <IconButton
                            size="small"
                            disabled={isBusy}
                            onClick={() => void handleExport(mod)}
                          >
                            <DownloadOutlined fontSize="small" />
                          </IconButton>
                        </Tooltip>
                        <Tooltip
                          title={t('layout.extensions.actions.uninstall')}
                          arrow
                        >
                          <IconButton
                            size="small"
                            color="error"
                            disabled={isBusy}
                            onClick={() => {
                              setPurgeStorage(false)
                              setUninstallTarget(mod)
                            }}
                          >
                            <DeleteOutlineRounded fontSize="small" />
                          </IconButton>
                        </Tooltip>
                      </Box>
                    </Box>
                  </Box>
                </Grid>
              )
            })}
          </Grid>
        )}
      </Box>

      {pendingInstall && (
        <ExtensionInstallDialog
          preview={pendingInstall.preview}
          submitting={installing}
          onConfirm={() => void handleConfirmInstall()}
          onCancel={() => setPendingInstall(null)}
        />
      )}

      {uninstallTarget && (
        <Dialog
          open
          onClose={uninstalling ? undefined : () => setUninstallTarget(null)}
          maxWidth="xs"
          fullWidth
        >
          <DialogTitle>
            {t('layout.extensions.uninstallDialog.title')}
          </DialogTitle>
          <DialogContent
            sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
          >
            <Typography sx={{ fontSize: 13, color: 'text.secondary' }}>
              {t('layout.extensions.uninstallDialog.message', {
                name: getLocalizedName(uninstallTarget),
              })}
            </Typography>
            <FormControlLabel
              control={
                <Checkbox
                  size="small"
                  checked={purgeStorage}
                  onChange={(_, checked) => setPurgeStorage(checked)}
                />
              }
              label={
                <Typography sx={{ fontSize: 13 }}>
                  {t('layout.extensions.uninstallDialog.purgeStorage')}
                </Typography>
              }
            />
          </DialogContent>
          <DialogActions>
            <Button
              onClick={() => setUninstallTarget(null)}
              disabled={uninstalling}
            >
              {t('shared.actions.cancel')}
            </Button>
            <Button
              variant="contained"
              color="error"
              disableElevation
              disabled={uninstalling}
              onClick={() => void handleConfirmUninstall()}
            >
              {t('layout.extensions.uninstallDialog.confirm')}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </BasePage>
  )
}

export default ExtensionsPage
