import {
  CloudDownloadRounded,
  ContentCopyRounded,
  FolderOpenRounded,
  KeyRounded,
  NetworkCheckRounded,
  PlayArrowRounded,
  QrCode2Rounded,
  RefreshRounded,
  StopRounded,
  WifiTetheringRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Card,
  Chip,
  CircularProgress,
  Dialog,
  DialogContent,
  DialogTitle,
  Divider,
  Grid,
  LinearProgress,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  useTheme,
} from '@mui/material'
import { QRCodeSVG } from 'qrcode.react'
import { useCallback, useEffect, useState } from 'react'

import { BasePage } from '@/components/base'
import {
  importProfile,
  relayHubGetOverview,
  relayHubOpenTarget,
  relayHubProbeEntries,
  relayHubRunUpdate,
  relayHubSaveToken,
  relayHubToggleSubServer,
  type RelayEntryProbe_Serialize,
  type RelayHubOverview,
} from '@/services/cmds'
import { showNotice } from '@/services/notice-service'

type QrKind = 'shadowrocket' | 'android' | 'lan_clash'

const RelayHubPage = () => {
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'

  const [overview, setOverview] = useState<RelayHubOverview | null>(null)
  const [entries, setEntries] = useState<RelayEntryProbe_Serialize[]>([])
  const [loadingOverview, setLoadingOverview] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [probing, setProbing] = useState(false)
  const [togglingSrv, setTogglingSrv] = useState(false)
  const [importing, setImporting] = useState(false)
  const [qrKind, setQrKind] = useState<QrKind>('shadowrocket')
  const [tokenInput, setTokenInput] = useState('')
  const [savingToken, setSavingToken] = useState(false)
  const [lastUpdateLog, setLastUpdateLog] = useState('')
  const [qrDialog, setQrDialog] = useState<{ title: string; url: string } | null>(null)

  const cardBg = isDark ? '#282a36' : '#ffffff'
  const cPrimary = theme.palette.primary.main
  const cGreen = theme.palette.success.main
  const cAmber = theme.palette.warning.main
  const cRed = theme.palette.error.main
  const cardTileSx = {
    boxSizing: 'border-box' as const,
    p: 2,
    borderRadius: 2,
    bgcolor: cardBg,
    border: '1px solid',
    borderColor: 'divider',
    height: '100%',
  }
  const kpiCardSx = {
    ...cardTileSx,
    display: 'flex',
    flexDirection: 'column' as const,
    justifyContent: 'space-between',
    gap: 0.4,
  }

  const loadOverview = useCallback(async () => {
    try {
      setLoadingOverview(true)
      const data = await relayHubGetOverview()
      setOverview(data)
    } catch (err) {
      showNotice.error(err)
    } finally {
      setLoadingOverview(false)
    }
  }, [])

  const handleProbe = useCallback(async () => {
    try {
      setProbing(true)
      const res = await relayHubProbeEntries()
      setEntries(res)
      const primaryAlive = res.filter((r) => r.source === 'primary' && r.alive).length
      const primaryTotal = res.filter((r) => r.source === 'primary').length
      const cmpTotal = res.filter((r) => r.source === 'compare').length
      showNotice.success(
        cmpTotal > 0
          ? `探活完成：主线路 ${primaryAlive}/${primaryTotal} 在线，对照组 ${cmpTotal} 组完成`
          : `探活完成：${primaryAlive}/${primaryTotal} 入口在线`,
      )
    } catch (err) {
      showNotice.error(err)
    } finally {
      setProbing(false)
    }
  }, [])

  useEffect(() => {
    void loadOverview()
    void handleProbe()
  }, [loadOverview, handleProbe])

  const handleRunUpdate = async () => {
    try {
      setUpdating(true)
      showNotice.info('正在执行 update_sub.py（全量 API 拉取 + 入口探活）...')
      const res = await relayHubRunUpdate()
      setLastUpdateLog(res.output)
      if (res.ok) {
        showNotice.success('本地订阅节点与多端配置已更新完成！')
        await loadOverview()
      } else {
        showNotice.error(`更新器退出码 ${res.exit_code}，请查看下方日志`)
      }
    } catch (err) {
      showNotice.error(err)
    } finally {
      setUpdating(false)
    }
  }

  const handleToggleServer = async () => {
    if (!overview) return
    try {
      setTogglingSrv(true)
      const nextEnable = !overview.server.running
      const status = await relayHubToggleSubServer(nextEnable, overview.server.port || 8383)
      showNotice.info(status.message)
      await loadOverview()
    } catch (err) {
      showNotice.error(err)
    } finally {
      setTogglingSrv(false)
    }
  }

  const handleImportToVerge = async () => {
    if (!overview) return
    try {
      setImporting(true)
      if (!overview.server.running) {
        await relayHubToggleSubServer(true, overview.server.port || 8383)
        await loadOverview()
      }
      const url = `http://127.0.0.1:${overview.server.port || 8383}/clash.yaml`
      await importProfile(url, { with_proxy: false })
      showNotice.success('已通过本地订阅服务导入配置到 Clash Verge 订阅页！')
    } catch (err) {
      showNotice.error(err)
    } finally {
      setImporting(false)
    }
  }

  const handleSaveToken = async () => {
    try {
      setSavingToken(true)
      const msg = await relayHubSaveToken(tokenInput)
      showNotice.success(msg)
      setTokenInput('')
      await loadOverview()
    } catch (err) {
      showNotice.error(err)
    } finally {
      setSavingToken(false)
    }
  }

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      showNotice.success('已复制到剪贴板')
    } catch {
      showNotice.error('复制失败')
    }
  }

  const openTarget = async (target: string) => {
    try {
      await relayHubOpenTarget(target)
    } catch (err) {
      showNotice.error(err)
    }
  }

  const activeQrUrl = overview
    ? qrKind === 'shadowrocket'
      ? overview.server.shadowrocket_url
      : qrKind === 'android'
        ? overview.server.android_url
        : overview.server.lan_clash_url
    : ''

  const primaryEntries = entries.filter((e) => e.source === 'primary')
  const compareEntries = entries.filter((e) => e.source === 'compare')
  const previewEntries = [
    ...primaryEntries.filter((e) => e.alive).slice(0, 6),
    ...primaryEntries.filter((e) => !e.alive).slice(0, 2),
    ...compareEntries,
  ]

  const hasWorkDir = Boolean(overview?.has_work_dir)

  const subUrls = overview
    ? hasWorkDir
      ? [
          { label: '本机 Clash Verge Rev（推荐）', url: overview.server.local_clash_url },
          { label: 'iOS Shadowrocket（手机 Base64）', url: overview.server.shadowrocket_url },
          { label: '安卓 ClashMeta（手机）', url: overview.server.android_url },
          { label: '局域网电脑 Clash', url: overview.server.lan_clash_url },
          { label: '通用节点链接串（文本）', url: overview.server.links_url },
        ]
      : [
          { label: 'iOS Shadowrocket（手机 Base64）', url: overview.server.shadowrocket_url },
          { label: '安卓 ClashMeta / FlClash（手机）', url: overview.server.android_url },
          { label: '局域网其他电脑 Clash', url: overview.server.lan_clash_url },
          { label: '明文节点链接串（V2RayN / 通用）', url: overview.server.links_url },
        ]
    : []

  const sharePct =
    overview && overview.node_count > 0
      ? Math.max(0, Math.min(100, (overview.shareable_uri_count / overview.node_count) * 100))
      : 0

  return (
    <BasePage
      title="专线工作台"
      header={
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Button
            size="small"
            variant="outlined"
            startIcon={probing ? <CircularProgress size={14} /> : <NetworkCheckRounded />}
            disabled={probing}
            onClick={() => void handleProbe()}
          >
            {probing ? '探活中...' : '探活入口'}
          </Button>
          {hasWorkDir ? (
            <>
              <Button
                size="small"
                variant="outlined"
                startIcon={importing ? <CircularProgress size={14} /> : <CloudDownloadRounded />}
                disabled={importing}
                onClick={() => void handleImportToVerge()}
              >
                导入到订阅
              </Button>
              <Button
                size="small"
                variant="contained"
                startIcon={updating ? <CircularProgress size={14} color="inherit" /> : <RefreshRounded />}
                disabled={updating}
                onClick={() => void handleRunUpdate()}
              >
                {updating ? '拉取更新中...' : '一键更新本地订阅'}
              </Button>
            </>
          ) : (
            <>
              <Button
                size="small"
                variant="outlined"
                startIcon={loadingOverview ? <CircularProgress size={14} /> : <RefreshRounded />}
                disabled={loadingOverview}
                onClick={() => void loadOverview()}
              >
                刷新状态
              </Button>
              <Button
                size="small"
                variant="contained"
                color={overview?.server.running ? 'warning' : 'primary'}
                startIcon={
                  togglingSrv ? (
                    <CircularProgress size={14} color="inherit" />
                  ) : overview?.server.running ? (
                    <StopRounded />
                  ) : (
                    <PlayArrowRounded />
                  )
                }
                disabled={togglingSrv || !overview}
                onClick={() => void handleToggleServer()}
              >
                {overview?.server.running ? '停止局域网共享' : '启动局域网共享'}
              </Button>
            </>
          )}
        </Box>
      }
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        {/* Top 4 KPI Cards */}
        <Grid container spacing={1.5}>
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={kpiCardSx}>
              <Typography variant="caption" color="text.secondary" noWrap>
                {hasWorkDir ? '在线订阅节点' : '当前共享订阅'}
              </Typography>
              <Typography variant="h5" sx={{ fontWeight: 700, fontFamily: 'monospace' }}>
                {overview ? `${overview.node_count} 条` : '--'}
              </Typography>
              <Typography
                variant="caption"
                color="text.secondary"
                noWrap
                title={overview?.source_label || ''}
                sx={{ display: 'block' }}
              >
                {overview ? overview.source_label : '加载中...'}
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={kpiCardSx}>
              {overview && overview.remain_text && overview.remain_text !== '—' ? (
                <>
                  <Typography variant="caption" color="text.secondary" noWrap>
                    订阅余量 / 到期
                  </Typography>
                  <Typography
                    variant="h5"
                    sx={{ fontWeight: 700, fontFamily: 'monospace', fontSize: '1.2rem' }}
                    noWrap
                    title={overview.remain_text}
                  >
                    {overview.remain_text}
                  </Typography>
                </>
              ) : (
                <>
                  <Typography variant="caption" color="text.secondary" noWrap>
                    订阅规则规模
                  </Typography>
                  <Typography variant="h5" sx={{ fontWeight: 700, fontFamily: 'monospace', fontSize: '1.2rem' }} noWrap>
                    {overview ? `${overview.groups_count} 分组 · ${overview.rules_count} 规则` : '--'}
                  </Typography>
                </>
              )}
              <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>
                更新于 {overview?.updated || '--'}
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={kpiCardSx}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.5 }}>
                <Typography variant="caption" color="text.secondary" noWrap>
                  局域网订阅服务
                </Typography>
                <Button
                  size="small"
                  variant="text"
                  sx={{ minWidth: 0, py: 0, px: 0.6, fontSize: 12, whiteSpace: 'nowrap', flexShrink: 0 }}
                  disabled={togglingSrv}
                  startIcon={overview?.server.running ? <StopRounded /> : <PlayArrowRounded />}
                  onClick={() => void handleToggleServer()}
                >
                  {overview?.server.running ? (overview.server.external ? '外部' : '停止') : '启动'}
                </Button>
              </Box>
              <Typography
                variant="h5"
                sx={{
                  fontWeight: 700,
                  fontFamily: 'monospace',
                  color: overview?.server.running ? cGreen : 'text.secondary',
                }}
              >
                {overview?.server.running
                  ? `${overview.server.external ? '外部' : '运行中'} :${overview.server.port}`
                  : '已停止'}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace', display: 'block' }} noWrap>
                {overview ? `http://${overview.server.lan_ip}:${overview.server.port}` : '--'}
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={kpiCardSx}>
              {hasWorkDir && overview?.client_monitor.client_found ? (
                <>
                  <Typography variant="caption" color="text.secondary" noWrap>
                    外部客户端监控（可选只读）
                  </Typography>
                  <Typography variant="h5" sx={{ fontWeight: 700, fontFamily: 'monospace' }} noWrap>
                    {`${overview.client_monitor.residue} / ${overview.client_monitor.total}`}
                  </Typography>
                  <LinearProgress
                    variant="determinate"
                    value={Math.max(0, Math.min(100, overview.client_monitor.pct ?? 0))}
                    sx={{ height: 6, borderRadius: 3 }}
                  />
                </>
              ) : (
                <>
                  <Typography variant="caption" color="text.secondary" noWrap>
                    手机扫码兼容节点
                  </Typography>
                  <Typography variant="h5" sx={{ fontWeight: 700, fontFamily: 'monospace' }} noWrap>
                    {overview ? `${overview.shareable_uri_count} / ${overview.node_count} 条` : '--'}
                  </Typography>
                  <Box>
                    <LinearProgress
                      variant="determinate"
                      value={sharePct}
                      sx={{ mb: 0.4, height: 5, borderRadius: 3 }}
                    />
                    <Typography variant="caption" color="text.secondary" noWrap sx={{ display: 'block' }}>
                      iOS Shadowrocket · 安卓 Clash · 局域网
                    </Typography>
                  </Box>
                </>
              )}
            </Card>
          </Grid>
        </Grid>

        {/* Main Row: Entry Probe Comparison + LAN Sub & QR */}
        <Grid container spacing={2}>
          <Grid size={{ xs: 12, lg: 7 }}>
            <Card elevation={0} sx={cardTileSx}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1.5 }}>
                <Box>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                    入口线路实时并发探活对比（Rust 原生）
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {hasWorkDir
                      ? '基于本地工作区入口与对照组并发探测（各 4 次 TCP 握手与重传统计）'
                      : '自动提取当前激活订阅的入口服务器并发探测（各 4 次 TCP 握手与重传统计）'}
                  </Typography>
                </Box>
                <Button size="small" variant="outlined" disabled={probing} onClick={() => void handleProbe()}>
                  重测
                </Button>
              </Box>

              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, maxHeight: 380, overflowY: 'auto' }}>
                {previewEntries.length === 0 ? (
                  <Typography variant="body2" color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>
                    {probing
                      ? '正在并发探测全部入口延迟...'
                      : overview && !overview.exists
                        ? '请先在左侧「订阅」页导入并启用任意订阅，再点击「重测」探测入口延迟'
                        : '暂无探活数据'}
                  </Typography>
                ) : (
                  previewEntries.map((item) => {
                    const ms = item.avg_ms ?? null
                    const barColor = !item.alive
                      ? cRed
                      : ms !== null && ms < 95
                        ? cGreen
                        : ms !== null && ms < 220
                          ? cPrimary
                          : cAmber
                    const pct = !item.alive || ms === null ? 100 : Math.max(8, Math.min(100, (ms / 320) * 100))
                    return (
                      <Box
                        key={`${item.source}_${item.host}_${item.port}`}
                        sx={{
                          display: 'grid',
                          gridTemplateColumns: '1.45fr 0.85fr 104px',
                          alignItems: 'center',
                          gap: 1.5,
                          p: 1.1,
                          borderRadius: 1.5,
                          bgcolor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.025)',
                          border: '1px solid',
                          borderColor: 'divider',
                        }}
                      >
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="body2" noWrap sx={{ fontWeight: 600 }}>
                            {item.source === 'compare' && (
                              <Box component="span" sx={{ color: cAmber, mr: 0.6 }}>
                                [对比]
                              </Box>
                            )}
                            {item.label}
                          </Typography>
                          <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
                            {item.ip}:{item.port} · {item.ok}/{item.total}
                          </Typography>
                        </Box>

                        <Box sx={{ height: 6, borderRadius: 3, bgcolor: 'divider', overflow: 'hidden' }}>
                          <Box
                            sx={{
                              width: `${pct}%`,
                              height: '100%',
                              borderRadius: 3,
                              bgcolor: barColor,
                              opacity: item.alive ? 1 : 0.45,
                            }}
                          />
                        </Box>

                        <Typography
                          variant="body2"
                          sx={{ textAlign: 'right', fontWeight: 700, fontFamily: 'monospace', color: barColor, whiteSpace: 'nowrap' }}
                        >
                          {item.alive && ms !== null
                            ? `${ms} ms${item.retrans > 0 ? ` · 重传${item.retrans}` : ''}`
                            : '失联'}
                        </Typography>
                      </Box>
                    )
                  })
                )}
              </Box>
            </Card>
          </Grid>

          {/* LAN Sub + QR Code */}
          <Grid size={{ xs: 12, lg: 5 }}>
            <Card elevation={0} sx={cardTileSx}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 0.8 }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.8 }}>
                  <WifiTetheringRounded sx={{ fontSize: 18, color: cPrimary }} />
                  <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                    局域网订阅共享 & 手机扫码
                  </Typography>
                </Box>
                <Chip
                  size="small"
                  label={overview?.server.running ? '运行中' : '未启动'}
                  color={overview?.server.running ? 'success' : 'default'}
                />
              </Box>

              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }} noWrap>
                共享来源：{overview?.source_label || '加载中...'}（仅局域网私网可访问）
              </Typography>

              {overview && !overview.server.running && (
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 1,
                    px: 1.2,
                    py: 0.8,
                    mb: 1.2,
                    borderRadius: 1.5,
                    bgcolor: isDark ? 'rgba(10,132,255,0.12)' : 'rgba(0,122,255,0.08)',
                    border: '1px solid',
                    borderColor: isDark ? 'rgba(10,132,255,0.35)' : 'rgba(0,122,255,0.25)',
                  }}
                >
                  <Typography variant="caption" sx={{ color: 'text.primary' }}>
                    点击启动 :{overview.server.port} 后，同一 Wi-Fi 下手机扫码即可同步订阅
                  </Typography>
                  <Button
                    size="small"
                    variant="contained"
                    disabled={togglingSrv}
                    onClick={() => void handleToggleServer()}
                    sx={{ flexShrink: 0, py: 0.25, px: 1.2, fontSize: 12 }}
                  >
                    立即启动
                  </Button>
                </Box>
              )}

              <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', my: 1 }}>
                <ToggleButtonGroup
                  size="small"
                  exclusive
                  value={qrKind}
                  onChange={(_, v) => {
                    if (v) setQrKind(v as QrKind)
                  }}
                  sx={{ mb: 1.5 }}
                >
                  <ToggleButton value="shadowrocket">iOS Shadowrocket</ToggleButton>
                  <ToggleButton value="android">安卓 Clash</ToggleButton>
                  <ToggleButton value="lan_clash">局域网 Clash</ToggleButton>
                </ToggleButtonGroup>

                <Box
                  sx={{
                    p: 1.5,
                    bgcolor: '#ffffff',
                    borderRadius: 2,
                    border: '1px solid',
                    borderColor: 'divider',
                    opacity: overview?.server.running ? 1 : 0.55,
                  }}
                >
                  {activeQrUrl ? <QRCodeSVG value={activeQrUrl} size={150} level="M" /> : null}
                </Box>
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ mt: 1, fontFamily: 'monospace', wordBreak: 'break-all', textAlign: 'center' }}
                >
                  {activeQrUrl}
                </Typography>
              </Box>

              <Divider sx={{ my: 1.2 }} />

              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.8 }}>
                {subUrls.slice(0, 4).map((item) => (
                  <Box
                    key={item.label}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 1,
                      px: 1.2,
                      py: 0.65,
                      borderRadius: 1.5,
                      bgcolor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.025)',
                    }}
                  >
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="caption" sx={{ fontWeight: 600, color: cPrimary, display: 'block' }}>
                        {item.label}
                      </Typography>
                      <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }} noWrap>
                        {item.url}
                      </Typography>
                    </Box>
                    <Box sx={{ display: 'flex', gap: 0.5, flexShrink: 0 }}>
                      <Button
                        size="small"
                        variant="outlined"
                        sx={{ minWidth: 0, px: 1 }}
                        onClick={() => void copyText(item.url)}
                      >
                        <ContentCopyRounded sx={{ fontSize: 14 }} />
                      </Button>
                      <Button
                        size="small"
                        variant="outlined"
                        sx={{ minWidth: 0, px: 1 }}
                        onClick={() => setQrDialog({ title: item.label, url: item.url })}
                      >
                        <QrCode2Rounded sx={{ fontSize: 14 }} />
                      </Button>
                    </Box>
                  </Box>
                ))}
              </Box>
            </Card>
          </Grid>
        </Grid>

        {/* Bottom Row: Work-dir only (Link Health + Token + Update Log) */}
        {hasWorkDir && (
          <Grid container spacing={2}>
            <Grid size={{ xs: 12, lg: 6 }}>
              <Card elevation={0} sx={cardTileSx}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                    订阅链接体检快照 & 快捷目录
                  </Typography>
                  <Box sx={{ display: 'flex', gap: 0.8 }}>
                    <Button size="small" variant="outlined" startIcon={<FolderOpenRounded />} onClick={() => void openTarget('sub_dir')}>
                      订阅配置
                    </Button>
                    <Button size="small" variant="outlined" onClick={() => void openTarget('report')}>
                      文档目录
                    </Button>
                    <Button size="small" variant="outlined" onClick={() => void openTarget('base_dir')}>
                      工作目录
                    </Button>
                  </Box>
                </Box>

                <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.8, mb: 1.5 }}>
                  {(overview?.link_checks ?? []).map((lc) => {
                    const isBad = lc.status.includes('0条') || lc.status.includes('1条') || lc.status.includes('失败')
                    return (
                      <Chip
                        key={lc.name}
                        size="small"
                        variant="outlined"
                        label={`${lc.name}: ${lc.status}`}
                        color={isBad ? 'error' : 'warning'}
                        sx={{ fontFamily: 'monospace' }}
                      />
                    )
                  })}
                </Box>

                <Divider sx={{ my: 1.2 }} />
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.8, mb: 1 }}>
                  <KeyRounded sx={{ fontSize: 17, color: cPrimary }} />
                  <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>
                    工作区 API Token 管理（环境变量 CLASH_VERGE_SCALE_WORK_DIR）
                  </Typography>
                </Box>
                <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace', display: 'block', mb: 1 }}>
                  当前凭证：{overview?.token_exists ? `${overview.token_masked} (${overview.token_len}位)` : '未配置'}
                </Typography>
                <Box sx={{ display: 'flex', gap: 1 }}>
                  <TextField
                    size="small"
                    type="password"
                    fullWidth
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder="仅需更换时粘贴新 32 位 Token..."
                  />
                  <Button
                    size="small"
                    variant="outlined"
                    disabled={savingToken || tokenInput.trim().length < 16}
                    onClick={() => void handleSaveToken()}
                    sx={{ whiteSpace: 'nowrap' }}
                  >
                    保存 Token
                  </Button>
                </Box>
              </Card>
            </Grid>

            <Grid size={{ xs: 12, lg: 6 }}>
              <Card elevation={0} sx={cardTileSx}>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1 }}>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                    {lastUpdateLog ? '本次更新输出日志' : '历史更新日志（更新日志.txt）'}
                  </Typography>
                  <Box sx={{ display: 'flex', gap: 0.8 }}>
                    <Button size="small" variant="outlined" disabled={loadingOverview} onClick={() => void loadOverview()}>
                      刷新状态
                    </Button>
                    <Button size="small" variant="outlined" onClick={() => void openTarget('update_log')}>
                      打开全文
                    </Button>
                  </Box>
                </Box>
                <Box
                  component="pre"
                  sx={{
                    m: 0,
                    p: 1.4,
                    borderRadius: 1.5,
                    bgcolor: isDark ? '#2E303D' : '#F5F5F5',
                    border: '1px solid',
                    borderColor: 'divider',
                    fontFamily: 'monospace',
                    fontSize: 11.5,
                    lineHeight: 1.6,
                    maxHeight: 215,
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-word',
                    color: 'text.secondary',
                  }}
                >
                  {lastUpdateLog || overview?.recent_log || '暂无日志'}
                </Box>
              </Card>
            </Grid>
          </Grid>
        )}
      </Box>

      {/* QR Code Dialog */}
      <Dialog open={Boolean(qrDialog)} onClose={() => setQrDialog(null)} maxWidth="xs" fullWidth>
        <DialogTitle>{qrDialog?.title}</DialogTitle>
        <DialogContent sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', pb: 3 }}>
          <Box sx={{ p: 2, bgcolor: '#ffffff', borderRadius: 2 }}>
            {qrDialog ? <QRCodeSVG value={qrDialog.url} size={200} level="M" /> : null}
          </Box>
          <Typography variant="caption" sx={{ mt: 1.5, fontFamily: 'monospace', wordBreak: 'break-all' }}>
            {qrDialog?.url}
          </Typography>
          <Button
            sx={{ mt: 1.5 }}
            size="small"
            variant="contained"
            onClick={() => qrDialog && void copyText(qrDialog.url)}
          >
            复制订阅地址
          </Button>
        </DialogContent>
      </Dialog>
    </BasePage>
  )
}

export default RelayHubPage
