import {
  ArrowDownwardRounded,
  ArrowUpwardRounded,
  CancelRounded,
  CheckCircleRounded,
  ContentCopyRounded,
  MyLocationRounded,
  PublicRounded,
  RefreshRounded,
  SwapHorizRounded,
  TroubleshootRounded,
  VisibilityOffOutlined,
  VisibilityOutlined,
  WarningAmberRounded,
} from '@mui/icons-material'
import {
  Box,
  Button,
  Card,
  Checkbox,
  Chip,
  CircularProgress,
  Divider,
  FormControl,
  FormControlLabel,
  Grid,
  IconButton,
  MenuItem,
  Select,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
  alpha,
  useTheme,
} from '@mui/material'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { WORLD_MAP_META, WORLD_MAP_PATHS } from '@/assets/world-map-data'
import { BasePage } from '@/components/base'
import { useTrafficData } from '@/hooks/use-traffic-data'
import {
  useAppRefreshers,
  useClashConfigData,
  useProxiesData,
  useRulesData,
} from '@/providers/app-data-context'
import {
  getClashMode,
  getProxyView,
  switchProxyNode,
  trafficMapDiagnose,
  trafficMapLocateOrigin,
  type OriginLocation_Serialize,
  type TrafficMapDiagnosis_Serialize,
} from '@/services/cmds'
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
  evalQuadCurvePoint,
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
  rootGroupName: string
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

function isMainSelectorName(name: string): boolean {
  const lower = name.toLowerCase()
  return [
    '节点选择',
    '选择节点',
    '手动切换',
    '默认代理',
    '国外流量',
    'proxy',
    'select',
    '🚀',
    '🔰',
    '✈️',
  ].some((kw) => name.includes(kw) || lower.includes(kw))
}

function resolveStartGroup(
  view: ProxyViewV1,
  clashMode: string,
  matchRuleGroup: string | null,
): ProxyGroupView | undefined {
  if (clashMode === 'global' && view.global) {
    return view.global
  }

  if (matchRuleGroup) {
    const byMatch = view.groups.find((g) => g.name === matchRuleGroup)
    if (byMatch && byMatch.now && byMatch.now !== 'DIRECT' && byMatch.now !== 'REJECT') {
      return byMatch
    }
  }

  const byMainName = view.groups.find(
    (g) =>
      g.type === 'Selector' &&
      isMainSelectorName(g.name) &&
      g.now &&
      g.now !== 'DIRECT' &&
      g.now !== 'REJECT',
  )
  if (byMainName) return byMainName

  const anySelector = view.groups.find(
    (g) => g.type === 'Selector' && g.now && g.now !== 'DIRECT' && g.now !== 'REJECT',
  )
  return anySelector ?? view.groups[0] ?? view.global ?? undefined
}

function resolvePrimaryActiveProxy(
  view: ProxyViewV1 | undefined,
  clashMode: string,
  matchRuleGroup: string | null,
): ResolvedActiveProxy | null {
  if (!view || (!view.groups.length && !view.global)) return null
  const startGroup = resolveStartGroup(view, clashMode, matchRuleGroup)
  if (!startGroup) return null

  let currentGroup: ProxyGroupView | undefined = startGroup
  let deepestEditableGroup = startGroup.name
  const visited = new Set<string>()
  let leafNode: ProxyNodeView | undefined
  let leafName = startGroup.now ?? ''

  while (currentGroup && !visited.has(currentGroup.name)) {
    visited.add(currentGroup.name)
    if (clashMode === 'global' && view.global && currentGroup.name === view.global.name) {
      deepestEditableGroup = currentGroup.name
    } else if (currentGroup.type === 'Selector') {
      deepestEditableGroup = currentGroup.name
    }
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
    groupName: deepestEditableGroup,
    rootGroupName: startGroup.name,
    nodeName: leafName,
    nodeType: leafNode?.type ?? 'Proxy',
    delayMs: getLatestDelay(leafNode),
    geo: leafName ? inferNodeGeo(leafName) : null,
  }
}

const ORIGIN_STORAGE_KEY = 'verge_custom_map_origin_mode'
const AUTO_ORIGIN_CACHE_KEY = 'verge_custom_map_auto_origin'
const AUTO_DIAG_STORAGE_KEY = 'verge_custom_map_auto_diag'

interface AutoOriginState {
  name: string
  full: string
  lat: number
  lon: number
  iso: string
  isp: string
}

