import {
  CheckRounded,
  CloudUploadOutlined,
  DnsOutlined,
  EditOutlined,
  EventOutlined,
  HelpOutlineRounded,
  LaunchOutlined,
  SpeedOutlined,
  StorageOutlined,
  UpdateOutlined,
} from '@mui/icons-material'
import {
  Box,
  Button,
  IconButton,
  LinearProgress,
  Link,
  Stack,
  TextField,
  Tooltip,
  Typography,
  alpha,
  keyframes,
  useTheme,
} from '@mui/material'
import { useLockFn } from 'ahooks'
import dayjs from 'dayjs'
import { useCallback, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'

import { useAppRefreshers, useProxiesData } from '@/providers/app-data-context'
import { updateProfile } from '@/services/cmds'
import { mutate } from '@/services/mutate'
import { showNotice } from '@/services/notice-service'
import { isValidUrl } from '@/utils/network'
import { openExternalUrl } from '@/utils/open-external-url'
import parseTraffic from '@/utils/parse-traffic'

import { EnhancedCard } from './enhanced-card'

// 定义旋转动画
const round = keyframes`
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
`

// 辅助函数解析URL和过期时间
const parseUrl = (url?: string) => {
  if (!url) return '-'
  if (isValidUrl(url)) return new URL(url).host
  return 'local'
}

const parseExpire = (expire?: number) => {
  if (!expire) return '-'
  return dayjs(expire * 1000).format('YYYY-MM-DD')
}

const openProfileHome = (url: string) => {
  void openExternalUrl(url).catch(showNotice.error)
}

const formatTrafficLabel = (bytes: number) => {
  const [val, unit] = parseTraffic(Math.max(0, bytes))
  return unit ? `${val} ${unit}` : String(val)
}

const unitToBytes = (value: number, unitRaw: string): number => {
  const u = unitRaw.trim().toUpperCase()
  const KB = 1024
  const MB = KB * 1024
  const GB = MB * 1024
  const TB = GB * 1024
  if (u.startsWith('T')) return value * TB
  if (u.startsWith('G')) return value * GB
  if (u.startsWith('M')) return value * MB
  if (u.startsWith('K')) return value * KB
  return value
}

interface ParsedProxyQuota {
  remainBytes: number | null
  usedBytes: number | null
  totalBytes: number | null
  remainTimeText: string | null
  remainDays: number | null
  resetDaysText: string | null
  expireDateText: string | null
}

// Parse quota / expiration info embedded in subscription info proxy nodes
const parseQuotaFromProxyNames = (names: string[]): ParsedProxyQuota => {
  let remainBytes: number | null = null
  let usedBytes: number | null = null
  let totalBytes: number | null = null
  let remainTimeText: string | null = null
  let remainDays: number | null = null
  let resetDaysText: string | null = null
  let expireDateText: string | null = null

  for (const raw of names) {
    const name = raw.trim()
    if (!name) continue

    // Pattern: "流量: 60.25 GB / 100 GB" or "剩余: 60.25GB / 100GB"
    const fracMatch = name.match(
      /(?:剩余流量|流量剩余|可用流量|已用流量|流量)[^0-9]*([0-9]+(?:\.[0-9]+)?)\s*(TB|GB|MB|KB|T|G|M|K)\s*\/\s*([0-9]+(?:\.[0-9]+)?)\s*(TB|GB|MB|KB|T|G|M|K)/i,
    )
    if (fracMatch) {
      const firstVal = unitToBytes(parseFloat(fracMatch[1]), fracMatch[2])
      const secondVal = unitToBytes(parseFloat(fracMatch[3]), fracMatch[4])
      if (
        Number.isFinite(firstVal) &&
        Number.isFinite(secondVal) &&
        secondVal > 0
      ) {
        if (name.includes('已用')) {
          usedBytes = firstVal
          totalBytes = secondVal
          remainBytes = Math.max(0, secondVal - firstVal)
        } else {
          remainBytes = firstVal
          totalBytes = secondVal
        }
      }
    }

    // Pattern: "剩余流量：60.25 GB" / "可用流量: 128 GB"
    if (remainBytes === null) {
      const remMatch = name.match(
        /(?:剩余流量|流量剩余|可用流量|剩余可用)[^0-9]*([0-9]+(?:\.[0-9]+)?)\s*(TB|GB|MB|KB|T|G|M|K)/i,
      )
      if (remMatch) {
        const val = unitToBytes(parseFloat(remMatch[1]), remMatch[2])
        if (Number.isFinite(val)) remainBytes = val
      }
    }

    // Pattern: "已用流量：39.75 GB"
    if (usedBytes === null) {
      const usedMatch = name.match(
        /(?:已用流量|流量已用|已使用)[^0-9]*([0-9]+(?:\.[0-9]+)?)\s*(TB|GB|MB|KB|T|G|M|K)/i,
      )
      if (usedMatch) {
        const val = unitToBytes(parseFloat(usedMatch[1]), usedMatch[2])
        if (Number.isFinite(val)) usedBytes = val
      }
    }

    // Pattern: "总流量：100 GB" / "套餐流量：200GB"
    if (totalBytes === null) {
      const totMatch = name.match(
        /(?:总流量|套餐流量|每月流量|总计流量)[^0-9]*([0-9]+(?:\.[0-9]+)?)\s*(TB|GB|MB|KB|T|G|M|K)/i,
      )
      if (totMatch) {
        const val = unitToBytes(parseFloat(totMatch[1]), totMatch[2])
        if (Number.isFinite(val) && val > 0) totalBytes = val
      }
    }

    // Pattern: "距离下次重置剩余：13 天"
    if (resetDaysText === null && name.includes('重置')) {
      const resetMatch = name.match(/重置(?:剩余)?[^0-9]*(\d+)\s*天/)
      if (resetMatch) {
        resetDaysText = `${resetMatch[1]} 天后重置`
      }
    }

    // Pattern: "剩余: 201天12小时41分钟" / "剩余时长: 30天" (excluding reset countdown)
    if (remainTimeText === null && !name.includes('重置')) {
      const timeMatch = name.match(
        /(?:剩余(?:时间|时长)?|有效(?:期)?剩余)\s*[:：]?\s*(\d+)\s*天(?:\s*(\d+)\s*(?:小时|时))?(?:\s*(\d+)\s*分(?:钟)?)?/,
      )
      if (timeMatch) {
        const d = parseInt(timeMatch[1], 10)
        const h = timeMatch[2] ? parseInt(timeMatch[2], 10) : 0
        const m = timeMatch[3] ? parseInt(timeMatch[3], 10) : 0
        remainDays = d + h / 24 + m / 1440
        remainTimeText = `${d}天${timeMatch[2] ? `${h}小时` : ''}${timeMatch[3] ? `${m}分钟` : ''}`
      }
    }

    // Pattern: "套餐到期：2027-10-28" / "过期时间: 2027/10/28"
    if (expireDateText === null) {
      const expMatch = name.match(
        /(?:套餐到期|到期时间|过期时间|有效期至?|到期)\s*[:：]?\s*(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/,
      )
      if (expMatch) {
        expireDateText = expMatch[1].replace(/[/.]/g, '-')
      }
    }
  }

  if (totalBytes === null && remainBytes !== null && usedBytes !== null) {
    totalBytes = remainBytes + usedBytes
  }
  if (remainBytes === null && totalBytes !== null && usedBytes !== null) {
    remainBytes = Math.max(0, totalBytes - usedBytes)
  }

  return {
    remainBytes,
    usedBytes,
    totalBytes,
    remainTimeText,
    remainDays,
    resetDaysText,
    expireDateText,
  }
}

const CUSTOM_QUOTA_STORAGE_PREFIX = 'verge_scale_profile_quota_total_'

type ProfileItem = IProfileItem

interface HomeProfileCardProps {
  current: ProfileItem | null | undefined
  onProfileUpdated?: () => void
}

// 提取独立组件减少主组件复杂度
const ProfileDetails = ({
  current,
  onUpdateProfile,
  updating,
}: {
  current: ProfileItem
  onUpdateProfile: () => void
  updating: boolean
}) => {
  const { t } = useTranslation()
  const theme = useTheme()
  const { proxyView } = useProxiesData()

  const storageKey = `${CUSTOM_QUOTA_STORAGE_PREFIX}${current.uid ?? 'default'}`
  const [customTotal, setCustomTotal] = useState<number | null>(() => {
    try {
      const raw = localStorage.getItem(storageKey)
      if (!raw) return null
      const num = parseFloat(raw)
      return Number.isFinite(num) && num > 0 ? num : null
    } catch {
      return null
    }
  })
  const [editingTotal, setEditingTotal] = useState(false)
  const [totalInput, setTotalInput] = useState('')

  const parsedProxyQuota = useMemo(() => {
    if (!proxyView?.records) return null
    return parseQuotaFromProxyNames(
      Object.values(proxyView.records).map((node) => node.name),
    )
  }, [proxyView])

  const providerSubInfo = useMemo(() => {
    if (!proxyView?.providers?.length) return null
    return (
      proxyView.providers.find(
        (p) => p.subscriptionInfo && p.subscriptionInfo.total > 0,
      )?.subscriptionInfo ?? null
    )
  }, [proxyView])

  const quotaView = useMemo(() => {
    const customTotalBytes = customTotal
      ? customTotal * 1024 * 1024 * 1024
      : null

    // 1. Official Subscription-Userinfo header (current.extra) or proxy-provider subscriptionInfo
    const headerInfo =
      current.extra && current.extra.total > 0 ? current.extra : providerSubInfo
    if (headerInfo && headerInfo.total > 0) {
      const rawUsed = (headerInfo.upload || 0) + (headerInfo.download || 0)
      const displayUsed = Math.max(0, rawUsed)
      const remain = Math.max(0, headerInfo.total - rawUsed)
      const effectiveTotal = customTotalBytes ?? headerInfo.total
      const pct =
        effectiveTotal > 0
          ? Math.max(0, Math.round((remain / effectiveTotal) * 100))
          : 0
      return {
        kind: 'traffic' as const,
        source: 'native' as const,
        valueText: `${formatTrafficLabel(remain)} / ${formatTrafficLabel(effectiveTotal)}`,
        tooltip: customTotalBytes
          ? `订阅原生提供 · 已用 ${formatTrafficLabel(displayUsed)} / 常规总量 ${formatTrafficLabel(effectiveTotal)}（订阅原总计 ${formatTrafficLabel(headerInfo.total)}）`
          : `订阅原生提供 · 已用 ${formatTrafficLabel(displayUsed)} / 总计 ${formatTrafficLabel(effectiveTotal)}`,
        remainPercent: pct,
        canSetCustomTotal: true,
        hasAutoTotal: true,
        customUnit: 'GB',
        expireText:
          headerInfo.expire > 0 ? parseExpire(headerInfo.expire) : null,
        resetText: parsedProxyQuota?.resetDaysText ?? null,
      }
    }

    // 2. Info nodes embedded in YAML proxies (e.g. "剩余流量：60.25 GB")
    if (parsedProxyQuota && parsedProxyQuota.remainBytes !== null) {
      const remain = parsedProxyQuota.remainBytes
      const effectiveTotal = customTotalBytes ?? parsedProxyQuota.totalBytes
      const pct =
        effectiveTotal && effectiveTotal > 0
          ? Math.max(0, Math.round((remain / effectiveTotal) * 100))
          : null
      return {
        kind: 'traffic' as const,
        source: 'parsed' as const,
        valueText: effectiveTotal
          ? `${formatTrafficLabel(remain)} / ${formatTrafficLabel(effectiveTotal)}`
          : formatTrafficLabel(remain),
        tooltip:
          customTotalBytes && parsedProxyQuota.totalBytes
            ? `节点解析 · 剩余 ${formatTrafficLabel(remain)} / 常规总量 ${formatTrafficLabel(customTotalBytes)}（节点原总计 ${formatTrafficLabel(parsedProxyQuota.totalBytes)}）`
            : effectiveTotal
              ? `节点解析 · 剩余 ${formatTrafficLabel(remain)} / 套餐总量 ${formatTrafficLabel(effectiveTotal)}`
              : '节点解析 · 该订阅仅在节点名中返回剩余流量，点击右侧可设置套餐总量(GB)以显示百分比',
        remainPercent: pct,
        canSetCustomTotal: true,
        hasAutoTotal: parsedProxyQuota.totalBytes !== null,
        customUnit: 'GB',
        expireText:
          (current.extra?.expire && current.extra.expire > 0
            ? parseExpire(current.extra.expire)
            : null) ?? parsedProxyQuota.expireDateText,
        resetText: parsedProxyQuota.resetDaysText,
      }
    }

    // 3. Time-only subscription info node (e.g. "剩余: 201天12小时41分钟")
    if (
      parsedProxyQuota &&
      parsedProxyQuota.remainTimeText &&
      parsedProxyQuota.remainDays !== null
    ) {
      const pct =
        customTotal && customTotal > 0
          ? Math.max(
              0,
              Math.round((parsedProxyQuota.remainDays / customTotal) * 100),
            )
          : null
      return {
        kind: 'time' as const,
        source: 'parsed' as const,
        valueText: customTotal
          ? `${parsedProxyQuota.remainTimeText} / ${customTotal}天`
          : parsedProxyQuota.remainTimeText,
        tooltip: customTotal
          ? `节点解析 · 剩余 ${parsedProxyQuota.remainTimeText} / 总周期 ${customTotal} 天`
          : '节点解析 · 该订阅按时长计费且未返回总天数，点击右侧可设置套餐总天数(如 365)以显示百分比',
        remainPercent: pct,
        canSetCustomTotal: true,
        hasAutoTotal: false,
        customUnit: '天',
        expireText:
          (current.extra?.expire && current.extra.expire > 0
            ? parseExpire(current.extra.expire)
            : null) ?? parsedProxyQuota.expireDateText,
        resetText: parsedProxyQuota.resetDaysText,
      }
    }

    // 4. Subscription provides no quota info
    return {
      kind: 'none' as const,
      source: 'none' as const,
      valueText: '当前订阅未提供',
      tooltip: '当前订阅未返回 Subscription-Userinfo 流量头或余量节点',
      remainPercent: null as number | null,
      canSetCustomTotal: false,
      hasAutoTotal: false,
      customUnit: 'GB',
      expireText:
        (current.extra?.expire && current.extra.expire > 0
          ? parseExpire(current.extra.expire)
          : null) ??
        parsedProxyQuota?.expireDateText ??
        null,
      resetText: parsedProxyQuota?.resetDaysText ?? null,
    }
  }, [current.extra, providerSubInfo, parsedProxyQuota, customTotal])

  const barAccentColor =
    quotaView.source === 'native'
      ? theme.palette.primary.main
      : quotaView.source === 'parsed'
        ? theme.palette.success.main
        : theme.palette.text.disabled

  const barTrackColor =
    quotaView.remainPercent === null
      ? theme.palette.mode === 'dark'
        ? 'rgba(255,255,255,0.16)'
        : 'rgba(0,0,0,0.12)'
      : quotaView.source === 'native'
        ? alpha(theme.palette.primary.main, 0.16)
        : alpha(theme.palette.success.main, 0.16)

  const legendTooltipContent = (
    <Box
      sx={{
        p: 0.4,
        maxWidth: 280,
        display: 'flex',
        flexDirection: 'column',
        gap: 0.7,
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.8 }}>
        <Box
          sx={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            bgcolor: theme.palette.primary.main,
            mt: 0.55,
            flexShrink: 0,
          }}
        />
        <Typography
          variant="caption"
          sx={{ color: 'inherit', lineHeight: 1.45 }}
        >
          <b>蓝色条</b>：订阅原生提供（机场通过标准 Subscription-Userinfo
          流量头直接返回已用与总量，自动计算余量）
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.8 }}>
        <Box
          sx={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            bgcolor: theme.palette.success.main,
            mt: 0.55,
            flexShrink: 0,
          }}
        />
        <Typography
          variant="caption"
          sx={{ color: 'inherit', lineHeight: 1.45 }}
        >
          <b>绿色条</b>
          ：节点智能解析（订阅未带标准流量头时，自动识别节点名里的剩余流量或时长，可手动填总量计算百分比）
        </Typography>
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.8 }}>
        <Box
          sx={{
            width: 8,
            height: 8,
            borderRadius: '50%',
            bgcolor: '#9e9e9e',
            mt: 0.55,
            flexShrink: 0,
          }}
        />
        <Typography
          variant="caption"
          sx={{ color: 'inherit', lineHeight: 1.45 }}
        >
          <b>灰色条</b>
          ：暂无百分比（当前订阅未返回余量信息，或尚未填写套餐总量，显示 --%）
        </Typography>
      </Box>
      <Typography
        variant="caption"
        sx={{
          color: 'inherit',
          opacity: 0.82,
          borderTop: '1px solid rgba(255,255,255,0.18)',
          pt: 0.5,
          lineHeight: 1.4,
        }}
      >
        当前：{quotaView.tooltip}
      </Typography>
    </Box>
  )

  const handleSaveCustomTotal = () => {
    const trimmed = totalInput.trim()
    if (!trimmed) {
      try {
        localStorage.removeItem(storageKey)
      } catch {}
      setCustomTotal(null)
      setEditingTotal(false)
      return
    }
    const parsed = parseFloat(trimmed)
    if (Number.isFinite(parsed) && parsed > 0) {
      try {
        localStorage.setItem(storageKey, String(parsed))
      } catch {}
      setCustomTotal(parsed)
    }
    setEditingTotal(false)
  }

  return (
    <Box>
      <Stack spacing={1.8}>
        {current.url && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <DnsOutlined fontSize="small" color="action" />
            <Typography
              variant="body2"
              color="text.secondary"
              noWrap
              sx={{ display: 'flex', alignItems: 'center' }}
            >
              <span style={{ flexShrink: 0 }}>{t('shared.labels.from')}: </span>
              {current.home ? (
                <Link
                  component="button"
                  onClick={() => current.home && openProfileHome(current.home)}
                  sx={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    minWidth: 0,
                    maxWidth: 'calc(100% - 40px)',
                    ml: 0.5,
                    fontWeight: 'medium',
                  }}
                  title={parseUrl(current.url)}
                >
                  <Typography
                    component="span"
                    sx={{
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    {parseUrl(current.url)}
                  </Typography>
                  <LaunchOutlined
                    fontSize="inherit"
                    sx={{
                      ml: 0.5,
                      fontSize: '0.8rem',
                      opacity: 0.7,
                      flexShrink: 0,
                    }}
                  />
                </Link>
              ) : (
                <Typography
                  component="span"
                  sx={{
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    minWidth: 0,
                    flex: 1,
                    ml: 0.5,
                    fontWeight: 'medium',
                  }}
                  title={parseUrl(current.url)}
                >
                  {parseUrl(current.url)}
                </Typography>
              )}
            </Typography>
          </Stack>
        )}

        {current.updated && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <UpdateOutlined
              fontSize="small"
              color="action"
              sx={{
                cursor: 'pointer',
                animation: updating ? `${round} 1.5s linear infinite` : 'none',
              }}
              onClick={onUpdateProfile}
            />
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ cursor: 'pointer' }}
              onClick={onUpdateProfile}
            >
              {t('shared.labels.updateTime')}:{' '}
              <Box component="span" sx={{ fontWeight: 'medium' }}>
                {dayjs(current.updated * 1000).format('YYYY-MM-DD HH:mm')}
              </Box>
            </Typography>
          </Stack>
        )}

        {/* Unified Remaining Quota Bar (Blue = Native Header, Green = Parsed Node) + Circle Help Legend */}
        <Box>
          <Stack
            direction="row"
            spacing={1}
            sx={{
              alignItems: 'center',
              justifyContent: 'space-between',
              mb: 0.8,
            }}
          >
            <Tooltip title={quotaView.tooltip} arrow placement="top">
              <Stack
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center', minWidth: 0, flex: 1 }}
              >
                <SpeedOutlined
                  fontSize="small"
                  sx={{
                    color:
                      quotaView.source !== 'none'
                        ? barAccentColor
                        : 'action.active',
                    flexShrink: 0,
                  }}
                />
                <Typography variant="body2" color="text.secondary" noWrap>
                  剩余余量:{' '}
                  <Box
                    component="span"
                    sx={{
                      fontWeight: 'medium',
                      color:
                        quotaView.kind !== 'none'
                          ? 'text.primary'
                          : 'text.disabled',
                    }}
                  >
                    {quotaView.valueText}
                  </Box>
                </Typography>
              </Stack>
            </Tooltip>

            {quotaView.canSetCustomTotal && !editingTotal && (
              <Tooltip
                title={
                  customTotal || quotaView.hasAutoTotal
                    ? `设置常规套餐总${quotaView.customUnit}（如正常 100GB、活动给到 150GB 时显示 150%；留空恢复自动）`
                    : `设置套餐总${quotaView.customUnit}以显示百分比`
                }
                arrow
              >
                <Link
                  component="button"
                  underline="hover"
                  onClick={() => {
                    setTotalInput(customTotal ? String(customTotal) : '')
                    setEditingTotal(true)
                  }}
                  sx={{
                    fontSize: 12,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 0.3,
                    flexShrink: 0,
                    color: barAccentColor,
                  }}
                >
                  <EditOutlined sx={{ fontSize: 13 }} />
                  {customTotal || quotaView.hasAutoTotal
                    ? '改总量'
                    : `设总${quotaView.customUnit}`}
                </Link>
              </Tooltip>
            )}

            {editingTotal && (
              <Stack
                direction="row"
                spacing={0.5}
                sx={{ alignItems: 'center', flexShrink: 0 }}
              >
                <TextField
                  size="small"
                  type="number"
                  placeholder={
                    quotaView.customUnit === 'GB' ? '如 100' : '如 365'
                  }
                  value={totalInput}
                  onChange={(e) => setTotalInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveCustomTotal()
                    if (e.key === 'Escape') setEditingTotal(false)
                  }}
                  autoFocus
                  slotProps={{
                    htmlInput: {
                      min: 1,
                      style: { padding: '2px 6px', fontSize: 12, width: 64 },
                    },
                  }}
                />
                <Typography variant="caption" color="text.secondary">
                  {quotaView.customUnit}
                </Typography>
                <IconButton
                  size="small"
                  color="success"
                  onClick={handleSaveCustomTotal}
                  sx={{ p: 0.3 }}
                >
                  <CheckRounded sx={{ fontSize: 16 }} />
                </IconButton>
              </Stack>
            )}
          </Stack>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <LinearProgress
              variant="determinate"
              value={Math.max(0, Math.min(100, quotaView.remainPercent ?? 0))}
              sx={{
                flex: 1,
                height: 8,
                borderRadius: 4,
                backgroundColor: barTrackColor,
                '& .MuiLinearProgress-bar': {
                  borderRadius: 4,
                  backgroundColor: barAccentColor,
                },
              }}
            />
            <Typography
              variant="caption"
              sx={{
                fontFamily: 'monospace',
                fontVariantNumeric: 'tabular-nums',
                fontWeight: 700,
                minWidth: 42,
                whiteSpace: 'nowrap',
                textAlign: 'right',
                color:
                  quotaView.remainPercent !== null
                    ? barAccentColor
                    : 'text.disabled',
              }}
            >
              {quotaView.remainPercent !== null
                ? `${quotaView.remainPercent}%`
                : '--%'}
            </Typography>
            <Tooltip title={legendTooltipContent} arrow placement="top">
              <HelpOutlineRounded
                sx={{
                  fontSize: 15,
                  color: 'text.secondary',
                  cursor: 'help',
                  flexShrink: 0,
                  opacity: 0.78,
                  transition: 'opacity 0.15s',
                  '&:hover': { opacity: 1, color: 'text.primary' },
                }}
              />
            </Tooltip>
          </Box>
        </Box>

        {(quotaView.expireText || quotaView.resetText) && (
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
            <EventOutlined fontSize="small" color="action" />
            <Typography variant="body2" color="text.secondary" noWrap>
              {quotaView.expireText ? `${t('shared.labels.expireTime')}: ` : ''}
              <Box component="span" sx={{ fontWeight: 'medium' }}>
                {[quotaView.expireText, quotaView.resetText]
                  .filter(Boolean)
                  .join(' · ')}
              </Box>
            </Typography>
          </Stack>
        )}
      </Stack>
    </Box>
  )
}

