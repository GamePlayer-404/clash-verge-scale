import {
  DashboardOutlined,
  ExtensionOutlined,
  InfoOutlined,
  SecurityOutlined,
  StorageOutlined,
  VerifiedUserOutlined,
  WebAssetOutlined,
} from '@mui/icons-material'
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Typography,
  alpha,
  useTheme,
} from '@mui/material'
import { useTranslation } from 'react-i18next'

import type { ExtensionPermission, ExtensionPreview } from '@/services/cmds'

interface ExtensionInstallDialogProps {
  preview: ExtensionPreview
  submitting: boolean
  onConfirm: () => void
  onCancel: () => void
}

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const permissionIcon = (perm: ExtensionPermission) => {
  switch (perm) {
    case 'runtime:read':
      return <InfoOutlined sx={{ fontSize: 16 }} />
    case 'mihomo:read':
      return <SecurityOutlined sx={{ fontSize: 16 }} />
    case 'storage':
      return <StorageOutlined sx={{ fontSize: 16 }} />
  }
}

export const ExtensionInstallDialog = ({
  preview,
  submitting,
  onConfirm,
  onCancel,
}: ExtensionInstallDialogProps) => {
  const theme = useTheme()
  const { t, i18n } = useTranslation()
  const isZh = (i18n.language || 'zh').toLowerCase().startsWith('zh')
  const { manifest } = preview

  const displayName = (isZh && manifest.nameZh) || manifest.name
  const displayDesc = (isZh && manifest.descriptionZh) || manifest.description
  const hasPage = Boolean(manifest.contributions.page)
  const hasHomeCard = Boolean(manifest.contributions.homeCard)

  const getPermissionCopy = (perm: ExtensionPermission) => {
    switch (perm) {
      case 'runtime:read':
        return {
          label: t('layout.extensions.permissions.runtimeRead.label'),
          desc: t('layout.extensions.permissions.runtimeRead.desc'),
        }
      case 'mihomo:read':
        return {
          label: t('layout.extensions.permissions.mihomoRead.label'),
          desc: t('layout.extensions.permissions.mihomoRead.desc'),
        }
      case 'storage':
        return {
          label: t('layout.extensions.permissions.storage.label'),
          desc: t('layout.extensions.permissions.storage.desc'),
        }
    }
  }

  return (
    <Dialog
      open
      onClose={submitting ? undefined : onCancel}
      maxWidth="sm"
      fullWidth
    >
      <DialogTitle sx={{ pb: 1.25 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <ExtensionOutlined color="primary" sx={{ fontSize: 20 }} />
          <Typography variant="h6" sx={{ fontSize: 16, fontWeight: 600 }}>
            {preview.alreadyInstalled
              ? t('layout.extensions.installDialog.upgradeTitle')
              : t('layout.extensions.installDialog.title')}
          </Typography>
        </Box>
      </DialogTitle>

      <DialogContent
        sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 1 }}
      >
        {preview.alreadyInstalled && (
          <Alert severity="info" variant="outlined" sx={{ py: 0.5 }}>
            {t('layout.extensions.installDialog.upgradeNotice', {
              existingVersion: preview.existingVersion ?? '-',
              nextVersion: manifest.version,
            })}
          </Alert>
        )}

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1 }}>
            <Typography sx={{ fontSize: 15, fontWeight: 600 }}>
              {displayName}
            </Typography>
            <Typography
              sx={{
                fontSize: 12,
                color: 'text.secondary',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              v{manifest.version}
            </Typography>
          </Box>
          <Typography
            sx={{ fontSize: 13, color: 'text.secondary', lineHeight: 1.5 }}
          >
            {displayDesc}
          </Typography>
        </Box>

        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
            gap: 1.5,
            p: 1.5,
            borderRadius: 1.5,
            bgcolor: alpha(theme.palette.text.primary, 0.04),
          }}
        >
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
              {t('layout.extensions.installDialog.author')}
            </Typography>
            <Typography
              noWrap
              sx={{ fontSize: 13, fontWeight: 500, mt: 0.25 }}
              title={manifest.author}
            >
              {manifest.author}
            </Typography>
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
              {t('layout.extensions.installDialog.id')}
            </Typography>
            <Typography
              noWrap
              sx={{
                fontSize: 13,
                fontWeight: 500,
                mt: 0.25,
                fontFamily: 'monospace',
              }}
              title={manifest.id}
            >
              {manifest.id}
            </Typography>
          </Box>
          <Box sx={{ minWidth: 0 }}>
            <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>
              {t('layout.extensions.installDialog.packageSize')}
            </Typography>
            <Typography
              noWrap
              sx={{
                fontSize: 13,
                fontWeight: 500,
                mt: 0.25,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {t('layout.extensions.installDialog.filesCount', {
                count: preview.fileCount,
                size: formatBytes(preview.totalBytes),
              })}
            </Typography>
          </Box>
        </Box>

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Typography
            sx={{ fontSize: 12, fontWeight: 600, color: 'text.secondary' }}
          >
            {t('layout.extensions.installDialog.contributions')}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
            {hasPage && (
              <Chip
                size="small"
                variant="outlined"
                icon={<WebAssetOutlined sx={{ fontSize: 15 }} />}
                label={t('layout.extensions.contributions.page')}
              />
            )}
            {hasHomeCard && (
              <Chip
                size="small"
                variant="outlined"
                icon={<DashboardOutlined sx={{ fontSize: 15 }} />}
                label={t('layout.extensions.contributions.homeCard')}
              />
            )}
          </Box>
        </Box>

        <Divider />

        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
          <Typography
            sx={{ fontSize: 12, fontWeight: 600, color: 'text.secondary' }}
          >
            {t('layout.extensions.installDialog.permissionsTitle')}
          </Typography>

          {manifest.permissions.length === 0 ? (
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                color: 'text.secondary',
                py: 0.5,
              }}
            >
              <VerifiedUserOutlined sx={{ fontSize: 16 }} />
              <Typography sx={{ fontSize: 13 }}>
                {t('layout.extensions.permissions.none')}
              </Typography>
            </Box>
          ) : (
            <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
              {manifest.permissions.map((perm) => {
                const copy = getPermissionCopy(perm)
                return (
                  <Box
                    key={perm}
                    sx={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: 1.25,
                      p: 1.25,
                      borderRadius: 1.5,
                      bgcolor: alpha(theme.palette.primary.main, 0.06),
                    }}
                  >
                    <Box
                      sx={{
                        color: 'primary.main',
                        mt: 0.25,
                        display: 'flex',
                        flexShrink: 0,
                      }}
                    >
                      {permissionIcon(perm)}
                    </Box>
                    <Box sx={{ minWidth: 0 }}>
                      <Box
                        sx={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 0.75,
                          flexWrap: 'wrap',
                        }}
                      >
                        <Typography sx={{ fontSize: 13, fontWeight: 600 }}>
                          {copy.label}
                        </Typography>
                        <Typography
                          component="code"
                          sx={{
                            fontSize: 11,
                            color: 'text.secondary',
                            fontFamily: 'monospace',
                          }}
                        >
                          {perm}
                        </Typography>
                      </Box>
                      <Typography
                        sx={{
                          fontSize: 12,
                          color: 'text.secondary',
                          mt: 0.25,
                          lineHeight: 1.45,
                        }}
                      >
                        {copy.desc}
                      </Typography>
                    </Box>
                  </Box>
                )
              })}
            </Box>
          )}

          <Typography
            sx={{
              fontSize: 12,
              color: 'text.secondary',
              mt: 0.5,
              lineHeight: 1.45,
            }}
          >
            {t('layout.extensions.installDialog.sandboxNote')}
          </Typography>
        </Box>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={onCancel} disabled={submitting}>
          {t('shared.actions.cancel')}
        </Button>
        <Button
          variant="contained"
          onClick={onConfirm}
          disabled={submitting}
          disableElevation
        >
          {preview.alreadyInstalled
            ? t('layout.extensions.installDialog.confirmUpdate')
            : t('layout.extensions.installDialog.confirm')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
