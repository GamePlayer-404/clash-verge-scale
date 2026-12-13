import {
  ArrowDownwardRounded,
  ArrowUpwardRounded,
  MyLocationRounded,
  PublicRounded,
  SwapHorizRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Card,
  Checkbox,
  Chip,
  FormControl,
  FormControlLabel,
  Grid,
  MenuItem,
  Select,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
  alpha,
  useTheme,
} from '@mui/material'
import { useCallback, useMemo, useState } from 'react'

import { WORLD_MAP_META, WORLD_MAP_PATHS } from '@/assets/world-map-data'
import { BasePage } from '@/components/base'
import { useTrafficData } from '@/hooks/use-traffic-data'
import {
  useAppRefreshers,
  useProxiesData,
} from '@/providers/app-data-context'
import { switchProxyNode } from '@/services/cmds'
import { showNotice } from '@/services/notice-service'
import {
  findCurrentGroupMember,
  isInteractableMember,
  resolveMember,
  type ProxyGroupView,
  type ProxyNodeView,
  type ProxyViewV1,
} from '@/types/proxy-view'
import {
  ORIGIN_CITIES,
  PRESET_DESTINATIONS,
  computeQuadCurve,
  fmtCoord,
  formatSpeed,
  haversineKm,
  inferNodeGeo,
  projectGeo,
  type NodeGeoInfo,
} from '@/utils/geo-routing'

type MapViewMode = 'auto' | 'eastasia' | 'world'

interface ResolvedActiveProxy {
  groupName: string
  nodeName: string
  nodeType: string
  delayMs: number | null
  geo: NodeGeoInfo | null
}

function getLatestDelay(node?: ProxyNodeView): number | null {
  if (!node?.history?.length) return null
  const last = node.history[node.history.length - 1]
  return last && last.delay > 0 ? last.delay : null
}

function resolvePrimaryActiveProxy(view?: ProxyViewV1): ResolvedActiveProxy | null {
  if (!view || !view.groups.length) return null
  const selectable = view.groups.find(
    (g) => g.type === 'Selector' && g.now && g.now !== 'DIRECT' && g.now !== 'REJECT',
  ) ?? view.groups[0]
  if (!selectable) return null

  let currentGroup: ProxyGroupView | undefined = selectable
  const visited = new Set<string>()
  let leafNode: ProxyNodeView | undefined
  let leafName = selectable.now ?? ''

  while (currentGroup && !visited.has(currentGroup.name)) {
    visited.add(currentGroup.name)
    const found = findCurrentGroupMember(view, currentGroup)
    if (!found) break
    if (found.member.kind === 'node') {
      leafNode = found.member.node
      leafName = leafNode.name
      break
    }
    if (found.member.kind === 'group') {
      leafName = found.member.group.now ?? found.member.group.name
      currentGroup = found.member.group
    } else {
      break
    }
  }

  return {
    groupName: selectable.name,
    nodeName: leafName,
    nodeType: leafNode?.type ?? 'Proxy',
    delayMs: getLatestDelay(leafNode),
    geo: leafName ? inferNodeGeo(leafName) : null,
  }
}

const ORIGIN_STORAGE_KEY = 'verge_custom_map_origin'

