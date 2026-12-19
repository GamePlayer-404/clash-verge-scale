import { WORLD_MAP_META } from '@/assets/world-map-data'

export interface GeoPoint {
  lat: number
  lon: number
}

export interface OriginCity extends GeoPoint {
  key: string
  name: string
  full: string
  iso: string
}

export interface RelayHop extends GeoPoint {
  city: string
  short: string
  iso: string
}

export interface NodeGeoInfo extends GeoPoint {
  city: string
  shortCity: string
  iso: string
  relay: RelayHop | null
}

export interface PresetDestination extends GeoPoint {
  key: string
  label: string
  city: string
  iso: string
}

export const ORIGIN_CITIES: OriginCity[] = [
  { key: 'nanjing', name: '南京', full: '中国 · 南京', lat: 32.06, lon: 118.8, iso: 'CHN' },
  { key: 'shanghai', name: '上海', full: '中国 · 上海', lat: 31.23, lon: 121.47, iso: 'CHN' },
  { key: 'hangzhou', name: '杭州', full: '中国 · 杭州', lat: 30.27, lon: 120.15, iso: 'CHN' },
  { key: 'beijing', name: '北京', full: '中国 · 北京', lat: 39.9, lon: 116.4, iso: 'CHN' },
  { key: 'shenzhen', name: '深圳', full: '中国 · 深圳', lat: 22.54, lon: 114.06, iso: 'CHN' },
  { key: 'guangzhou', name: '广州', full: '中国 · 广州', lat: 23.13, lon: 113.26, iso: 'CHN' },
  { key: 'chengdu', name: '成都', full: '中国 · 成都', lat: 30.57, lon: 104.07, iso: 'CHN' },
]

export const PRESET_DESTINATIONS: PresetDestination[] = [
  { key: 'kyoto', label: '日本·京都', city: '日本 · 京都', iso: 'JPN', lat: 35.01, lon: 135.77 },
  { key: 'tokyo', label: '日本·东京', city: '日本 · 东京', iso: 'JPN', lat: 35.68, lon: 139.69 },
  { key: 'taipei', label: '台湾·台北', city: '中国台湾 · 台北', iso: 'TWN', lat: 25.03, lon: 121.56 },
  { key: 'hongkong', label: '中国香港', city: '中国香港', iso: 'HKG', lat: 22.32, lon: 114.17 },
  { key: 'singapore', label: '新加坡', city: '新加坡', iso: 'SGP', lat: 1.35, lon: 103.82 },
  { key: 'seoul', label: '韩国·首尔', city: '韩国 · 首尔', iso: 'KOR', lat: 37.57, lon: 126.98 },
  { key: 'la', label: '美国·洛杉矶', city: '美国 · 洛杉矶', iso: 'USA', lat: 34.05, lon: -118.24 },
  { key: 'london', label: '英国·伦敦', city: '英国 · 伦敦', iso: 'GBR', lat: 51.51, lon: -0.13 },
  { key: 'frankfurt', label: '德国·法兰克福', city: '德国 · 法兰克福', iso: 'DEU', lat: 50.11, lon: 8.68 },
]

const SHANGHAI_RELAY: RelayHop = {
  city: '上海 · 沪港IEPL入口',
  short: '上海IEPL',
  lat: 31.23,
  lon: 121.47,
  iso: 'CHN',
}

const SHENZHEN_RELAY: RelayHop = {
  city: '深圳 · 深港IEPL入口',
  short: '深圳IEPL',
  lat: 22.54,
  lon: 114.06,
  iso: 'CHN',
}

interface GeoRule {
  /** High-confidence keywords: Chinese names, flag emojis, full English names, unmistakable ISP/IATA tags */
  primary: string[]
  /** Fallback ISO-2 / ISO-3 / short ASCII codes matched strictly on ASCII letter boundaries */
  codes: string[]
  city: string
  shortCity: string
  iso: string
  lat: number
  lon: number
}

