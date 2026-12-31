import { ErrorOutlineRounded, RefreshRounded } from '@mui/icons-material'
import {
  Box,
  Button,
  CircularProgress,
  Typography,
  useTheme,
} from '@mui/material'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { BaseErrorBoundary } from '@/components/base'
import { extGetEntryUrl, type InstalledExtension } from '@/services/cmds'
import {
  attachModBridge,
  postModBridgeEvent,
  type ModBridgeInitPayload,
  type ModBridgeTheme,
  type ModSlot,
} from '@/services/extensions-bridge'
import { errorDetail } from '@/services/notice-service'
import { version as appVersion } from '@root/package.json'

interface ModSandboxFrameProps {
  mod: InstalledExtension
  slot: ModSlot
  height?: number | string
  onOpenFullPage?: (modId: string) => void
}

interface ResolvedEntry {
  requestKey: string
  url: string | null
  error: string | null
}

const isZhLocale = (lang: string) => lang.toLowerCase().startsWith('zh')

const resolveFrameTitle = (
  mod: InstalledExtension,
  slot: ModSlot,
  lang: string,
): string => {
  const zh = isZhLocale(lang)
  if (slot === 'homeCard' && mod.manifest.contributions.homeCard) {
    const hc = mod.manifest.contributions.homeCard
    return (zh && hc.titleZh) || hc.title
  }
  if (slot === 'page' && mod.manifest.contributions.page) {
    const page = mod.manifest.contributions.page
    return (zh && page.titleZh) || page.title
  }
  return (zh && mod.manifest.nameZh) || mod.manifest.name
}