const TrafficMapPage = () => {
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'
  const { proxyView } = useProxiesData()
  const { refreshProxy } = useAppRefreshers()
  const { response: trafficResp } = useTrafficData()
  const traffic = trafficResp?.data

  const [originKey, setOriginKey] = useState<string>(() => {
    try {
      return localStorage.getItem(ORIGIN_STORAGE_KEY) || 'nanjing'
    } catch {
      return 'nanjing'
    }
  })

  // 'live' follows Clash Verge active proxy; 'node:<name>' previews a real node; 'preset:<key>' previews preset city
  const [selection, setSelection] = useState<string>('live')
  const [viewMode, setViewMode] = useState<MapViewMode>('auto')
  const [showRelay, setShowRelay] = useState<boolean>(false)
  const [showBidir, setShowBidir] = useState<boolean>(true)
  const [switching, setSwitching] = useState<boolean>(false)

  const origin = useMemo(
    () => ORIGIN_CITIES.find((c) => c.key === originKey) ?? ORIGIN_CITIES[0],
    [originKey],
  )

  const activeProxy = useMemo(
    () => resolvePrimaryActiveProxy(proxyView),
    [proxyView],
  )

  // Collect all selectable proxy nodes from Clash Verge live view with inferred geography
  const liveNodes = useMemo(() => {
    if (!proxyView) return []
    const primaryGroup =
      proxyView.groups.find((g) => g.type === 'Selector') ?? proxyView.groups[0]
    const seen = new Set<string>()
    const list: Array<{
      name: string
      groupName: string
      type: string
      delayMs: number | null
      geo: NodeGeoInfo
    }> = []

    const pushNode = (node: ProxyNodeView, groupName: string) => {
      if (seen.has(node.name)) return
      const geo = inferNodeGeo(node.name)
      if (!geo) return
      seen.add(node.name)
      list.push({
        name: node.name,
        groupName,
        type: node.type,
        delayMs: getLatestDelay(node),
        geo,
      })
    }

    if (primaryGroup) {
      for (const ref of primaryGroup.members) {
        const resolved = resolveMember(proxyView, ref)
        if (isInteractableMember(resolved) && resolved.kind === 'node') {
          pushNode(resolved.node, primaryGroup.name)
        }
      }
    }
    for (const node of Object.values(proxyView.records)) {
      pushNode(node, primaryGroup?.name ?? 'GLOBAL')
    }
    return list
  }, [proxyView])

  // Resolve current map target (live proxy -> fallback Kyoto showcase -> or user picked node/preset)
  const target = useMemo(() => {
    const kyotoPreset = PRESET_DESTINATIONS[0]

    if (selection === 'live') {
      if (activeProxy?.geo) {
        return {
          mode: 'live' as const,
          name: activeProxy.nodeName,
          groupName: activeProxy.groupName,
          type: activeProxy.nodeType,
          delayMs: activeProxy.delayMs,
          geo: activeProxy.geo,
          isLiveSelected: true,
        }
      }
      // Fallback to a Kyoto real node if available, else Kyoto showcase
      const kyotoNode = liveNodes.find((n) => n.geo.city.includes('京都'))
      if (kyotoNode) {
        return {
          mode: 'node' as const,
          name: kyotoNode.name,
          groupName: kyotoNode.groupName,
          type: kyotoNode.type,
          delayMs: kyotoNode.delayMs,
          geo: kyotoNode.geo,
          isLiveSelected: activeProxy?.nodeName === kyotoNode.name,
        }
      }
      return {
        mode: 'preset' as const,
        name: '日本 · 京都（演示节点）',
        groupName: activeProxy?.groupName ?? '',
        type: 'Trojan',
        delayMs: null,
        geo: {
          city: kyotoPreset.city,
          shortCity: kyotoPreset.label,
          iso: kyotoPreset.iso,
          lat: kyotoPreset.lat,
          lon: kyotoPreset.lon,
          relay: { city: '上海 · 沪港IEPL入口', short: '上海IEPL', lat: 31.23, lon: 121.47, iso: 'CHN' },
        },
        isLiveSelected: false,
      }
    }

    if (selection.startsWith('node:')) {
      const nodeName = selection.slice(5)
      const found = liveNodes.find((n) => n.name === nodeName)
      if (found) {
        return {
          mode: 'node' as const,
          name: found.name,
          groupName: found.groupName,
          type: found.type,
          delayMs: found.delayMs,
          geo: found.geo,
          isLiveSelected: activeProxy?.nodeName === found.name,
        }
      }
    }

    if (selection.startsWith('preset:')) {
      const key = selection.slice(7)
      const p = PRESET_DESTINATIONS.find((x) => x.key === key) ?? kyotoPreset
      const matched = liveNodes.find((n) => n.geo.city === p.city)
      return {
        mode: matched ? ('node' as const) : ('preset' as const),
        name: matched ? matched.name : `${p.city}（演示节点）`,
        groupName: matched?.groupName ?? activeProxy?.groupName ?? '',
        type: matched?.type ?? 'Trojan',
        delayMs: matched?.delayMs ?? null,
        geo: {
          city: p.city,
          shortCity: p.label,
          iso: p.iso,
          lat: p.lat,
          lon: p.lon,
          relay: matched?.geo.relay ?? {
            city: '上海 · 沪港IEPL入口',
            short: '上海IEPL',
            lat: 31.23,
            lon: 121.47,
            iso: 'CHN',
          },
        },
        isLiveSelected: matched ? activeProxy?.nodeName === matched.name : false,
      }
    }

    return {
      mode: 'preset' as const,
      name: '日本 · 京都（演示节点）',
      groupName: '',
      type: 'Trojan',
      delayMs: null,
      geo: {
        city: kyotoPreset.city,
        shortCity: kyotoPreset.label,
        iso: kyotoPreset.iso,
        lat: kyotoPreset.lat,
        lon: kyotoPreset.lon,
        relay: null,
      },
      isLiveSelected: false,
    }
  }, [selection, activeProxy, liveNodes])

  const handleOriginChange = (key: string) => {
    setOriginKey(key)
    try {
      localStorage.setItem(ORIGIN_STORAGE_KEY, key)
    } catch {}
  }

  const handleSwitchLiveProxy = useCallback(async () => {
    if (target.mode === 'preset' || !target.groupName) {
      showNotice.info('当前为城市演示路线，请先在下拉框或地图圆点选择一个真实节点')
      return
    }
    try {
      setSwitching(true)
      await switchProxyNode(target.groupName, target.name, false)
      await refreshProxy()
      setSelection('live')
      showNotice.success(`已切换 [${target.groupName}] → ${target.name}`)
    } catch (err) {
      showNotice.error(err)
    } finally {
      setSwitching(false)
    }
  }, [target, refreshProxy])

  const useRelay = showRelay && Boolean(target.geo.relay) && target.geo.relay?.city !== origin.full

  // Map geometry & viewBox computation
  const mapRender = useMemo(() => {
    const pOrigin = projectGeo(origin.lon, origin.lat)
    const pDest = projectGeo(target.geo.lon, target.geo.lat)
    const pRelay = useRelay && target.geo.relay
      ? projectGeo(target.geo.relay.lon, target.geo.relay.lat)
      : null

    const pts = pRelay ? [pOrigin, pRelay, pDest] : [pOrigin, pDest]
    const aspect = 940 / 430

    let vb: { x: number; y: number; w: number; h: number }
    if (viewMode === 'world') {
      const w = 980
      const h = w / aspect
      vb = { x: 10, y: Math.max(0, (WORLD_MAP_META.height - h) * 0.42), w, h }
    } else if (viewMode === 'eastasia') {
      const tl = projectGeo(94, 47)
      const br = projectGeo(150, -3)
      let w = br.x - tl.x
      let h = br.y - tl.y
      const cx = (tl.x + br.x) / 2
      const cy = (tl.y + br.y) / 2
      if (w / h < aspect) w = h * aspect
      else h = w / aspect
      vb = { x: cx - w / 2, y: cy - h / 2, w, h }
    } else {
      const xs = pts.map((p) => p.x)
      const ys = pts.map((p) => p.y)
      const minX = Math.min(...xs)
      const maxX = Math.max(...xs)
      const minY = Math.min(...ys)
      const maxY = Math.max(...ys)
      const spanX = Math.max(maxX - minX, 34)
      const spanY = Math.max(maxY - minY, 22)
      if (spanX > 460) {
        const w = 980
        const h = w / aspect
        vb = { x: 10, y: Math.max(0, (WORLD_MAP_META.height - h) * 0.42), w, h }
      } else {
        const minW = Math.max(spanX * 2.55, 138)
        const minH = Math.max(spanY * 2.85, 68)
        const w = Math.min(Math.max(minW, minH * aspect), 980)
        const h = w / aspect
        const cx = (minX + maxX) / 2
        const cy = (minY + maxY) / 2 - spanY * 0.08
        vb = {
          x: Math.max(0, Math.min(WORLD_MAP_META.width - w, cx - w / 2)),
          y: Math.max(0, Math.min(WORLD_MAP_META.height - h, cy - h / 2)),
          w,
          h,
        }
      }
    }

    const s = vb.w / 920

    // Clickable city pins
    const cityMap = new Map<string, { city: string; selectionId: string; lat: number; lon: number }>()
    for (const p of PRESET_DESTINATIONS) {
      cityMap.set(p.city, { city: p.city, selectionId: `preset:${p.key}`, lat: p.lat, lon: p.lon })
    }
    for (const n of liveNodes) {
      if (!cityMap.has(n.geo.city)) {
        cityMap.set(n.geo.city, {
          city: n.geo.city,
          selectionId: `node:${n.name}`,
          lat: n.geo.lat,
          lon: n.geo.lon,
        })
      }
    }

    const legs = pRelay
      ? [
          { id: 'leg1', from: pOrigin, to: pRelay, isRelay: true, factor: 0.28 },
          { id: 'leg2', from: pRelay, to: pDest, isRelay: false, factor: 0.22 },
        ]
      : [{ id: 'leg1', from: pOrigin, to: pDest, isRelay: false, factor: 0.22 }]

    const step = vb.w < 300 ? 10 : 30
    const gratLines: Array<{ x1: number; y1: number; x2: number; y2: number; key: string }> = []
    for (let lon = -180; lon <= 180; lon += step) {
      const a = projectGeo(lon, 75)
      const b = projectGeo(lon, -56)
      gratLines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, key: `lon_${lon}` })
    }
    for (let lat = -45; lat <= 70; lat += step) {
      const a = projectGeo(-180, lat)
      const b = projectGeo(180, lat)
      gratLines.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, key: `lat_${lat}` })
    }

    return {
      pOrigin,
      pDest,
      pRelay,
      vb,
      s,
      legs,
      gratLines,
      cityDots: Array.from(cityMap.values()),
    }
  }, [origin, target, useRelay, viewMode, liveNodes])

  // Distance & physics RTT
  const distKm = useMemo(() => {
    if (useRelay && target.geo.relay) {
      return (
        haversineKm(origin.lat, origin.lon, target.geo.relay.lat, target.geo.relay.lon) +
        haversineKm(target.geo.relay.lat, target.geo.relay.lon, target.geo.lat, target.geo.lon)
      )
    }
    return haversineKm(origin.lat, origin.lon, target.geo.lat, target.geo.lon)
  }, [origin, target, useRelay])

  const fiberMinMs = Math.max(2, Math.round((distKm * 2) / 200))

  // Flow animation duration adapts smoothly to live upload/download throughput & latency
  const totalBytesPerSec = (traffic?.up ?? 0) + (traffic?.down ?? 0)
  const baseDur = useMemo(() => {
    if (totalBytesPerSec > 512 * 1024) return 1.35
    if (totalBytesPerSec > 32 * 1024) return 1.85
    if (target.delayMs && target.delayMs > 0) {
      return Math.max(1.5, Math.min(3.5, 1.4 + target.delayMs / 150))
    }
    return 2.25
  }, [totalBytesPerSec, target.delayMs])

  const cardBg = isDark ? '#282a36' : '#ffffff'
  const cPrimary = theme.palette.primary.main
  const cFlow = isDark ? theme.palette.primary.light : theme.palette.primary.main
  const cGreen = theme.palette.success.main
  const cAmber = theme.palette.warning.main
  const cOcean = isDark ? '#232531' : '#F3F6FA'
  const cLand = isDark ? '#343746' : '#FFFFFF'
  const cLandStroke = isDark ? 'rgba(255,255,255,0.12)' : '#D4DCE5'
  const cGrat = isDark ? 'rgba(255,255,255,0.045)' : 'rgba(15,23,42,0.055)'
  const cLabelBg = isDark ? 'rgba(40,42,54,0.92)' : 'rgba(255,255,255,0.94)'
  const cLabelBd = isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.1)'
  const cLabelTx = theme.palette.text.primary

  const { vb, s, pOrigin, pDest, pRelay, legs, gratLines, cityDots } = mapRender
  const triPoints = (sc: number) =>
    `${(-6.5 * sc).toFixed(2)},${(-4.6 * sc).toFixed(2)} ${(8.2 * sc).toFixed(2)},0 ${(-6.5 * sc).toFixed(2)},${(4.6 * sc).toFixed(2)} ${(-3.0 * sc).toFixed(2)},0`

  const renderCalloutPin = (
    pt: { x: number; y: number },
    color: string,
    label: string,
    sub: string,
    align: 'left' | 'right' | 'bottom',
  ) => {
    const rCore = 5.0 * s
    const rPulseMax = 16.5 * s
    const fs = 11.5 * s
    const subFs = 9.5 * s
    const textLen = Math.max(label.length * 1.05, sub.length * 0.65)
    const boxW = Math.max(68 * s, textLen * fs * 0.96 + 18 * s)
    const boxH = 34 * s
    const gap = 11 * s

    let bx = align === 'left' ? pt.x - gap - boxW : align === 'bottom' ? pt.x - boxW * 0.5 : pt.x + gap
    let by = align === 'bottom' ? pt.y + gap + 2 * s : pt.y - boxH * 0.5
    bx = Math.max(vb.x + 6 * s, Math.min(vb.x + vb.w - boxW - 6 * s, bx))
    by = Math.max(vb.y + 6 * s, Math.min(vb.y + vb.h - boxH - 36 * s, by))

    return (
      <g>
        <circle
          cx={pt.x}
          cy={pt.y}
          r={rCore}
          fill="none"
          stroke={color}
          strokeWidth={1.8 * s}
          opacity={0.75}
        >
          <animate attributeName="r" values={`${rCore};${rPulseMax}`} dur="2.2s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.75;0" dur="2.2s" repeatCount="indefinite" />
        </circle>
        <circle cx={pt.x} cy={pt.y} r={rCore} fill={color} stroke="#ffffff" strokeWidth={1.9 * s} />
        <rect
          x={bx}
          y={by}
          width={boxW}
          height={boxH}
          rx={6 * s}
          fill={cLabelBg}
          stroke={cLabelBd}
          strokeWidth={1 * s}
        />
        <rect
          x={bx + 4 * s}
          y={by + 5 * s}
          width={3 * s}
          height={boxH - 10 * s}
          rx={1.5 * s}
          fill={color}
        />
        <text x={bx + 12 * s} y={by + 14.5 * s} fill={cLabelTx} fontSize={fs} fontWeight={650}>
          {label}
        </text>
        <text x={bx + 12 * s} y={by + 27.5 * s} fill={color} fontSize={subFs} fontWeight={600}>
          {sub}
        </text>
      </g>
    )
  }

  const destOnRight = pDest.x >= pOrigin.x
  const destSub = target.delayMs
    ? `${target.delayMs} ms · ${target.isLiveSelected ? '使用中' : '在线'}`
    : target.isLiveSelected
      ? '当前使用中'
      : target.type

  return (
    <BasePage
      title="流量地图"
      header={
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
          <Chip
            size="small"
            icon={<ArrowUpwardRounded sx={{ fontSize: 14 }} />}
            label={formatSpeed(traffic?.up ?? 0)}
            sx={{
              fontFamily: 'monospace',
              bgcolor: alpha(cPrimary, 0.12),
              color: cPrimary,
              fontWeight: 600,
            }}
          />
          <Chip
            size="small"
            icon={<ArrowDownwardRounded sx={{ fontSize: 14 }} />}
            label={formatSpeed(traffic?.down ?? 0)}
            sx={{
              fontFamily: 'monospace',
              bgcolor: alpha(cGreen, 0.12),
              color: cGreen,
              fontWeight: 600,
            }}
          />
          <Button
            size="small"
            variant="outlined"
            startIcon={<MyLocationRounded />}
            onClick={() => setSelection('live')}
          >
            跟随当前节点
          </Button>
        </Box>
      }
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {/* Top Controls Row */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
          <FormControl size="small" sx={{ minWidth: 140 }}>
            <Select value={originKey} onChange={(e) => handleOriginChange(e.target.value)}>
              {ORIGIN_CITIES.map((c) => (
                <MenuItem key={c.key} value={c.key}>
                  起点：{c.name}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <FormControl size="small" sx={{ flex: 1, minWidth: 260, maxWidth: 460 }}>
            <Select value={selection} onChange={(e) => setSelection(e.target.value)}>
              <MenuItem value="live">
                ⚡ 跟随 Clash Verge 当前代理
                {activeProxy?.nodeName ? ` (${activeProxy.nodeName})` : ''}
              </MenuItem>
              {PRESET_DESTINATIONS.map((p) => (
                <MenuItem key={`preset:${p.key}`} value={`preset:${p.key}`}>
                  📍 {p.city}（快捷定位）
                </MenuItem>
              ))}
              {liveNodes.map((n) => (
                <MenuItem key={`node:${n.name}`} value={`node:${n.name}`}>
                  🌐 {n.name} · {n.geo.city}
                  {n.delayMs ? ` [${n.delayMs}ms]` : ''}
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <ToggleButtonGroup
            size="small"
            exclusive
            value={viewMode}
            onChange={(_, val) => {
              if (val) setViewMode(val as MapViewMode)
            }}
          >
            <ToggleButton value="auto">自动聚焦</ToggleButton>
            <ToggleButton value="eastasia">东亚专线</ToggleButton>
            <ToggleButton value="world">全球视图</ToggleButton>
          </ToggleButtonGroup>
        </Box>

        {/* Quick Destination Chips + Toggles */}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 1,
          }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
            {PRESET_DESTINATIONS.map((p) => {
              const isSelected = target.geo.city === p.city
              return (
                <Chip
                  key={p.key}
                  size="small"
                  label={p.label}
                  color={isSelected ? 'primary' : 'default'}
                  variant={isSelected ? 'filled' : 'outlined'}
                  onClick={() => setSelection(`preset:${p.key}`)}
                  sx={{ cursor: 'pointer', fontWeight: isSelected ? 600 : 500 }}
                />
              )
            })}
          </Box>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <FormControlLabel
              control={
                <Checkbox
                  size="small"
                  checked={showRelay}
                  onChange={(e) => setShowRelay(e.target.checked)}
                />
              }
              label={<Typography variant="caption">显示 IEPL 国内中转</Typography>}
            />
            <FormControlLabel
              control={
                <Checkbox
                  size="small"
                  checked={showBidir}
                  onChange={(e) => setShowBidir(e.target.checked)}
                />
              }
              label={<Typography variant="caption">双向回程流</Typography>}
            />
          </Box>
        </Box>

        {/* Vector Map Stage */}
        <Card
          elevation={0}
          sx={{
            p: 0,
            overflow: 'hidden',
            borderRadius: 2,
            position: 'relative',
            bgcolor: cOcean,
            border: '1px solid',
            borderColor: 'divider',
            height: 430,
          }}
        >
          <svg
            viewBox={`${vb.x.toFixed(1)} ${vb.y.toFixed(1)} ${vb.w.toFixed(1)} ${vb.h.toFixed(1)}`}
            preserveAspectRatio="xMidYMid meet"
            style={{ width: '100%', height: '100%', display: 'block' }}
          >
            <defs>
              <filter id="vergeMapGlow" x="-25%" y="-25%" width="150%" height="150%">
                <feGaussianBlur stdDeviation={2.4 * s} result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
              {legs.map((leg) => {
                const cv = computeQuadCurve(leg.from, leg.to, 1, leg.factor)
                const rcv = computeQuadCurve(leg.to, leg.from, -1, leg.factor * 0.85)
                return (
                  <g key={`defs_${leg.id}`}>
                    <path id={`vmap_out_${leg.id}`} d={cv.d} />
                    <path id={`vmap_ret_${leg.id}`} d={rcv.d} />
                  </g>
                )
              })}
            </defs>

            {/* Graticule */}
            <g>
              {gratLines.map((gl) => (
                <line
                  key={gl.key}
                  x1={gl.x1}
                  y1={gl.y1}
                  x2={gl.x2}
                  y2={gl.y2}
                  stroke={cGrat}
                  strokeWidth={0.6}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
            </g>

            {/* Landmass Polygons */}
            <g>
              {WORLD_MAP_PATHS.map((reg) => {
                const isDestCountry = reg.id === target.geo.iso
                const isOriginCountry = reg.id === origin.iso && !isDestCountry
                return (
                  <path
                    key={`${reg.id}_${reg.d.slice(0, 14)}`}
                    d={reg.d}
                    fill={
                      isDestCountry
                        ? alpha(cGreen, isDark ? 0.18 : 0.13)
                        : isOriginCountry
                          ? alpha(cPrimary, isDark ? 0.17 : 0.11)
                          : cLand
                    }
                    stroke={
                      isDestCountry
                        ? alpha(cGreen, 0.55)
                        : isOriginCountry
                          ? alpha(cPrimary, 0.48)
                          : cLandStroke
                    }
                    strokeWidth={isDestCountry || isOriginCountry ? 1.05 : 0.75}
                    vectorEffect="non-scaling-stroke"
                  />
                )
              })}
            </g>

            {/* Clickable Background City Dots */}
            <g>
              {cityDots
                .filter((d) => d.city !== target.geo.city)
                .map((d) => {
                  const pt = projectGeo(d.lon, d.lat)
                  return (
                    <g
                      key={d.city}
                      style={{ cursor: 'pointer' }}
                      onClick={() => setSelection(d.selectionId)}
                    >
                      <title>{`点击查看路线：${d.city}`}</title>
                      <circle cx={pt.x} cy={pt.y} r={7 * s} fill="transparent" />
                      <circle
                        cx={pt.x}
                        cy={pt.y}
                        r={3.1 * s}
                        fill={cPrimary}
                        opacity={0.55}
                        stroke={cardBg}
                        strokeWidth={1 * s}
                      />
                    </g>
                  )
                })}
            </g>

            {/* Route Arcs + Flowing Directional Triangles */}
            <g>
              {legs.map((leg) => {
                const cv = computeQuadCurve(leg.from, leg.to, 1, leg.factor)
                const lineColor = leg.isRelay ? cAmber : cPrimary
                const flowColor = leg.isRelay ? cAmber : cFlow
                const count = cv.dist < 42 * s ? 1 : cv.dist < 110 * s ? 2 : 3
                const dur = leg.isRelay ? baseDur * 0.72 : baseDur

                const rcv = showBidir
                  ? computeQuadCurve(leg.to, leg.from, -1, leg.factor * 0.85)
                  : null
                const rCount = rcv && rcv.dist < 42 * s ? 1 : 2

                return (
                  <g key={leg.id}>
                    {/* Outbound Route Glow & Line */}
                    <path
                      d={cv.d}
                      fill="none"
                      stroke={lineColor}
                      strokeWidth={6.5 * s}
                      strokeLinecap="round"
                      opacity={0.2}
                    />
                    <path
                      d={cv.d}
                      fill="none"
                      stroke={lineColor}
                      strokeWidth={2.3 * s}
                      strokeLinecap="round"
                      opacity={0.94}
                    />

                    {/* Midpoint Directional Triangle */}
                    {cv.dist >= 36 * s && (
                      <g
                        transform={`translate(${cv.midX.toFixed(2)},${cv.midY.toFixed(2)}) rotate(${cv.angle.toFixed(1)})`}
                      >
                        <polygon
                          points={triPoints(s * 1.08)}
                          fill={flowColor}
                          stroke={cardBg}
                          strokeWidth={1.1 * s}
                        />
                      </g>
                    )}

                    {/* Animated Outbound Directional Triangles */}
                    {[0, 1, 2].slice(0, count).map((slot) => {
                      const begin = (-dur * slot) / count
                      return (
                        <polygon
                          key={`tri_out_${leg.id}_slot_${slot}`}
                          points={triPoints(cv.dist < 42 * s ? s * 0.85 : s)}
                          fill={flowColor}
                          stroke={cardBg}
                          strokeWidth={0.9 * s}
                          filter="url(#vergeMapGlow)"
                        >
                          <animateMotion
                            dur={`${dur.toFixed(2)}s`}
                            begin={`${begin.toFixed(2)}s`}
                            repeatCount="indefinite"
                            rotate="auto"
                          >
                            <mpath href={`#vmap_out_${leg.id}`} />
                          </animateMotion>
                          <animate
                            attributeName="opacity"
                            values="0;1;1;0"
                            keyTimes="0;0.1;0.88;1"
                            dur={`${dur.toFixed(2)}s`}
                            begin={`${begin.toFixed(2)}s`}
                            repeatCount="indefinite"
                          />
                        </polygon>
                      )
                    })}

                    {/* Optional Bidirectional Return Flow */}
                    {rcv && (
                      <>
                        <path
                          d={rcv.d}
                          fill="none"
                          stroke={cGreen}
                          strokeWidth={1.6 * s}
                          strokeDasharray={`${4 * s} ${4 * s}`}
                          opacity={0.74}
                        />
                        {rcv.dist >= 36 * s && (
                          <g
                            transform={`translate(${rcv.midX.toFixed(2)},${rcv.midY.toFixed(2)}) rotate(${rcv.angle.toFixed(1)})`}
                          >
                            <polygon
                              points={triPoints(s * 0.9)}
                              fill={cGreen}
                              stroke={cardBg}
                              strokeWidth={0.9 * s}
                            />
                          </g>
                        )}
                        {[0, 1].slice(0, rCount).map((slot) => {
                          const rDur = dur * 1.12
                          const begin = (-rDur * slot) / rCount
                          return (
                            <polygon
                              key={`tri_ret_${leg.id}_slot_${slot}`}
                              points={triPoints(rcv.dist < 42 * s ? s * 0.78 : s * 0.88)}
                              fill={cGreen}
                              stroke={cardBg}
                              strokeWidth={0.8 * s}
                            >
                              <animateMotion
                                dur={`${rDur.toFixed(2)}s`}
                                begin={`${begin.toFixed(2)}s`}
                                repeatCount="indefinite"
                                rotate="auto"
                              >
                                <mpath href={`#vmap_ret_${leg.id}`} />
                              </animateMotion>
                              <animate
                                attributeName="opacity"
                                values="0;0.95;0.95;0"
                                keyTimes="0;0.12;0.88;1"
                                dur={`${rDur.toFixed(2)}s`}
                                begin={`${begin.toFixed(2)}s`}
                                repeatCount="indefinite"
                              />
                            </polygon>
                          )
                        })}
                      </>
                    )}
                  </g>
                )
              })}
            </g>

            {/* Pulsing Origin, Relay & Destination Pins */}
            <g>
              {renderCalloutPin(
                pOrigin,
                cPrimary,
                `${origin.name} · 本机`,
                '起点',
                destOnRight ? 'left' : 'right',
              )}
              {pRelay &&
                target.geo.relay &&
                renderCalloutPin(pRelay, cAmber, target.geo.relay.short, '国内专线中转', 'bottom')}
              {renderCalloutPin(
                pDest,
                cGreen,
                target.geo.city,
                destSub,
                destOnRight ? 'right' : 'left',
              )}
            </g>
          </svg>

          {/* Bottom Legend */}
          <Box
            sx={{
              position: 'absolute',
              left: 12,
              bottom: 10,
              display: 'flex',
              alignItems: 'center',
              gap: 1.5,
              px: 1.5,
              py: 0.6,
              borderRadius: 2,
              bgcolor: cLabelBg,
              border: '1px solid',
              borderColor: 'divider',
              fontSize: 12,
            }}
          >
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.6 }}>
              <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: cPrimary }} />
              <span>本机起点</span>
            </Box>
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.6 }}>
              <Box
                sx={{
                  width: 0,
                  height: 0,
                  borderTop: '4.5px solid transparent',
                  borderBottom: '4.5px solid transparent',
                  borderLeft: `8px solid ${cFlow}`,
                }}
              />
              <span>去程流量</span>
            </Box>
            {useRelay && (
              <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.6 }}>
                <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: cAmber }} />
                <span>IEPL中转</span>
              </Box>
            )}
            {showBidir && (
              <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.6 }}>
                <Box
                  sx={{
                    width: 0,
                    height: 0,
                    borderTop: '4.5px solid transparent',
                    borderBottom: '4.5px solid transparent',
                    borderRight: `8px solid ${cGreen}`,
                  }}
                />
                <span>回程流量</span>
              </Box>
            )}
            <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.6 }}>
              <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: cGreen }} />
              <span>目标服务器</span>
            </Box>
          </Box>

          <Box
            sx={{
              position: 'absolute',
              right: 12,
              bottom: 10,
              px: 1.2,
              py: 0.5,
              borderRadius: 1.5,
              bgcolor: cLabelBg,
              border: '1px solid',
              borderColor: 'divider',
              fontSize: 11,
              color: 'text.secondary',
            }}
          >
            点击地图任意蓝点可切换查看路由
          </Box>
        </Card>

        {/* Bottom Route Telemetry Strip */}
        <Grid container spacing={1.5}>
          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={{ p: 1.6, borderRadius: 2, bgcolor: cardBg, height: '100%' }}>
              <Typography variant="caption" color="text.secondary">
                当前流量路径
              </Typography>
              <Typography variant="subtitle1" noWrap sx={{ mt: 0.4, fontWeight: 700 }}>
                {useRelay && target.geo.relay
                  ? `${origin.name} → ${target.geo.relay.short} → ${target.geo.city}`
                  : `${origin.name} → ${target.geo.city}`}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }} noWrap>
                {fmtCoord(origin.lat, origin.lon)} → {fmtCoord(target.geo.lat, target.geo.lon)}
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={{ p: 1.6, borderRadius: 2, bgcolor: cardBg, height: '100%' }}>
              <Typography variant="caption" color="text.secondary">
                大圆直线距离
              </Typography>
              <Typography variant="subtitle1" sx={{ mt: 0.4, fontWeight: 700, fontFamily: 'monospace' }}>
                {distKm.toLocaleString()} km
              </Typography>
              <Typography variant="caption" color="text.secondary">
                理论光纤往返下限 ≈ {fiberMinMs} ms
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={{ p: 1.6, borderRadius: 2, bgcolor: cardBg, height: '100%' }}>
              <Typography variant="caption" color="text.secondary">
                节点延迟与状态
              </Typography>
              <Typography
                variant="subtitle1"
                sx={{
                  mt: 0.4,
                  fontWeight: 700,
                  fontFamily: 'monospace',
                  color: target.delayMs
                    ? target.delayMs < 100
                      ? cGreen
                      : target.delayMs < 220
                        ? cPrimary
                        : cAmber
                    : 'text.secondary',
                }}
              >
                {target.delayMs ? `${target.delayMs} ms` : '未测速'}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {target.isLiveSelected ? '正在代理本机流量' : '点击右侧可直接切换为当前代理'}
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={{ p: 1.6, borderRadius: 2, bgcolor: cardBg, height: '100%' }}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Typography variant="caption" color="text.secondary">
                  目标节点
                </Typography>
                <PublicRounded sx={{ fontSize: 15, color: 'text.secondary' }} />
              </Box>
              <Typography variant="body2" noWrap sx={{ mt: 0.4, mb: 0.8, fontWeight: 600 }}>
                {target.name}
              </Typography>
              <Button
                size="small"
                variant={target.isLiveSelected ? 'outlined' : 'contained'}
                disabled={switching || target.isLiveSelected || target.mode === 'preset'}
                startIcon={<SwapHorizRounded />}
                onClick={() => void handleSwitchLiveProxy()}
                fullWidth
              >
                {target.isLiveSelected
                  ? '已是当前活动节点'
                  : target.mode === 'preset'
                    ? '选择真实节点后可切换'
                    : '设为当前代理'}
              </Button>
            </Card>
          </Grid>
        </Grid>
      </Box>
    </BasePage>
  )
}

export default TrafficMapPage