const GEO_RULES: GeoRule[] = [
  {
    primary: ['京都', '大阪', '关西', 'Osaka', 'Kyoto', 'Kansai', 'KIX', 'ITM'],
    codes: [],
    city: '日本 · 京都',
    shortCity: '京都',
    iso: 'JPN',
    lat: 35.01,
    lon: 135.77,
  },
  {
    primary: ['日本', '东京', '横滨', '名古屋', '福冈', '札幌', '🇯🇵', 'Japan', 'Tokyo', 'SoftBank', 'Docomo', 'KDDI', 'Rakuten', 'TYO', 'NRT', 'HND'],
    codes: ['JP', 'JPN'],
    city: '日本 · 东京',
    shortCity: '东京',
    iso: 'JPN',
    lat: 35.68,
    lon: 139.69,
  },
  {
    primary: ['韩国', '首尔', '釜山', '仁川', '春川', '🇰🇷', 'Korea', 'Seoul', 'Busan', 'Incheon', 'Chuncheon', 'ICN', 'SEL'],
    codes: ['KR', 'KOR'],
    city: '韩国 · 首尔',
    shortCity: '首尔',
    iso: 'KOR',
    lat: 37.57,
    lon: 126.98,
  },
  {
    primary: ['台湾', '台北', '台中', '高雄', '新北', '彰化', '桃园', '🇹🇼', 'Taiwan', 'Taipei', 'HiNet', 'Chunghwa', 'TPE'],
    codes: ['TW', 'TWN'],
    city: '中国台湾 · 台北',
    shortCity: '台北',
    iso: 'TWN',
    lat: 25.03,
    lon: 121.56,
  },
  {
    primary: ['香港', '深港', '沪港', '广港', '🇭🇰', 'Hong Kong', 'HongKong', 'HKT', 'HKBN', 'HGC', 'PCCW', 'HKG'],
    codes: ['HK'],
    city: '中国香港',
    shortCity: '香港',
    iso: 'HKG',
    lat: 22.32,
    lon: 114.17,
  },
  {
    primary: ['澳门', '🇲🇴', 'Macau', 'Macao'],
    codes: ['MO', 'MAC'],
    city: '中国澳门',
    shortCity: '澳门',
    iso: 'MAC',
    lat: 22.2,
    lon: 113.54,
  },
  {
    primary: ['新加坡', '狮城', '🇸🇬', 'Singapore', 'SGP', 'SIN'],
    codes: ['SG'],
    city: '新加坡',
    shortCity: '新加坡',
    iso: 'SGP',
    lat: 1.35,
    lon: 103.82,
  },
  {
    primary: [
      '美国', '洛杉矶', '圣何塞', '硅谷', '纽约', '西雅图', '旧金山', '芝加哥', '达拉斯', '凤凰城', '波特兰', '阿什本', '迈阿密',
      '🇺🇸', 'United States', 'America', 'Los Angeles', 'San Jose', 'New York', 'Seattle', 'Silicon Valley', 'Dallas', 'Chicago',
      'Comcast', 'Verizon', 'LAX', 'SJC', 'SFO', 'SEA', 'NYC', 'JFK', 'ORD', 'DFW', 'IAD',
    ],
    codes: ['US', 'USA'],
    city: '美国 · 洛杉矶',
    shortCity: '洛杉矶',
    iso: 'USA',
    lat: 34.05,
    lon: -118.24,
  },
  {
    primary: ['加拿大', '温哥华', '多伦多', '蒙特利尔', '🇨🇦', 'Canada', 'Vancouver', 'Toronto', 'Montreal', 'YVR', 'YYZ'],
    codes: ['CA', 'CAN'],
    city: '加拿大 · 温哥华',
    shortCity: '温哥华',
    iso: 'CAN',
    lat: 49.28,
    lon: -123.12,
  },
  {
    primary: ['墨西哥', '🇲🇽', 'Mexico'],
    codes: ['MX', 'MEX'],
    city: '墨西哥 · 墨西哥城',
    shortCity: '墨西哥城',
    iso: 'MEX',
    lat: 19.43,
    lon: -99.13,
  },
  {
    primary: ['巴西', '圣保罗', '🇧🇷', 'Brazil', 'Sao Paulo'],
    codes: ['BR', 'BRA'],
    city: '巴西 · 圣保罗',
    shortCity: '圣保罗',
    iso: 'BRA',
    lat: -23.55,
    lon: -46.63,
  },
  {
    primary: ['英国', '伦敦', '曼彻斯特', '🇬🇧', 'United Kingdom', 'Britain', 'London', 'LHR'],
    codes: ['UK', 'GB', 'GBR'],
    city: '英国 · 伦敦',
    shortCity: '伦敦',
    iso: 'GBR',
    lat: 51.51,
    lon: -0.13,
  },
  {
    primary: ['德国', '法兰克福', '柏林', '慕尼黑', '🇩🇪', 'Germany', 'Frankfurt', 'Berlin', 'FRA'],
    codes: ['DE', 'DEU'],
    city: '德国 · 法兰克福',
    shortCity: '法兰克福',
    iso: 'DEU',
    lat: 50.11,
    lon: 8.68,
  },
  {
    primary: ['法国', '巴黎', '马赛', '🇫🇷', 'France', 'Paris', 'CDG'],
    codes: ['FR', 'FRA'],
    city: '法国 · 巴黎',
    shortCity: '巴黎',
    iso: 'FRA',
    lat: 48.86,
    lon: 2.35,
  },
  {
    primary: ['荷兰', '阿姆斯特丹', '🇳🇱', 'Netherlands', 'Amsterdam', 'AMS'],
    codes: ['NL', 'NLD'],
    city: '荷兰 · 阿姆斯特丹',
    shortCity: '阿姆斯特丹',
    iso: 'NLD',
    lat: 52.37,
    lon: 4.9,
  },
  {
    primary: ['瑞士', '苏黎世', '🇨🇭', 'Switzerland', 'Zurich'],
    codes: ['CH', 'CHE'],
    city: '瑞士 · 苏黎世',
    shortCity: '苏黎世',
    iso: 'CHE',
    lat: 47.37,
    lon: 8.54,
  },
  {
    primary: ['西班牙', '马德里', '🇪🇸', 'Spain', 'Madrid'],
    codes: ['ES', 'ESP'],
    city: '西班牙 · 马德里',
    shortCity: '马德里',
    iso: 'ESP',
    lat: 40.42,
    lon: -3.7,
  },
  {
    primary: ['意大利', '米兰', '罗马', '🇮🇹', 'Italy', 'Milan'],
    codes: ['IT', 'ITA'],
    city: '意大利 · 米兰',
    shortCity: '米兰',
    iso: 'ITA',
    lat: 45.46,
    lon: 9.19,
  },
  {
    primary: ['波兰', '华沙', '🇵🇱', 'Poland', 'Warsaw'],
    codes: ['PL', 'POL'],
    city: '波兰 · 华沙',
    shortCity: '华沙',
    iso: 'POL',
    lat: 52.23,
    lon: 21.01,
  },
  {
    primary: ['瑞典', '斯德哥尔摩', '🇸🇪', 'Sweden', 'Stockholm'],
    codes: ['SE', 'SWE'],
    city: '瑞典 · 斯德哥尔摩',
    shortCity: '斯德哥尔摩',
    iso: 'SWE',
    lat: 59.33,
    lon: 18.07,
  },
  {
    primary: ['乌克兰', '基辅', '🇺🇦', 'Ukraine', 'Kyiv'],
    codes: ['UA', 'UKR'],
    city: '乌克兰 · 基辅',
    shortCity: '基辅',
    iso: 'UKR',
    lat: 50.45,
    lon: 30.52,
  },
  {
    primary: ['俄罗斯', '莫斯科', '🇷🇺', 'Russia', 'Moscow'],
    codes: ['RU', 'RUS'],
    city: '俄罗斯 · 莫斯科',
    shortCity: '莫斯科',
    iso: 'RUS',
    lat: 55.75,
    lon: 37.62,
  },
  {
    primary: ['土耳其', '伊斯坦布尔', '🇹🇷', 'Turkey', 'Istanbul'],
    codes: ['TR', 'TUR'],
    city: '土耳其 · 伊斯坦布尔',
    shortCity: '伊斯坦布尔',
    iso: 'TUR',
    lat: 41.01,
    lon: 28.98,
  },
  {
    primary: ['以色列', '特拉维夫', '🇮🇱', 'Israel', 'Tel Aviv'],
    codes: ['IL', 'ISR'],
    city: '以色列 · 特拉维夫',
    shortCity: '特拉维夫',
    iso: 'ISR',
    lat: 32.09,
    lon: 34.78,
  },
  {
    primary: ['印度', '孟买', '班加罗尔', '🇮🇳', 'India', 'Mumbai'],
    codes: ['IND'],
    city: '印度 · 孟买',
    shortCity: '孟买',
    iso: 'IND',
    lat: 19.08,
    lon: 72.88,
  },
  {
    primary: ['越南', '胡志明', '河内', '🇻🇳', 'Vietnam', 'Hanoi'],
    codes: ['VN', 'VNM'],
    city: '越南 · 胡志明市',
    shortCity: '胡志明',
    iso: 'VNM',
    lat: 10.82,
    lon: 106.63,
  },
  {
    primary: ['泰国', '曼谷', '🇹🇭', 'Thailand', 'Bangkok'],
    codes: ['TH', 'THA'],
    city: '泰国 · 曼谷',
    shortCity: '曼谷',
    iso: 'THA',
    lat: 13.76,
    lon: 100.5,
  },
  {
    primary: ['马来西亚', '吉隆坡', '🇲🇾', 'Malaysia', 'Kuala Lumpur'],
    codes: ['MY', 'MYS'],
    city: '马来西亚 · 吉隆坡',
    shortCity: '吉隆坡',
    iso: 'MYS',
    lat: 3.14,
    lon: 101.69,
  },
  {
    primary: ['菲律宾', '马尼拉', '🇵🇭', 'Philippines', 'Manila'],
    codes: ['PH', 'PHL'],
    city: '菲律宾 · 马尼拉',
    shortCity: '马尼拉',
    iso: 'PHL',
    lat: 14.6,
    lon: 120.98,
  },
  {
    primary: ['印度尼西亚', '印尼', '雅加达', '🇮🇩', 'Indonesia', 'Jakarta'],
    codes: ['ID', 'IDN'],
    city: '印尼 · 雅加达',
    shortCity: '雅加达',
    iso: 'IDN',
    lat: -6.21,
    lon: 106.85,
  },
  {
    primary: ['澳洲', '澳大利亚', '悉尼', '墨尔本', '🇦🇺', 'Australia', 'Sydney', 'Melbourne', 'SYD'],
    codes: ['AU', 'AUS'],
    city: '澳大利亚 · 悉尼',
    shortCity: '悉尼',
    iso: 'AUS',
    lat: -33.87,
    lon: 151.21,
  },
  {
    primary: ['南非', '约翰内斯堡', '🇿🇦', 'South Africa', 'Johannesburg'],
    codes: ['ZA', 'ZAF'],
    city: '南非 · 约翰内斯堡',
    shortCity: '约翰内斯堡',
    iso: 'ZAF',
    lat: -26.2,
    lon: 28.05,
  },
]