function loadCachedAutoOrigin(): AutoOriginState | null {
  try {
    const raw = localStorage.getItem(AUTO_ORIGIN_CACHE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<AutoOriginState>
    if (
      typeof parsed.name === 'string' &&
      parsed.name &&
      typeof parsed.lat === 'number' &&
      typeof parsed.lon === 'number'
    ) {
      return {
        name: parsed.name,
        full: typeof parsed.full === 'string' && parsed.full ? parsed.full : `中国 · ${parsed.name}`,
        lat: parsed.lat,
        lon: parsed.lon,
        iso: typeof parsed.iso === 'string' && parsed.iso ? parsed.iso : 'CHN',
        isp: typeof parsed.isp === 'string' ? parsed.isp : '',
      }
    }
  } catch {}
  return null
}

function maskIpAddress(ip: string): string {
  if (!ip) return '--'
  if (ip.includes('.')) {
    const parts = ip.split('.')
    if (parts.length === 4) {
      return `${parts[0]}.${parts[1]}.***.***`
    }
  }
  if (ip.includes(':')) {
    const parts = ip.split(':')
    if (parts.length >= 3) {
      return `${parts[0]}:${parts[1]}:****:****`
    }
  }
  return ip
}

const TrafficMapPage = () => {
  const theme = useTheme()
  const isDark = theme.palette.mode === 'dark'
  const { proxyView } = useProxiesData()
  const { clashConfig } = useClashConfigData()
  const { rules } = useRulesData()
  const { refreshProxy, refreshClashConfig } = useAppRefreshers()
  const { response: trafficResp } = useTrafficData()
  const traffic = trafficResp?.data

  // Immediately refresh proxy & mode on entering Traffic Map so node switches from Proxies page are never stale
  useEffect(() => {
    void refreshProxy()
    void refreshClashConfig()
  }, [refreshProxy, refreshClashConfig])

  const clashMode = (clashConfig?.mode || 'rule').toLowerCase()
  const matchRuleGroup = useMemo(() => {
    const match = rules.find(
      (r) => typeof r.type === 'string' && r.type.toUpperCase() === 'MATCH',
    )
    return match?.proxy?.trim() || null
  }, [rules])

  const [originKey, setOriginKey] = useState<string>(() => {
    try {
      return localStorage.getItem(ORIGIN_STORAGE_KEY) || 'auto'
    } catch {
      return 'auto'
    }
  })
  const [autoOrigin, setAutoOrigin] = useState<AutoOriginState | null>(() => loadCachedAutoOrigin())
  const [locatingOrigin, setLocatingOrigin] = useState<boolean>(false)

  // 'live' follows Clash Verge active proxy; 'node:<name>' previews a real node; 'preset:<key>' previews preset city
  const [selection, setSelection] = useState<string>('live')
  const [viewMode, setViewMode] = useState<MapViewMode>('auto')
  const [showRelay, setShowRelay] = useState<boolean>(false)
  const [showBidir, setShowBidir] = useState<boolean>(true)
  const [switching, setSwitching] = useState<boolean>(false)
  const [diagnosing, setDiagnosing] = useState<boolean>(false)
  const [showRawIp, setShowRawIp] = useState<boolean>(false)
  const [autoDiag, setAutoDiag] = useState<boolean>(() => {
    try {
      return localStorage.getItem(AUTO_DIAG_STORAGE_KEY) === '1'
    } catch {
      return false
    }
  })
  const [diagCache, setDiagCache] = useState<Record<string, TrafficMapDiagnosis_Serialize>>({})
  const autoDiagInFlightRef = useRef<string | null>(null)

  const refreshRealOrigin = useCallback(async (silent = true) => {
    try {
      setLocatingOrigin(true)
      const loc: OriginLocation_Serialize = await trafficMapLocateOrigin()
      const next: AutoOriginState = {
        name: loc.city || loc.region || loc.country || '本机',
        full: [loc.country, loc.city || loc.region].filter(Boolean).join(' · ') || '本机真实位置',
        lat: loc.latitude,
        lon: loc.longitude,
        iso: loc.iso3 || 'CHN',
        isp: loc.isp || '',
      }
      setAutoOrigin(next)
      try {
        localStorage.setItem(AUTO_ORIGIN_CACHE_KEY, JSON.stringify(next))
      } catch {}
      if (!silent) {
        showNotice.success(
          `已自动定位真实起点：${next.full}${next.isp ? ` (${next.isp})` : ''}`,
        )
      }
    } catch (err) {
      if (!silent) {
        showNotice.error(err)
      }
    } finally {
      setLocatingOrigin(false)
    }
  }, [])

  useEffect(() => {
    void refreshRealOrigin(true)
  }, [refreshRealOrigin])

  const origin = useMemo(() => {
    if (originKey === 'auto') {
      if (autoOrigin) {
        return {
          key: 'auto',
          name: autoOrigin.name,
          full: autoOrigin.full,
          lat: autoOrigin.lat,
          lon: autoOrigin.lon,
          iso: autoOrigin.iso,
          isp: autoOrigin.isp,
          isAuto: true,
        }
      }
      return {
        ...ORIGIN_CITIES[0],
        key: 'auto',
        name: locatingOrigin ? '定位中' : ORIGIN_CITIES[0].name,
        isp: '',
        isAuto: true,
      }
    }
    const found = ORIGIN_CITIES.find((c) => c.key === originKey) ?? ORIGIN_CITIES[0]
    return { ...found, isp: '', isAuto: false }
  }, [originKey, autoOrigin, locatingOrigin])

  const activeProxy = useMemo(
    () => resolvePrimaryActiveProxy(proxyView, clashMode, matchRuleGroup),
    [proxyView, clashMode, matchRuleGroup],
  )

  // Collect all selectable proxy nodes from Clash Verge live view with inferred geography
  const liveNodes = useMemo(() => {
    if (!proxyView) return []
    const primaryGroup =
      (activeProxy?.groupName &&
        (proxyView.global?.name === activeProxy.groupName
          ? proxyView.global
          : proxyView.groups.find((g) => g.name === activeProxy.groupName))) ||
      resolveStartGroup(proxyView, clashMode, matchRuleGroup)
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
  }, [proxyView, activeProxy?.groupName, clashMode, matchRuleGroup])

  // Resolve current map target (live proxy -> fallback Kyoto showcase -> or user picked node/preset)
  const target = useMemo(() => {
    const kyotoPreset = PRESET_DESTINATIONS[0]

    if (selection === 'live') {
      if (activeProxy?.nodeName) {
        const fallbackGeo: NodeGeoInfo = {
          city: kyotoPreset.city,
          shortCity: kyotoPreset.label,
          iso: kyotoPreset.iso,
          lat: kyotoPreset.lat,
          lon: kyotoPreset.lon,
          relay: null,
        }
        return {
          mode: 'live' as const,
          name: activeProxy.nodeName,
          groupName: activeProxy.groupName,
          type: activeProxy.nodeType,
          delayMs: activeProxy.delayMs,
          geo: activeProxy.geo ?? fallbackGeo,
          claimedGeoKnown: Boolean(activeProxy.geo),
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
          claimedGeoKnown: true,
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
        claimedGeoKnown: true,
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
          claimedGeoKnown: true,
          isLiveSelected: activeProxy?.nodeName === found.name,
        }
      }
    }

    return {
      mode: 'preset' as const,
      name: '暂无活动节点（请先导入订阅）',
      groupName: '',
      type: 'Proxy',
      delayMs: null,
      geo: {
        city: kyotoPreset.city,
        shortCity: kyotoPreset.label,
        iso: kyotoPreset.iso,
        lat: kyotoPreset.lat,
        lon: kyotoPreset.lon,
        relay: null,
      },
      claimedGeoKnown: false,
      isLiveSelected: false,
    }
  }, [selection, activeProxy, liveNodes])

  const handleOriginChange = (key: string) => {
    setOriginKey(key)
    try {
      localStorage.setItem(ORIGIN_STORAGE_KEY, key)
    } catch {}
    if (key === 'auto' && !autoOrigin) {
      void refreshRealOrigin(true)
    }
  }

  const handleAutoDiagToggle = (checked: boolean) => {
    setAutoDiag(checked)
    try {
      localStorage.setItem(AUTO_DIAG_STORAGE_KEY, checked ? '1' : '0')
    } catch {}
  }

  const activeNodeKey = activeProxy?.nodeName || '__live__'
  const activeDiag = target.isLiveSelected ? (diagCache[activeNodeKey] ?? null) : null

  const runDiagnosis = useCallback(
    async (silent = false) => {
      try {
        setDiagnosing(true)
        if (!silent) {
          setSelection('live')
        }
        // Fetch live proxy view & clash mode right before probing so switching nodes on Proxies page is reflected immediately
        const [freshView, freshModeRaw] = await Promise.all([
          getProxyView().catch(() => proxyView),
          getClashMode().catch(() => clashMode),
        ])
        const freshMode = (freshModeRaw || clashMode || 'rule').toLowerCase()
        const freshResolved =
          resolvePrimaryActiveProxy(freshView, freshMode, matchRuleGroup) ?? activeProxy

        const probeName = freshResolved?.nodeName || ''
        const claimedIso = freshResolved?.geo?.iso ?? null
        const claimedCity = freshResolved?.geo?.city ?? null
        const cacheKey = probeName || '__live__'

        const res = await trafficMapDiagnose(
          probeName || null,
          claimedIso,
          claimedCity,
          origin.lat,
          origin.lon,
        )
        setDiagCache((prev) => ({ ...prev, [cacheKey]: res }))
        await Promise.all([refreshProxy(), refreshClashConfig()])

        if (!silent) {
          if (res.failed_stage) {
            showNotice.error(res.summary)
          } else if (res.egress?.geo_mismatch || res.egress?.residential_claim_mismatch) {
            showNotice.info(res.summary)
          } else {
            showNotice.success(res.summary)
          }
        }
      } catch (err) {
        if (!silent) {
          showNotice.error(err)
        }
      } finally {
        setDiagnosing(false)
      }
    },
    [activeProxy, proxyView, clashMode, matchRuleGroup, origin.lat, origin.lon, refreshProxy, refreshClashConfig],
  )

  useEffect(() => {
    if (!autoDiag || !activeProxy?.nodeName) return
    const key = activeProxy.nodeName
    if (diagCache[key] || autoDiagInFlightRef.current === key) return
    autoDiagInFlightRef.current = key
    void runDiagnosis(true).finally(() => {
      if (autoDiagInFlightRef.current === key) {
        autoDiagInFlightRef.current = null
      }
    })
  }, [autoDiag, activeProxy?.nodeName, diagCache, runDiagnosis])

  const handleCopyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      showNotice.success('已复制到剪贴板')
    } catch {
      showNotice.error('复制失败')
    }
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

  // Real measured destination override when diagnosis succeeded for the active live proxy
  const realEgress = activeDiag?.egress ?? null
  const hasRealCoords =
    Boolean(realEgress) &&
    realEgress?.latitude !== null &&
    realEgress?.longitude !== null &&
    (Math.abs(realEgress?.latitude ?? 0) > 0.001 || Math.abs(realEgress?.longitude ?? 0) > 0.001)

  const effectiveDest = useMemo(() => {
    if (hasRealCoords && realEgress && realEgress.latitude !== null && realEgress.longitude !== null) {
      const realLabel = realEgress.city
        ? `${realEgress.country_name || realEgress.country_code} · ${realEgress.city}`
        : realEgress.country_name || realEgress.country_code || target.geo.city
      return {
        lat: realEgress.latitude,
        lon: realEgress.longitude,
        iso: realEgress.country_iso3 || target.geo.iso,
        city: realLabel,
        isMeasured: true,
        geoMismatch: realEgress.geo_mismatch,
      }
    }
    return {
      lat: target.geo.lat,
      lon: target.geo.lon,
      iso: target.geo.iso,
      city: target.geo.city,
      isMeasured: false,
      geoMismatch: false,
    }
  }, [hasRealCoords, realEgress, target.geo])

  const failedStage = activeDiag?.failed_stage ?? null
  const useRelay = showRelay && Boolean(target.geo.relay) && target.geo.relay?.city !== origin.full

  // Map geometry & viewBox computation
  const mapRender = useMemo(() => {
    const pOrigin = projectGeo(origin.lon, origin.lat)
    const pDest = projectGeo(effectiveDest.lon, effectiveDest.lat)
    const pClaimed =
      effectiveDest.geoMismatch && target.claimedGeoKnown
        ? projectGeo(target.geo.lon, target.geo.lat)
        : null
    const pRelay = useRelay && target.geo.relay
      ? projectGeo(target.geo.relay.lon, target.geo.relay.lat)
      : null

    const pts = [pOrigin, ...(pRelay ? [pRelay] : []), pDest, ...(pClaimed ? [pClaimed] : [])]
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

    // Clickable real subscription node pins only
    const cityMap = new Map<string, { city: string; selectionId: string; lat: number; lon: number }>()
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
      pClaimed,
      pRelay,
      vb,
      s,
      legs,
      gratLines,
      cityDots: Array.from(cityMap.values()),
    }
  }, [origin, target, effectiveDest, useRelay, viewMode, liveNodes])

  // Distance & physics RTT
  const distKm = useMemo(() => {
    if (useRelay && target.geo.relay) {
      return (
        haversineKm(origin.lat, origin.lon, target.geo.relay.lat, target.geo.relay.lon) +
        haversineKm(target.geo.relay.lat, target.geo.relay.lon, effectiveDest.lat, effectiveDest.lon)
      )
    }
    return haversineKm(origin.lat, origin.lon, effectiveDest.lat, effectiveDest.lon)
  }, [origin, target, effectiveDest, useRelay])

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
  const cardTileSx = {
    boxSizing: 'border-box' as const,
    p: 2,
    borderRadius: 2,
    bgcolor: cardBg,
    border: '1px solid',
    borderColor: 'divider',
    height: '100%',
  }
  const telemetryCardSx = {
    boxSizing: 'border-box' as const,
    p: 1.8,
    borderRadius: 2,
    bgcolor: cardBg,
    border: '1px solid',
    borderColor: 'divider',
    height: '100%',
    display: 'flex',
    flexDirection: 'column' as const,
    justifyContent: 'space-between',
    gap: 0.4,
  }
  const cPrimary = theme.palette.primary.main
  const cFlow = isDark ? theme.palette.primary.light : theme.palette.primary.main
  const cGreen = theme.palette.success.main
  const cAmber = theme.palette.warning.main
  const cRed = theme.palette.error.main
  const cOcean = isDark ? '#232531' : '#F3F6FA'
  const cLand = isDark ? '#343746' : '#FFFFFF'
  const cLandStroke = isDark ? 'rgba(255,255,255,0.12)' : '#D4DCE5'
  const cGrat = isDark ? 'rgba(255,255,255,0.045)' : 'rgba(15,23,42,0.055)'
  const cLabelBg = isDark ? 'rgba(40,42,54,0.92)' : 'rgba(255,255,255,0.94)'
  const cLabelBd = isDark ? 'rgba(255,255,255,0.14)' : 'rgba(0,0,0,0.1)'
  const cLabelTx = theme.palette.text.primary

  const { vb, s, pOrigin, pDest, pClaimed, pRelay, legs, gratLines, cityDots } = mapRender
  const triPoints = (sc: number) =>
    `${(-6.5 * sc).toFixed(2)},${(-4.6 * sc).toFixed(2)} ${(8.2 * sc).toFixed(2)},0 ${(-6.5 * sc).toFixed(2)},${(4.6 * sc).toFixed(2)} ${(-3.0 * sc).toFixed(2)},0`

  const renderFaultCross = (pt: { x: number; y: number }, badgeText: string) => {
    const r = 10.5 * s
    const xArm = 4.4 * s
    const fs = 10.2 * s
    const bw = Math.max(82 * s, badgeText.length * fs * 1.05 + 18 * s)
    const bh = 22 * s
    const bx = Math.max(vb.x + 6 * s, Math.min(vb.x + vb.w - bw - 6 * s, pt.x - bw * 0.5))
    const byRaw = pt.y - r - bh - 6 * s
    const by = byRaw < vb.y + 8 * s ? pt.y + r + 6 * s : byRaw

    return (
      <g>
        <circle cx={pt.x} cy={pt.y} r={r} fill="none" stroke={cRed} strokeWidth={2.2 * s} opacity={0.85}>
          <animate attributeName="r" values={`${r};${r * 2.15}`} dur="1.5s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0.85;0" dur="1.5s" repeatCount="indefinite" />
        </circle>
        <circle
          cx={pt.x}
          cy={pt.y}
          r={r}
          fill={cRed}
          stroke="#ffffff"
          strokeWidth={2 * s}
          filter="url(#vergeMapGlow)"
        />
        <line
          x1={pt.x - xArm}
          y1={pt.y - xArm}
          x2={pt.x + xArm}
          y2={pt.y + xArm}
          stroke="#ffffff"
          strokeWidth={2.3 * s}
          strokeLinecap="round"
        />
        <line
          x1={pt.x + xArm}
          y1={pt.y - xArm}
          x2={pt.x - xArm}
          y2={pt.y + xArm}
          stroke="#ffffff"
          strokeWidth={2.3 * s}
          strokeLinecap="round"
        />
        <rect
          x={bx}
          y={by}
          width={bw}
          height={bh}
          rx={5 * s}
          fill={cRed}
          stroke="#ffffff"
          strokeWidth={0.9 * s}
        />
        <text
          x={bx + bw * 0.5}
          y={by + bh * 0.67}
          textAnchor="middle"
          fill="#ffffff"
          fontSize={fs}
          fontWeight={700}
        >
          {badgeText}
        </text>
      </g>
    )
  }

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
  const destSub = failedStage
    ? failedStage === 'local'
      ? '本机 / 内核异常'
      : failedStage === 'entry'
        ? '入口节点断连'
        : '海外落地断连'
    : effectiveDest.isMeasured && realEgress
      ? `实测出口 · ${realEgress.residential_label}`
      : target.delayMs
        ? `${target.delayMs} ms · ${target.isLiveSelected ? '使用中' : '在线'}`
        : target.isLiveSelected
          ? '当前使用中'
          : target.type

  const resBadgeColor = (grade?: string): 'success' | 'primary' | 'warning' | 'error' | 'default' => {
    switch (grade) {
      case 'strong_residential':
        return 'success'
      case 'isp_commercial':
        return 'primary'
      case 'broadcast_suspect':
        return 'warning'
      case 'datacenter':
        return 'error'
      default:
        return 'default'
    }
  }

  return (
    <BasePage
      title="流量地图"
      header={
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.2 }}>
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
          <Button
            size="small"
            variant="contained"
            color={failedStage ? 'error' : 'primary'}
            disabled={diagnosing}
            startIcon={diagnosing ? <CircularProgress size={14} color="inherit" /> : <TroubleshootRounded />}
            onClick={() => void runDiagnosis(false)}
          >
            {diagnosing ? '诊断探测中...' : '实测出口 & 诊断'}
          </Button>
        </Box>
      }
    >
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {/* Top Controls Row */}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
          <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}>
            <FormControl size="small" sx={{ minWidth: 175 }}>
              <Select value={originKey} onChange={(e) => handleOriginChange(e.target.value)}>
                <MenuItem value="auto">
                  📍 自动定位：
                  {autoOrigin
                    ? `${autoOrigin.name}${autoOrigin.isp ? ` · ${autoOrigin.isp}` : ''}`
                    : locatingOrigin
                      ? '定位中...'
                      : '本机真实位置'}
                </MenuItem>
                <Divider />
                {ORIGIN_CITIES.map((c) => (
                  <MenuItem key={c.key} value={c.key}>
                    手动起点：{c.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <Tooltip title="重新定位本机真实地理位置">
              <span>
                <IconButton
                  size="small"
                  disabled={locatingOrigin}
                  onClick={() => {
                    handleOriginChange('auto')
                    void refreshRealOrigin(false)
                  }}
                >
                  {locatingOrigin ? <CircularProgress size={16} /> : <RefreshRounded fontSize="small" />}
                </IconButton>
              </span>
            </Tooltip>
          </Box>

          <FormControl size="small" sx={{ flex: 1, minWidth: 260, maxWidth: 460 }}>
            <Select value={selection} onChange={(e) => setSelection(e.target.value)}>
              <MenuItem value="live">
                ⚡ 跟随当前代理 [{clashMode === 'global' ? '全局' : clashMode === 'direct' ? '直连' : activeProxy?.groupName || '规则'}]
                {activeProxy?.nodeName ? ` ${activeProxy.nodeName}` : ''}
              </MenuItem>
              {liveNodes.map((n) => (
                <MenuItem key={`node:${n.name}`} value={`node:${n.name}`}>
                  🌐 {n.name} · {n.geo.city}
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

        {/* Map Display Toggles */}
        <Box
          sx={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-end',
            flexWrap: 'wrap',
            gap: 1,
            my: -0.5,
          }}
        >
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
          <FormControlLabel
            control={
              <Checkbox
                size="small"
                checked={autoDiag}
                onChange={(e) => handleAutoDiagToggle(e.target.checked)}
              />
            }
            label={<Typography variant="caption">切节点自动实测</Typography>}
          />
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
                const isDestCountry = reg.id === effectiveDest.iso
                const isOriginCountry = reg.id === origin.iso && !isDestCountry
                const destFillColor = failedStage ? cRed : cGreen
                return (
                  <path
                    key={`${reg.id}_${reg.d.slice(0, 14)}`}
                    d={reg.d}
                    fill={
                      isDestCountry
                        ? alpha(destFillColor, isDark ? 0.18 : 0.13)
                        : isOriginCountry
                          ? alpha(failedStage === 'local' ? cRed : cPrimary, isDark ? 0.17 : 0.11)
                          : cLand
                    }
                    stroke={
                      isDestCountry
                        ? alpha(destFillColor, 0.55)
                        : isOriginCountry
                          ? alpha(failedStage === 'local' ? cRed : cPrimary, 0.48)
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

            {/* Claimed-vs-Real Geo Drift Dotted Indicator */}
            {pClaimed && (
              <g>
                <line
                  x1={pClaimed.x}
                  y1={pClaimed.y}
                  x2={pDest.x}
                  y2={pDest.y}
                  stroke={cAmber}
                  strokeWidth={1.6 * s}
                  strokeDasharray={`${4 * s} ${3.5 * s}`}
                  opacity={0.85}
                />
                <circle
                  cx={pClaimed.x}
                  cy={pClaimed.y}
                  r={4.2 * s}
                  fill="none"
                  stroke={cAmber}
                  strokeWidth={1.8 * s}
                  strokeDasharray={`${2.2 * s} ${2 * s}`}
                />
                <text
                  x={pClaimed.x}
                  y={pClaimed.y - 8 * s}
                  textAnchor="middle"
                  fill={cAmber}
                  fontSize={9.6 * s}
                  fontWeight={700}
                >
                  标称：{target.geo.shortCity}
                </text>
              </g>
            )}

            {/* Route Arcs + Flowing Directional Triangles OR Red Fault Line + Red Cross */}
            <g>
              {legs.map((leg, legIdx) => {
                const cv = computeQuadCurve(leg.from, leg.to, 1, leg.factor)
                const isMultiLeg = legs.length === 2
                let legState: 'healthy' | 'broken' | 'unreachable' = 'healthy'
                let crossT: number | null = null
                let crossLabel = ''

                if (failedStage === 'local') {
                  legState = legIdx === 0 ? 'broken' : 'unreachable'
                  if (legIdx === 0) {
                    crossT = 0.16
                    crossLabel = '本机 / 内核异常'
                  }
                } else if (failedStage === 'entry') {
                  if (isMultiLeg) {
                    legState = legIdx === 0 ? 'broken' : 'unreachable'
                    if (legIdx === 0) {
                      crossT = 0.5
                      crossLabel = '入口节点断连'
                    }
                  } else {
                    legState = 'broken'
                    crossT = 0.34
                    crossLabel = '入口握手失败'
                  }
                } else if (failedStage === 'egress') {
                  if (isMultiLeg) {
                    legState = legIdx === 0 ? 'healthy' : 'broken'
                    if (legIdx === 1) {
                      crossT = 0.5
                      crossLabel = '海外落地断连'
                    }
                  } else {
                    legState = 'broken'
                    crossT = 0.68
                    crossLabel = '入口通 · 落地断连'
                  }
                }

                const lineColor =
                  legState === 'broken'
                    ? cRed
                    : legState === 'unreachable'
                      ? alpha(cRed, 0.45)
                      : leg.isRelay
                        ? cAmber
                        : cPrimary
                const flowColor = leg.isRelay ? cAmber : cFlow
                const count = cv.dist < 42 * s ? 1 : cv.dist < 110 * s ? 2 : 3
                const dur = leg.isRelay ? baseDur * 0.72 : baseDur

                const rcv =
                  showBidir && legState === 'healthy'
                    ? computeQuadCurve(leg.to, leg.from, -1, leg.factor * 0.85)
                    : null
                const rCount = rcv && rcv.dist < 42 * s ? 1 : 2

                const faultPt =
                  crossT !== null ? evalQuadCurvePoint(leg.from, cv.cx, cv.cy, leg.to, crossT) : null

                return (
                  <g key={leg.id}>
                    {/* Outbound Route Glow & Line */}
                    <path
                      d={cv.d}
                      fill="none"
                      stroke={lineColor}
                      strokeWidth={(legState === 'broken' ? 7.5 : 6.5) * s}
                      strokeLinecap="round"
                      opacity={legState === 'unreachable' ? 0.1 : 0.22}
                    />
                    <path
                      d={cv.d}
                      fill="none"
                      stroke={lineColor}
                      strokeWidth={(legState === 'broken' ? 2.8 : 2.3) * s}
                      strokeLinecap="round"
                      strokeDasharray={
                        legState === 'broken'
                          ? `${7 * s} ${5 * s}`
                          : legState === 'unreachable'
                            ? `${4 * s} ${5 * s}`
                            : undefined
                      }
                      opacity={legState === 'unreachable' ? 0.48 : 0.96}
                    />

                    {/* Animated Outbound Directional Triangles */}
                    {legState === 'healthy' &&
                      [0, 1, 2].slice(0, count).map((slot) => {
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

                    {/* Fault Red Cross Marker */}
                    {faultPt && renderFaultCross(faultPt, crossLabel)}

                    {/* Optional Bidirectional Return Flow (only on healthy segments) */}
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
                failedStage === 'local' ? cRed : cPrimary,
                `${origin.name} · 本机`,
                failedStage === 'local'
                  ? '本地异常'
                  : origin.isAuto && autoOrigin
                    ? `真实起点${origin.isp ? ` · ${origin.isp}` : ''}`
                    : '手动起点',
                destOnRight ? 'left' : 'right',
              )}
              {pRelay &&
                target.geo.relay &&
                renderCalloutPin(
                  pRelay,
                  failedStage === 'entry' ? cRed : cAmber,
                  target.geo.relay.short,
                  failedStage === 'entry' ? '入口断连' : '国内专线中转',
                  'bottom',
                )}
              {renderCalloutPin(
                pDest,
                failedStage ? cRed : cGreen,
                effectiveDest.city,
                destSub,
                destOnRight ? 'right' : 'left',
              )}
            </g>
          </svg>

          {/* Top-Left Live Drift / Fault / Mismatch Overlay Banner */}
          {(failedStage || realEgress?.geo_mismatch || realEgress?.residential_claim_mismatch) && (
            <Box
              sx={{
                position: 'absolute',
                left: 12,
                top: 10,
                display: 'flex',
                flexWrap: 'wrap',
                gap: 0.8,
                maxWidth: 'calc(100% - 24px)',
              }}
            >
              {failedStage && activeDiag && (
                <Chip
                  size="small"
                  icon={<CancelRounded />}
                  color="error"
                  label={activeDiag.summary}
                  sx={{ fontWeight: 600, maxWidth: '100%' }}
                />
              )}
              {realEgress?.geo_mismatch && (
                <Chip
                  size="small"
                  icon={<WarningAmberRounded />}
                  color="warning"
                  label={`位置漂移：标称 ${target.geo.city} → 实测 ${effectiveDest.city} (${realEgress.country_code})`}
                  sx={{ fontWeight: 600 }}
                />
              )}
              {realEgress?.residential_claim_mismatch && (
                <Chip
                  size="small"
                  icon={<WarningAmberRounded />}
                  color="error"
                  label={`家宽标称与实测不符：实测为 ${realEgress.residential_label}`}
                  sx={{ fontWeight: 600 }}
                />
              )}
            </Box>
          )}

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
              <Box sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: failedStage ? cRed : cGreen }} />
              <span>{effectiveDest.isMeasured ? '实测出口' : '目标服务器'}</span>
            </Box>
            {failedStage && (
              <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.6, color: cRed, fontWeight: 700 }}>
                <span>✕ 故障断点</span>
              </Box>
            )}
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
            <Card elevation={0} sx={telemetryCardSx}>
              <Typography variant="caption" color="text.secondary" noWrap>
                当前流量路径
              </Typography>
              <Typography variant="subtitle1" noWrap sx={{ fontWeight: 700 }} title={effectiveDest.city}>
                {useRelay && target.geo.relay
                  ? `${origin.name} → ${target.geo.relay.short} → ${effectiveDest.city}`
                  : `${origin.name} → ${effectiveDest.city}`}
              </Typography>
              <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace', display: 'block' }} noWrap>
                {fmtCoord(origin.lat, origin.lon)} → {fmtCoord(effectiveDest.lat, effectiveDest.lon)}
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={telemetryCardSx}>
              <Typography variant="caption" color="text.secondary" noWrap>
                大圆直线距离
              </Typography>
              <Typography variant="subtitle1" sx={{ fontWeight: 700, fontFamily: 'monospace' }}>
                {distKm.toLocaleString()} km
              </Typography>
              <Typography variant="caption" color="text.secondary" noWrap>
                理论光纤往返下限 ≈ {fiberMinMs} ms
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={telemetryCardSx}>
              <Typography variant="caption" color="text.secondary" noWrap>
                节点延迟与状态
              </Typography>
              <Typography
                variant="subtitle1"
                sx={{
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
              <Typography variant="caption" color="text.secondary" noWrap>
                {target.isLiveSelected ? '正在代理本机流量' : '点击右侧切换为当前代理'}
              </Typography>
            </Card>
          </Grid>

          <Grid size={{ xs: 12, sm: 6, md: 3 }}>
            <Card elevation={0} sx={telemetryCardSx}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <Typography variant="caption" color="text.secondary" noWrap>
                  目标节点
                </Typography>
                <PublicRounded sx={{ fontSize: 15, color: 'text.secondary' }} />
              </Box>
              <Typography variant="body2" noWrap sx={{ fontWeight: 600 }} title={target.name}>
                {target.name}
              </Typography>
              <Button
                size="small"
                variant={target.isLiveSelected ? 'outlined' : 'contained'}
                disabled={switching || target.isLiveSelected || target.mode === 'preset'}
                startIcon={<SwapHorizRounded />}
                onClick={() => void handleSwitchLiveProxy()}
                fullWidth
                sx={{ whiteSpace: 'nowrap' }}
              >
                {target.isLiveSelected
                  ? '当前使用中'
                  : target.mode === 'preset'
                    ? '选择真实节点'
                    : '设为当前代理'}
              </Button>
            </Card>
          </Grid>
        </Grid>

        {/* Bottom Diagnosis Row: 3-Segment Fault Diagnosis + Real Egress IP & Residential Audit */}
        <Grid container spacing={1.5}>
          <Grid size={{ xs: 12, lg: 6 }}>
            <Card elevation={0} sx={cardTileSx}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 1.2 }}>
                <Box>
                  <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                    三段链路断线诊断（本机 → 入口 → 落地）
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {activeDiag
                      ? `上次检测 ${activeDiag.checked_at} · 代理端口 :${activeDiag.mixed_port}${activeDiag.entry_host ? ` · 入口 ${activeDiag.entry_host}:${activeDiag.entry_port}` : ''}`
                      : '点击顶部「实测出口 & 诊断」并发排查本机内核、入口握手与海外落地'}
                  </Typography>
                </Box>
                <Chip
                  size="small"
                  color={
                    !activeDiag
                      ? 'default'
                      : activeDiag.failed_stage
                        ? 'error'
                        : 'success'
                  }
                  label={
                    !activeDiag
                      ? '未诊断'
                      : activeDiag.failed_stage === 'local'
                        ? '本机 / 内核异常'
                        : activeDiag.failed_stage === 'entry'
                          ? '入口断连'
                          : activeDiag.failed_stage === 'egress'
                            ? '落地断连'
                            : '全链路健康'
                  }
                />
              </Box>

              {!activeDiag ? (
                <Box
                  sx={{
                    py: 3.5,
                    px: 2,
                    borderRadius: 1.5,
                    bgcolor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.025)',
                    border: '1px dashed',
                    borderColor: 'divider',
                    textAlign: 'center',
                  }}
                >
                  <Typography variant="body2" color="text.secondary" sx={{ mb: 1.2 }}>
                    尚未对当前节点执行断线与真实出口诊断
                  </Typography>
                  <Button
                    size="small"
                    variant="contained"
                    disabled={diagnosing}
                    startIcon={diagnosing ? <CircularProgress size={14} color="inherit" /> : <TroubleshootRounded />}
                    onClick={() => void runDiagnosis(false)}
                  >
                    立即实测当前代理节点
                  </Button>
                </Box>
              ) : (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  {activeDiag.segments.map((seg, idx) => {
                    const isFaultPoint = activeDiag.failed_stage === seg.id
                    return (
                      <Box
                        key={seg.id}
                        sx={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: 1.2,
                          p: 1.2,
                          borderRadius: 1.5,
                          bgcolor: isFaultPoint
                            ? alpha(cRed, isDark ? 0.16 : 0.08)
                            : isDark
                              ? 'rgba(255,255,255,0.03)'
                              : 'rgba(0,0,0,0.025)',
                          border: '1px solid',
                          borderColor: isFaultPoint ? alpha(cRed, 0.55) : 'divider',
                        }}
                      >
                        {seg.ok ? (
                          <CheckCircleRounded sx={{ fontSize: 19, color: cGreen, mt: 0.15, flexShrink: 0 }} />
                        ) : (
                          <CancelRounded sx={{ fontSize: 19, color: cRed, mt: 0.15, flexShrink: 0 }} />
                        )}
                        <Box sx={{ flex: 1, minWidth: 0 }}>
                          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                            <Typography variant="body2" sx={{ fontWeight: 700 }}>
                              {`第 ${idx + 1} 段 · ${seg.label}`}
                            </Typography>
                            <Typography
                              variant="caption"
                              sx={{
                                fontFamily: 'monospace',
                                fontWeight: 700,
                                color: seg.ok ? cGreen : cRed,
                                flexShrink: 0,
                              }}
                            >
                              {seg.ok
                                ? seg.latency_ms !== null
                                  ? `${seg.latency_ms} ms`
                                  : '正常'
                                : isFaultPoint
                                  ? '✕ 断点位置'
                                  : '未达'}
                            </Typography>
                          </Box>
                          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.3 }}>
                            {seg.detail}
                          </Typography>
                        </Box>
                      </Box>
                    )
                  })}
                </Box>
              )}
            </Card>
          </Grid>

          <Grid size={{ xs: 12, lg: 6 }}>
            <Card elevation={0} sx={cardTileSx}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 1.2, flexWrap: 'wrap' }}>
                <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>
                  真实出口 IP 定位 & 家宽真伪体检
                </Typography>
                {realEgress && (
                  <Chip
                    size="small"
                    color={resBadgeColor(realEgress.residential_grade)}
                    label={realEgress.residential_label}
                    sx={{ fontWeight: 700 }}
                  />
                )}
              </Box>

              {!realEgress ? (
                <Box
                  sx={{
                    py: 3.5,
                    px: 2,
                    borderRadius: 1.5,
                    bgcolor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.025)',
                    border: '1px dashed',
                    borderColor: 'divider',
                    textAlign: 'center',
                  }}
                >
                  <Typography variant="body2" color="text.secondary">
                    {activeDiag?.failed_stage
                      ? '代理链路已中断，无法获取海外真实出口 IP（请先查看左侧断点原因）'
                      : '点击「实测出口 & 诊断」通过当前代理检测真实落地国家/城市、双 ISP 属性、PTR 反向域名与机房/风控标记'}
                  </Typography>
                </Box>
              ) : (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                  {(realEgress.geo_mismatch || realEgress.residential_claim_mismatch || realEgress.rtt_physics_anomaly) && (
                    <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.8 }}>
                      {realEgress.residential_claim_mismatch && (
                        <Chip
                          size="small"
                          color="error"
                          icon={<WarningAmberRounded />}
                          label="节点名标称家宽/原生，与实测属性不符"
                        />
                      )}
                      {realEgress.geo_mismatch && (
                        <Chip
                          size="small"
                          color="warning"
                          icon={<WarningAmberRounded />}
                          label={`实测 ${realEgress.country_name || realEgress.country_code} ≠ 节点标称 ${target.geo.city}`}
                        />
                      )}
                      {realEgress.rtt_physics_anomaly && (
                        <Chip
                          size="small"
                          color="warning"
                          icon={<WarningAmberRounded />}
                          label="延迟违背光速下限（疑似近处广播/Anycast）"
                        />
                      )}
                    </Box>
                  )}

                  {/* Core Egress Identity Box */}
                  <Box
                    sx={{
                      p: 1.2,
                      borderRadius: 1.5,
                      bgcolor: isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.025)',
                      border: '1px solid',
                      borderColor: 'divider',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 0.65,
                    }}
                  >
                    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Typography variant="caption" color="text.secondary">
                        出口 IP：
                        <Box
                          component="span"
                          sx={{ ml: 0.6, fontFamily: 'monospace', fontWeight: 700, color: 'text.primary', fontSize: 13 }}
                        >
                          {showRawIp ? realEgress.ip : maskIpAddress(realEgress.ip)}
                        </Box>
                      </Typography>
                      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.3 }}>
                        <IconButton size="small" onClick={() => setShowRawIp((v) => !v)} title={showRawIp ? '隐藏 IP' : '显示完整 IP'}>
                          {showRawIp ? <VisibilityOffOutlined sx={{ fontSize: 16 }} /> : <VisibilityOutlined sx={{ fontSize: 16 }} />}
                        </IconButton>
                        <IconButton size="small" onClick={() => void handleCopyText(realEgress.ip)} title="复制 IP">
                          <ContentCopyRounded sx={{ fontSize: 15 }} />
                        </IconButton>
                      </Box>
                    </Box>

                    <Typography variant="caption" color="text.secondary">
                      真实位置：
                      <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>
                        {[realEgress.country_name, realEgress.region, realEgress.city].filter(Boolean).join(' · ') || realEgress.country_code}
                      </Box>
                      {realEgress.real_distance_km > 0 && (
                        <Box component="span" sx={{ ml: 0.8, fontFamily: 'monospace' }}>
                          ({realEgress.real_distance_km.toLocaleString()} km · 光速下限 ≈{realEgress.fiber_min_ms}ms)
                        </Box>
                      )}
                    </Typography>

                    <Typography variant="caption" color="text.secondary" noWrap title={`AS${realEgress.asn} ${realEgress.asn_org}`}>
                      ASN / 运营商：
                      <Box component="span" sx={{ color: 'text.primary', fontFamily: 'monospace' }}>
                        {realEgress.asn > 0 ? `AS${realEgress.asn}` : 'AS--'} {realEgress.asn_org || realEgress.company_name || '未知'}
                      </Box>
                    </Typography>

                    <Typography variant="caption" color="text.secondary" noWrap title={realEgress.reverse_dns || '无 PTR 记录'}>
                      反向解析 (PTR)：
                      <Box component="span" sx={{ color: 'text.primary', fontFamily: 'monospace' }}>
                        {realEgress.reverse_dns || '无 PTR 记录'}
                      </Box>
                    </Typography>
                  </Box>

                  {/* Dual-ISP & Risk Flags */}
                  <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.7 }}>
                    <Chip
                      size="small"
                      variant="outlined"
                      color={realEgress.company_type === 'isp' ? 'success' : realEgress.company_type === 'hosting' ? 'error' : 'default'}
                      label={`归属(Company): ${realEgress.company_type}`}
                      sx={{ fontFamily: 'monospace', fontSize: 11.5 }}
                    />
                    <Chip
                      size="small"
                      variant="outlined"
                      color={realEgress.asn_type === 'isp' ? 'success' : realEgress.asn_type === 'hosting' ? 'error' : 'default'}
                      label={`广播(ASN): ${realEgress.asn_type}`}
                      sx={{ fontFamily: 'monospace', fontSize: 11.5 }}
                    />
                    {realEgress.is_datacenter && <Chip size="small" color="error" label="Datacenter 机房" />}
                    {realEgress.is_proxy && <Chip size="small" color="warning" label="Proxy 代理标记" />}
                    {realEgress.is_vpn && <Chip size="small" color="warning" label="VPN 标记" />}
                    {realEgress.is_abuser && <Chip size="small" color="error" label="Abuser 高风控" />}
                    {realEgress.is_mobile && <Chip size="small" color="info" label="Mobile 移动网" />}
                    {!realEgress.is_datacenter && !realEgress.is_proxy && !realEgress.is_vpn && !realEgress.is_abuser && (
                      <Chip size="small" color="success" variant="outlined" label="无风控/机房标记" />
                    )}
                  </Box>

                  <Divider />

                  {/* Transparent Evidence List */}
                  <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.35 }}>
                    {realEgress.residential_reasons.map((reason) => (
                      <Typography key={reason} variant="caption" color="text.secondary">
                        • {reason}
                      </Typography>
                    ))}
                    <Typography variant="caption" color="text.disabled" sx={{ mt: 0.3 }}>
                      数据源：{realEgress.data_source}（仅作网络属性参考，静态商宽与家庭宽带在公网层可能同为双 ISP）
                    </Typography>
                  </Box>
                </Box>
              )}
            </Card>
          </Grid>
        </Grid>
      </Box>
    </BasePage>
  )
}

export default TrafficMapPage