// 提取空配置组件
const EmptyProfile = ({ onClick }: { onClick: () => void }) => {
  const { t } = useTranslation()

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        py: 2.4,
        cursor: 'pointer',
        '&:hover': { bgcolor: 'action.hover' },
        borderRadius: 2,
      }}
      onClick={onClick}
    >
      <CloudUploadOutlined
        sx={{ fontSize: 60, color: 'primary.main', mb: 2 }}
      />
      <Typography variant="h6" gutterBottom>
        {t('profiles.page.actions.import')} {t('profiles.page.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('profiles.components.card.labels.clickToImport')}
      </Typography>
    </Box>
  )
}

export const HomeProfileCard = ({
  current,
  onProfileUpdated,
}: HomeProfileCardProps) => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { refreshAll } = useAppRefreshers()

  // 更新当前订阅
  const [updating, setUpdating] = useState(false)

  const onUpdateProfile = useLockFn(async () => {
    if (!current?.uid) return

    setUpdating(true)
    try {
      await mutate(
        () => updateProfile(current.uid!, current.option ?? undefined),
        {
          id: `update-profile:${current.uid}`,
          errorNotice: false,
        },
      )
      onProfileUpdated?.()

      // 刷新首页数据
      refreshAll()
    } catch (err) {
      showNotice.error(err, 3000)
    } finally {
      setUpdating(false)
    }
  })

  // 导航到订阅页面
  const goToProfiles = useCallback(() => {
    navigate('/profile')
  }, [navigate])

  // 卡片标题
  const cardTitle = useMemo(() => {
    if (!current) return t('profiles.page.title')

    if (!current.home) return current.name

    return (
      <Link
        component="button"
        variant="h6"
        onClick={() => current.home && openProfileHome(current.home)}
        sx={{
          color: 'inherit',
          textDecoration: 'none',
          display: 'flex',
          alignItems: 'center',
          minWidth: 0,
          maxWidth: '100%',
          fontWeight: 'medium',
          fontSize: 18,
          '& > span': {
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            flex: 1,
          },
        }}
        title={current.name!}
      >
        <span>{current.name}</span>
        <LaunchOutlined
          fontSize="inherit"
          sx={{
            ml: 0.5,
            fontSize: '0.8rem',
            opacity: 0.7,
            flexShrink: 0,
          }}
        />
      </Link>
    )
  }, [current, t])

  // 卡片操作按钮
  const cardAction = useMemo(() => {
    if (!current) return null

    return (
      <Button
        variant="outlined"
        size="small"
        onClick={goToProfiles}
        endIcon={<StorageOutlined fontSize="small" />}
        sx={{ borderRadius: 1.5 }}
      >
        {t('layout.components.navigation.tabs.profiles')}
      </Button>
    )
  }, [current, goToProfiles, t])

  return (
    <EnhancedCard
      title={cardTitle}
      icon={<CloudUploadOutlined />}
      iconColor="info"
      action={cardAction}
    >
      {current ? (
        <ProfileDetails
          key={current.uid ?? 'default'}
          current={current}
          onUpdateProfile={onUpdateProfile}
          updating={updating}
        />
      ) : (
        <EmptyProfile onClick={goToProfiles} />
      )}
    </EnhancedCard>
  )
}