function hasAsciiWordToken(upper: string, token: string): boolean {
  const re = new RegExp(`(?<![A-Z])${token}(?![A-Z])`)
  return re.test(upper)
}

function matchesPrimaryKeyword(nodeName: string, upper: string, kw: string): boolean {
  if (/^[A-Za-z]{2,4}$/.test(kw)) {
    return hasAsciiWordToken(upper, kw.toUpperCase())
  }
  return nodeName.includes(kw) || upper.includes(kw.toUpperCase())
}

export function inferNodeGeo(nodeName: string, _server?: string): NodeGeoInfo | null {
  const upper = nodeName.toUpperCase()
  if (upper === 'DIRECT' || upper === 'REJECT' || upper === 'REJECT-DROP' || upper === 'PASS') {
    return null
  }

  let relay: RelayHop | null = null
  if (nodeName.includes('沪港') || nodeName.includes('上海') || nodeName.includes('沪日')) {
    relay = SHANGHAI_RELAY
  } else if (nodeName.includes('深港') || nodeName.includes('深圳') || nodeName.includes('广港')) {
    relay = SHENZHEN_RELAY
  }

  const buildResult = (rule: GeoRule): NodeGeoInfo => ({
    city: rule.city,
    shortCity: rule.shortCity,
    iso: rule.iso,
    lat: rule.lat,
    lon: rule.lon,
    relay,
  })

  // Pass 1: High-confidence keywords (Chinese names, flag emojis, full English names, ISP/IATA tags)
  for (const rule of GEO_RULES) {
    if (rule.primary.some((kw) => matchesPrimaryKeyword(nodeName, upper, kw))) {
      return buildResult(rule)
    }
  }

  // Pass 2: Fallback ISO-2 / ISO-3 ASCII codes matched strictly on ASCII letter boundaries
  for (const rule of GEO_RULES) {
    if (rule.codes.some((code) => hasAsciiWordToken(upper, code))) {
      return buildResult(rule)
    }
  }

  return null
}

