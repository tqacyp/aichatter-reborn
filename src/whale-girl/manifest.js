// 造型清单解析（纯函数，零 DOM）。
//
// 造型 = 一套精灵素材（角色/皮肤）。清单驱动的切换意味着新增造型只改 manifest，
// 不改代码。支持两种输入形状：
//   1. 本项目格式：{ skins: { <id>: {...} }, default }
//   2. 源项目兼容格式：{ characters: { <id>: {...} }, default } 或顶层 { states: {...} }
// 每个造型必须提供 idle；walk/drag/joy 缺失时运行时回退到 idle（并告警）。
//
// 素材路径契约：<assetsUrl>characters/<sheetBase>/<sheet>，sheet 只能是文件名
// （禁止 /、\、..），sheetBase 受 SKIN_ID_RE 约束，避免把 manifest 当成路径注入面。

import { PLAYBACK_MODES, PLAYBACK_MIN_FRAMES, STATE_NAMES } from './logic.js'

/** 造型 id：进入 URL 路径，只允许小写字母/数字/连字符。 */
export const SKIN_ID_RE = /^[a-z0-9-]+$/
/** sheet 文件名：不允许路径分隔符（素材固定从造型目录取）。 */
export const SHEET_FILE_RE = /^[A-Za-z0-9._-]+$/
export const DEFAULT_SKIN_ID = 'whale-girl'
export const DEFAULT_SIZE = 110
export const MIN_SIZE = 48
export const MAX_SIZE = 240

/** 支持的运动配方（CSS 类 wg-motion-<name> 由 styles.js 提供）。 */
export const MOTION_NAMES = Object.freeze([
  'bob', 'wiggle', 'squash', 'shake', 'sigh', 'hop', 'tilt', 'float', 'wave',
])

/** 兼容源项目 manifest 的 motion 白名单直接复用 motion 名（同一个集合）。 */
const KNOWN_STATES = new Set(STATE_NAMES)

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

function clampSize(value) {
  return finite(value) ? clamp(Math.round(value), MIN_SIZE, MAX_SIZE) : DEFAULT_SIZE
}

function cleanString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 归一化单个状态动画配置；非法条目返回 null（调用方丢弃并告警）。
 * @param {unknown} raw
 * @param {string} label 用于告警的「造型/状态」标签
 * @param {string[]} warnings
 */
function normalizeStateConfig(raw, label, warnings) {
  if (raw === null || typeof raw !== 'object') {
    warnings.push(`${label}：配置不是对象，已忽略`)
    return null
  }
  const sheet = cleanString(raw.sheet)
  if (sheet === '' || sheet === '.' || sheet === '..' || !SHEET_FILE_RE.test(sheet)) {
    warnings.push(`${label}：sheet 文件名非法（只允许安全文件名），已忽略`)
    return null
  }
  const frames = finite(raw.frames) ? clamp(Math.round(raw.frames), 1, 64) : 1
  const fps = finite(raw.fps) ? clamp(raw.fps, 0.1, 60) : 5
  let playback = PLAYBACK_MODES.includes(raw.playback) ? raw.playback : 'loop'
  if (frames < PLAYBACK_MIN_FRAMES[playback]) {
    warnings.push(`${label}：playback=${playback} 至少需要 ${PLAYBACK_MIN_FRAMES[playback]} 帧，已回退 loop`)
    playback = 'loop'
  }
  const cfg = { sheet, frames, fps, playback }

  // motion 只允许配单帧状态（多帧由帧播放器驱动；源项目唯一例外是 error，未纳入本提取）。
  const motion = cleanString(raw.motion)
  if (motion !== '') {
    if (!MOTION_NAMES.includes(motion)) {
      warnings.push(`${label}：未知 motion "${motion}"，已忽略`)
    } else if (frames !== 1) {
      warnings.push(`${label}：motion 只允许配 frames=1，已忽略`)
    } else {
      cfg.motion = motion
    }
  }

  if (Array.isArray(raw.frameMs)) {
    const ok = raw.frameMs.length === frames
      && raw.frameMs.every((ms) => finite(ms) && ms > 0 && ms <= 60000)
    if (ok) cfg.frameMs = raw.frameMs.slice()
    else warnings.push(`${label}：frameMs 须为 ${frames} 个正数，已忽略`)
  }
  return cfg
}

/**
 * 归一化 manifest。
 * @param {unknown} raw 原始 JSON
 * @param {{ warnings?: string[] }} [options] 可注入告警接收数组（测试用）
 * @returns {{ skins: Record<string, object>, order: string[], defaultId: string, warnings: string[] }}
 */
