// 纯逻辑层：状态选择 / 帧推进 / 随机节奏（零 DOM，可脱离浏览器单测）。
// 本文件只做决策，不碰 DOM、计时器；pet.js 是薄执行层。
//
// 从 whale-girl（vlln/whale-girl，MIT）的 client/logic.mjs 提取，只保留三个功能
// 所需的状态：idle（待机眨眼）、walk（游走）、drag（拖拽）、joy（点击回应）。
// 喂食/玩耍、成长、会话感知、睡眠/工作等状态及其决策函数已移除。

/** 状态名权威集合（素材清单只认这四个状态）。 */
export const STATE_NAMES = Object.freeze(['idle', 'walk', 'drag', 'joy'])

/** 帧播放模式：与源项目 manifest 语义一致（loop/pingpong/once/blink）。 */
export const PLAYBACK_MODES = Object.freeze(['loop', 'pingpong', 'once', 'blink'])

/** 各播放模式的最低帧数（manifest 归一化时校验）。 */
export const PLAYBACK_MIN_FRAMES = Object.freeze({
  loop: 1,
  pingpong: 2,
  once: 1,
  blink: 2,
})

/** 主循环检查间隔（ms）。100ms 对 2~6fps 的素材足够，空闲页也几乎不耗 CPU。 */
export const TICK_MS = 100
/** 点击回应持续时间（joy 状态）。 */
export const JOY_MS = 1400
/** 拖拽放下后的 idle 缓冲，避免松手瞬间切回 walk 的生硬感。 */
export const DRAG_RELEASE_MS = 500
/** 指针位移超过该阈值判为拖拽，否则视为点击。 */
export const DRAG_THRESHOLD_PX = 6

/** idle 随机眨眼间隔（ms）。 */
export const BLINK_MIN_INTERVAL_MS = 3000
export const BLINK_MAX_INTERVAL_MS = 9000
/** idle 随机转身间隔（ms）。 */
export const FACING_MIN_INTERVAL_MS = 10000
export const FACING_MAX_INTERVAL_MS = 25000
/** 游走默认节奏（可被 options.walk 覆盖）。 */
export const WALK_DEFAULTS = Object.freeze({
  enabled: true,
  minWaitMs: 18000,
  maxWaitMs: 40000,
  minMs: 3000,
  maxMs: 6000,
  speedPxPerSec: 45,
})

/**
 * 状态优先级表（行序即优先级，首个命中即返回）。
 * 语义：拖拽 > 点击回应 > 放下缓冲 > 游走 > 待机。
 */
export const STATE_TABLE = Object.freeze([
  { state: 'drag', when: (c) => c.dragging },
  { state: 'joy', when: (c) => c.now < c.joyUntil },
  { state: 'idle', when: (c) => c.dragReleaseUntil > c.now },
  { state: 'walk', when: (c) => c.walking },
  { state: 'idle', when: () => true },
])

/**
 * 选择当前应播放的动画状态。
 * @param {object} input
 * @param {boolean} [input.dragging] 是否正在拖拽
 * @param {boolean} [input.walking] 是否正在游走
 * @param {number} [input.joyUntil] 点击回应截止时刻
 * @param {number} [input.dragReleaseUntil] 放下缓冲截止时刻
 * @param {number} [input.now] 当前时刻（测试显式传入）
 * @returns {string} 状态名
 */
export function pickState(input = {}) {
  const ctx = {
    dragging: input.dragging === true,
    walking: input.walking === true,
    now: Number.isFinite(input.now) ? input.now : Date.now(),
    joyUntil: Number.isFinite(input.joyUntil) ? input.joyUntil : 0,
    dragReleaseUntil: Number.isFinite(input.dragReleaseUntil) ? input.dragReleaseUntil : 0,
  }
  for (const row of STATE_TABLE) {
    if (row.when(ctx)) return row.state
  }
  return 'idle'
}

/**
 * 下一次眨眼时刻。
 * @param {{ now: number, random?: () => number }} input
 */
export function nextBlinkAt({ now, random = Math.random }) {
  return now + BLINK_MIN_INTERVAL_MS + random() * (BLINK_MAX_INTERVAL_MS - BLINK_MIN_INTERVAL_MS)
}

/**
 * 下一次随机转身时刻。
 * @param {{ now: number, random?: () => number }} input
 */
export function nextFacingAt({ now, random = Math.random }) {
  return now + FACING_MIN_INTERVAL_MS + random() * (FACING_MAX_INTERVAL_MS - FACING_MIN_INTERVAL_MS)
}

/**
 * 拖拽方向 → 朝向。素材统一朝左基准：向右拖（deltaX > 0）镜像朝右（flip=-1）。
 * 纯纵向拖拽保留当前朝向。
 * @param {number} deltaX
 * @param {number} currentFlip 1 或 -1
 * @returns {number} 新的 flip
 */
export function facingFromDrag(deltaX, currentFlip) {
  if (!Number.isFinite(deltaX) || deltaX === 0) return currentFlip
  return deltaX < 0 ? 1 : -1
}

/**
 * 下一次自动游走的等待时长。
 * @param {{ walk?: object, random?: () => number }} input
 */
export function nextWanderDelay({ walk = WALK_DEFAULTS, random = Math.random } = {}) {
  const min = Math.max(0, Number(walk.minWaitMs) || 0)
  const max = Math.max(min, Number(walk.maxWaitMs) || 0)
  return min + random() * (max - min)
}

/**
 * 单次游走持续时长。
 * @param {{ walk?: object, random?: () => number }} input
 */
export function nextWalkDuration({ walk = WALK_DEFAULTS, random = Math.random } = {}) {
  const min = Math.max(0, Number(walk.minMs) || 0)
  const max = Math.max(min, Number(walk.maxMs) || 0)
  return min + random() * (max - min)
}

/**
 * 帧推进（纯函数）。播放模式语义与源项目一致：
 * - loop：正向循环；
 * - pingpong：往返；
 * - once：播完保持末帧；
 * - blink：常态帧 0 静止，active=true 时走一次 0→…→N-1→0。
 * @param {object} input
 * @param {number} input.frame 当前帧
 * @param {number} input.direction 当前方向（1/-1）
 * @param {number} input.frames 总帧数（>=1）
 * @param {string} input.playback 播放模式
 * @param {boolean} [input.active] blink 是否正在播放动作
 * @returns {{ frame: number, direction: number, active: boolean, done: boolean }}
 */
export function nextFrame({ frame, direction = 1, frames, playback = 'loop', active = false }) {
  const total = Math.max(1, Math.floor(Number(frames) || 1))
  const current = Math.min(Math.max(0, Math.floor(Number(frame) || 0)), total - 1)
  const dir = direction === -1 ? -1 : 1

  if (playback === 'blink') {
    if (!active) return { frame: 0, direction: 1, active: false, done: false }
    const next = current + 1
    if (next >= total) return { frame: 0, direction: 1, active: false, done: true }
    return { frame: next, direction: 1, active: true, done: false }
  }

  if (playback === 'pingpong') {
    let next = current + dir
    let nextDir = dir
    if (next >= total - 1 || next <= 0) nextDir = -dir
    next = Math.min(Math.max(next, 0), total - 1)
    return { frame: next, direction: nextDir, active: false, done: false }
  }

  if (playback === 'once') {
    const next = Math.min(current + 1, total - 1)
    return { frame: next, direction: 1, active: false, done: next === total - 1 }
  }

  return { frame: (current + 1) % total, direction: 1, active: false, done: false }
}

/** 状态名是否在权威集合内。 */
export function isKnownState(name) {
  return STATE_NAMES.includes(name)
}