export function projectGeo(lon: number, lat: number): { x: number; y: number } {
  const clamped = Math.max(-85, Math.min(85, lat))
  const rad = (clamped * Math.PI) / 180
  const mercY = Math.log(Math.tan(Math.PI / 4 + rad / 2))
  const x = ((lon + 180) / 360) * WORLD_MAP_META.width
  const y = ((WORLD_MAP_META.yTop - mercY) / (WORLD_MAP_META.yTop - WORLD_MAP_META.yBot)) * WORLD_MAP_META.height
  return { x, y }
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371
  const toRad = (d: number) => (d * Math.PI) / 180
  const dLat = toRad(lat2 - lat1)
  const dLon = toRad(lon2 - lon1)
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(a))))
}

export function fmtCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S'
  const ew = lon >= 0 ? 'E' : 'W'
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`
}

export interface QuadCurveResult {
  d: string
  cx: number
  cy: number
  midX: number
  midY: number
  angle: number
  dist: number
}

export function evalQuadCurvePoint(
  p1: { x: number; y: number },
  cx: number,
  cy: number,
  p2: { x: number; y: number },
  t: number,
): { x: number; y: number } {
  const u = 1 - t
  return {
    x: u * u * p1.x + 2 * u * t * cx + t * t * p2.x,
    y: u * u * p1.y + 2 * u * t * cy + t * t * p2.y,
  }
}

export function computeQuadCurve(
  p1: { x: number; y: number },
  p2: { x: number; y: number },
  bendSign = 1,
  bendFactor = 0.22,
): QuadCurveResult {
  const dx = p2.x - p1.x
  const dy = p2.y - p1.y
  const dist = Math.hypot(dx, dy) || 1
  const mx = (p1.x + p2.x) * 0.5
  const my = (p1.y + p2.y) * 0.5
  let nx = -dy / dist
  let ny = dx / dist
  if (ny > 0) {
    nx = -nx
    ny = -ny
  }
  const h = Math.min(dist * bendFactor, 95) * bendSign
  const cx = mx + nx * h
  const cy = my + ny * h
  const midX = 0.25 * p1.x + 0.5 * cx + 0.25 * p2.x
  const midY = 0.25 * p1.y + 0.5 * cy + 0.25 * p2.y
  const angle = (Math.atan2(p2.y - p1.y, p2.x - p1.x) * 180) / Math.PI
  return {
    d: `M ${p1.x.toFixed(2)},${p1.y.toFixed(2)} Q ${cx.toFixed(2)},${cy.toFixed(2)} ${p2.x.toFixed(2)},${p2.y.toFixed(2)}`,
    cx,
    cy,
    midX,
    midY,
    angle,
    dist,
  }
}

export function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '0 B/s'
  if (bytesPerSec < 1024) return `${Math.round(bytesPerSec)} B/s`
  if (bytesPerSec < 1024 * 1024) return `${(bytesPerSec / 1024).toFixed(1)} KB/s`
  return `${(bytesPerSec / (1024 * 1024)).toFixed(2)} MB/s`
}