export function normalizeManifest(raw, options = {}) {
  const warnings = options.warnings ?? []
  const model = { skins: {}, order: [], defaultId: DEFAULT_SKIN_ID, warnings }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    warnings.push('manifest 不是对象')
    return model
  }

  let source = raw.skins
  let legacy = false
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    source = raw.characters
    legacy = true
  }
  // 源项目旧格式：顶层 states 表示单角色 whale-girl。
  if ((source === null || typeof source !== 'object' || Array.isArray(source))
    && raw.states !== null && typeof raw.states === 'object') {
    source = { [DEFAULT_SKIN_ID]: { name: DEFAULT_SKIN_ID, states: raw.states } }
  }
  if (source === null || typeof source !== 'object' || Array.isArray(source)) {
    warnings.push('manifest 缺少 skins/characters/states')
    return model
  }

  for (const [rawId, rawSkin] of Object.entries(source)) {
    const id = cleanString(rawId)
    if (!SKIN_ID_RE.test(id)) {
      warnings.push(`造型 id "${rawId}" 非法（只允许 [a-z0-9-]），已忽略`)
      continue
    }
    if (rawSkin === null || typeof rawSkin !== 'object') {
      warnings.push(`造型 ${id} 不是对象，已忽略`)
      continue
    }
    const states = {}
    const rawStates = rawSkin.states !== null && typeof rawSkin.states === 'object' && !Array.isArray(rawSkin.states)
      ? rawSkin.states
      : {}
    for (const [stateName, rawCfg] of Object.entries(rawStates)) {
      // 源项目 manifest 含 15 状态；本提取只消费 4 个，其余静默忽略。
      if (!KNOWN_STATES.has(stateName)) continue
      const cfg = normalizeStateConfig(rawCfg, `造型 ${id} 状态 ${stateName}`, warnings)
      if (cfg !== null) states[stateName] = cfg
    }
    if (states.idle === undefined) {
      warnings.push(`造型 ${id} 缺少 idle 素材，已忽略`)
      continue
    }

    const meta = rawSkin.meta !== null && typeof rawSkin.meta === 'object' ? rawSkin.meta : {}
    const sheetBaseRaw = cleanString(rawSkin.sheetBase ?? meta.sheetBase) || id
    const sheetBase = SKIN_ID_RE.test(sheetBaseRaw) ? sheetBaseRaw : id
    if (sheetBase !== sheetBaseRaw) warnings.push(`造型 ${id} 的 sheetBase 非法，已回退 ${id}`)
    // filter 是 CSS 值：只接受无分号/花括号/URL 的短字符串，避免 manifest 成为样式注入面。
    const filterRaw = cleanString(rawSkin.filter ?? meta.filter)
    const filter = filterRaw !== '' && filterRaw.length <= 120 && !/[;{}<>]|url\s*\(/i.test(filterRaw)
      ? filterRaw
      : ''
    if (filterRaw !== '' && filter === '') warnings.push(`造型 ${id} 的 filter 非法，已忽略`)

    model.skins[id] = {
      id,
      name: cleanString(rawSkin.name) || id,
      credit: cleanString(rawSkin.credit),
      // 尺寸：本项目用 size，源项目用 meta.stageSize。
      size: clampSize(finite(rawSkin.size) ? rawSkin.size : meta.stageSize),
      // 过滤：允许为同一套素材做配色造型（演示变体即用此能力）。
      filter,
      sheetBase,
      states,
    }
    model.order.push(id)
  }

  if (model.order.length === 0) {
    warnings.push('manifest 中没有可用造型')
    return model
  }
  const preferred = cleanString(raw.default)
  model.defaultId = preferred !== '' && preferred in model.skins ? preferred : model.order[0]
  // 兼容标记仅用于文档/调试，不参与行为。
  model.legacy = legacy
  return model
}

/** 解析要展示的造型 id：优先传入值，非法/缺失回退默认。 */
export function resolveSkinId(model, preferred) {
  const id = cleanString(preferred)
  if (id !== '' && model !== null && model.skins !== null && id in model.skins) return id
  return model?.defaultId ?? DEFAULT_SKIN_ID
}

/** 造型列表（按 manifest 声明顺序）。 */
export function listSkins(model) {
  if (model === null || model === undefined) return []
  return (model.order ?? []).map((id) => {
    const skin = model.skins[id]
    return { id, name: skin.name, credit: skin.credit, size: skin.size }
  })
}

/** 下一个造型 id（单造型时原样返回）。 */
export function nextSkinId(model, current) {
  const order = model?.order ?? []
  if (order.length === 0) return DEFAULT_SKIN_ID
  if (order.length === 1) return order[0]
  const index = order.indexOf(current)
  return order[(index + 1) % order.length]
}

/**
 * 取状态动画配置；缺失时回退 idle（保证造型都能显示）。
 * @returns {{ cfg: object|null, fallback: boolean }}
 */
export function stateConfig(skin, stateName) {
  const states = skin?.states ?? {}
  if (states[stateName] !== undefined) return { cfg: states[stateName], fallback: false }
  if (states.idle !== undefined) return { cfg: states.idle, fallback: true }
  return { cfg: null, fallback: false }
}

/** 素材相对路径（相对 assetsUrl）。 */
export function sheetRelPath(skin, cfg) {
  return `characters/${skin.sheetBase}/${cfg.sheet}`
}

/** 拼接 assetsUrl 与相对路径，容忍缺尾斜杠/多斜杠。 */
export function joinAssetUrl(assetsUrl, relPath) {
  const base = typeof assetsUrl === 'string' && assetsUrl !== '' ? assetsUrl : './assets/'
  return `${base.replace(/\/+$/, '')}/${String(relPath).replace(/^\/+/, '')}`
}