const ModSandboxFrameInner = ({
  mod,
  slot,
  height = '100%',
  onOpenFullPage,
}: ModSandboxFrameProps) => {
  const theme = useTheme()
  const { t, i18n } = useTranslation()
  const isDark = theme.palette.mode === 'dark'

  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [retryTick, setRetryTick] = useState(0)
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [iframeErrorKey, setIframeErrorKey] = useState<string | null>(null)

  const requestKey = `${mod.id}:${slot}:${mod.revision}:${retryTick}`
  const [entryState, setEntryState] = useState<ResolvedEntry>({
    requestKey: '',
    url: null,
    error: null,
  })

  const bridgeTheme = useMemo<ModBridgeTheme>(
    () => ({
      mode: isDark ? 'dark' : 'light',
      primary: theme.palette.primary.main,
      secondary: theme.palette.secondary.main,
      background: isDark ? '#1E1F27' : '#F5F5F5',
      surface: isDark ? '#282A36' : '#FFFFFF',
      textPrimary: theme.palette.text.primary,
      textSecondary: theme.palette.text.secondary,
      divider: theme.palette.divider,
    }),
    [
      isDark,
      theme.palette.divider,
      theme.palette.primary.main,
      theme.palette.secondary.main,
      theme.palette.text.primary,
      theme.palette.text.secondary,
    ],
  )

  const initPayload = useMemo<ModBridgeInitPayload>(
    () => ({
      modId: mod.id,
      slot,
      theme: bridgeTheme,
      locale: i18n.language || 'zh',
      scaleVersion: appVersion,
      permissions: mod.manifest.permissions,
    }),
    [bridgeTheme, i18n.language, mod.id, mod.manifest.permissions, slot],
  )

  const initPayloadRef = useRef<ModBridgeInitPayload>(initPayload)
  const onOpenFullPageRef = useRef(onOpenFullPage)

  useEffect(() => {
    initPayloadRef.current = initPayload
  }, [initPayload])

  useEffect(() => {
    onOpenFullPageRef.current = onOpenFullPage
  }, [onOpenFullPage])

  useEffect(() => {
    let active = true
    extGetEntryUrl(mod.id, slot)
      .then((url) => {
        if (!active) return
        setEntryState({ requestKey, url, error: null })
      })
      .catch((err) => {
        if (!active) return
        setEntryState({
          requestKey,
          url: null,
          error: errorDetail(err) || t('layout.extensions.sandbox.loadFailed'),
        })
      })

    return () => {
      active = false
    }
  }, [mod.id, requestKey, slot, t])

  useEffect(() => {
    return attachModBridge({
      getIframeWindow: () => iframeRef.current?.contentWindow ?? null,
      getInitPayload: () => initPayloadRef.current,
      onReady: () => {
        setLoadedKey(requestKey)
      },
      onOpenFullPage: (modId) => {
        onOpenFullPageRef.current?.(modId)
      },
    })
  }, [requestKey])

  const entryReady = entryState.requestKey === requestKey
  const entryUrl = entryReady ? entryState.url : null
  const entryError = entryReady ? entryState.error : null
  const isIframeReady = loadedKey === requestKey
  const hasIframeError = iframeErrorKey === requestKey
  const showError = Boolean(entryError) || hasIframeError
  const showLoading = !showError && (!entryUrl || !isIframeReady)

  useEffect(() => {
    if (!isIframeReady) return
    postModBridgeEvent(
      iframeRef.current?.contentWindow ?? null,
      'theme',
      bridgeTheme,
    )
  }, [bridgeTheme, isIframeReady])

  useEffect(() => {
    if (!isIframeReady) return
    postModBridgeEvent(iframeRef.current?.contentWindow ?? null, 'locale', {
      locale: i18n.language || 'zh',
    })
  }, [i18n.language, isIframeReady])

  const handleRetry = () => {
    setIframeErrorKey(null)
    setLoadedKey(null)
    setRetryTick((prev) => prev + 1)
  }

  const handleIframeLoad = () => {
    setLoadedKey(requestKey)
    postModBridgeEvent(
      iframeRef.current?.contentWindow ?? null,
      'init',
      initPayloadRef.current,
    )
  }

  const handleIframeError = () => {
    setIframeErrorKey(requestKey)
  }

  const frameTitle = resolveFrameTitle(mod, slot, i18n.language || 'zh')

  return (
    <Box
      sx={{
        position: 'relative',
        width: '100%',
        height,
        minHeight: typeof height === 'number' ? height : 240,
        bgcolor:
          slot === 'homeCard'
            ? isDark
              ? '#282A36'
              : '#FFFFFF'
            : 'transparent',
        overflow: 'hidden',
      }}
    >
      {entryUrl && !showError && (
        <Box
          component="iframe"
          key={requestKey}
          ref={iframeRef}
          src={entryUrl}
          title={frameTitle}
          sandbox="allow-scripts allow-forms"
          referrerPolicy="no-referrer"
          onLoad={handleIframeLoad}
          onError={handleIframeError}
          sx={{
            display: 'block',
            width: '100%',
            height: '100%',
            border: 0,
            opacity: isIframeReady ? 1 : 0,
            transition: 'opacity 140ms ease',
          }}
        />
      )}

      {showLoading && (
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 1.25,
            color: 'text.secondary',
            pointerEvents: 'none',
          }}
        >
          <CircularProgress size={18} thickness={4} />
          <Typography variant="body2" sx={{ fontSize: 13 }}>
            {t('layout.extensions.sandbox.loading')}
          </Typography>
        </Box>
      )}

      {showError && (
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 1,
            p: 2,
            textAlign: 'center',
          }}
        >
          <ErrorOutlineRounded color="error" sx={{ fontSize: 28 }} />
          <Typography
            variant="body2"
            sx={{ fontSize: 13, fontWeight: 600, color: 'text.primary' }}
          >
            {t('layout.extensions.sandbox.loadFailed')}
          </Typography>
          {entryError && (
            <Typography
              variant="caption"
              sx={{
                fontSize: 12,
                color: 'text.secondary',
                maxWidth: 420,
                wordBreak: 'break-word',
              }}
            >
              {entryError}
            </Typography>
          )}
          <Button
            size="small"
            variant="outlined"
            startIcon={<RefreshRounded />}
            onClick={handleRetry}
          >
            {t('layout.extensions.actions.retry')}
          </Button>
        </Box>
      )}
    </Box>
  )
}

export const ModSandboxFrame = (props: ModSandboxFrameProps) => (
  <BaseErrorBoundary>
    <ModSandboxFrameInner {...props} />
  </BaseErrorBoundary>
)
