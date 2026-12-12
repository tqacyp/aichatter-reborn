// 宠物运行时：DOM 渲染 + 三个功能的行为编排。
//
// 三个功能（其余源项目能力已删除）：
//   1. 移动——指针拖拽 + 周期性自动游走（沿视口底部/当前高度散步）；
//   2. 切换造型——manifest 驱动的多套皮肤，菜单切换、持久化、原子预加载；
//   3. 鼠标交互——点击摸摸（joy 动作 + 爱心 + 气泡）；右键/Shift+F10 打开造型菜单。
//
// 设计约束：
// - 框架无关：只依赖 DOM/Browser API，可在 Vite（aichatter-reborn）、原生页面或任意打包器中使用；
// - 失败不冒泡：manifest/素材失败只走 onError + 占位提示，绝不抛到宿主页面；
// - 单实例：重复创建会替换上一个实例（HMR 友好），destroy() 清理全部计时器/监听器/DOM。

import {
  DRAG_RELEASE_MS,
  DRAG_THRESHOLD_PX,
  JOY_MS,
  TICK_MS,
  WALK_DEFAULTS,
  facingFromDrag,
  nextBlinkAt,
  nextFacingAt,
  nextFrame,
  nextWalkDuration,
  nextWanderDelay,
  pickState,
} from './logic.js'
import {
  DEFAULT_SIZE,
  MAX_SIZE,
  MIN_SIZE,
  joinAssetUrl,
  listSkins,
  nextSkinId,
  normalizeManifest,
  resolveSkinId,
  sheetRelPath,
  stateConfig,
} from './manifest.js'
import {
  clamp,
  clampPosition,
  contentBoxFromAlpha,
  hitRectFromBox,
  mirrorBoxX,
  planOverlay,
} from './geometry.js'
import { createStore } from './storage.js'
import { STYLE_MARKER, WHALE_GIRL_CSS } from './styles.js'

const LOG = '[whale-girl]'
const DEFAULT_LINES = Object.freeze(['呼哇～', '再摸摸～', '好舒服……', '嘿嘿～', '今天也一起加油！'])
const DEFAULT_ASSETS_URL = (() => {
  try { return new URL('../assets/', import.meta.url).href } catch { return './assets/' }
})()

/** 默认选项（完整清单与语义见 README API 表）。 */
export const DEFAULTS = Object.freeze({
  mount: null,
  assetsUrl: DEFAULT_ASSETS_URL,
  manifest: null,
  manifestUrl: null,
  skin: null,
  size: null,
  opacity: 1,
  zIndex: 2147483000,
  inset: Object.freeze({ right: 16, bottom: 16 }),
  walk: WALK_DEFAULTS,
  joyMs: JOY_MS,
  bubbleMs: 2200,
  lines: DEFAULT_LINES,
  storage: undefined,
  storageKey: 'whale-girl',
  injectStyles: true,
  replaceExisting: true,
  onSkinChange: null,
  onInteract: null,
  onError: null,
})

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

function clampSize(size) {
  return Math.round(clamp(isFiniteNumber(size) ? size : DEFAULT_SIZE, MIN_SIZE, MAX_SIZE))
}

function viewportSize() {
  return { w: window.innerWidth || 0, h: window.innerHeight || 0 }
}

function prefersReducedMotion() {
  try {
    return typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function normalizePrefix(prefix) {
  return typeof prefix === 'string' && prefix.trim() !== '' ? prefix.trim() : DEFAULTS.storageKey
}

function normalizeOptions(raw = {}) {
  const walkSource = raw.walk !== null && typeof raw.walk === 'object' ? raw.walk : {}
  const walk = {
    enabled: walkSource.enabled !== false,
    minWaitMs: clamp(isFiniteNumber(walkSource.minWaitMs) ? walkSource.minWaitMs : WALK_DEFAULTS.minWaitMs, 1000, 300000),
    maxWaitMs: clamp(isFiniteNumber(walkSource.maxWaitMs) ? walkSource.maxWaitMs : WALK_DEFAULTS.maxWaitMs, 1000, 300000),
    minMs: clamp(isFiniteNumber(walkSource.minMs) ? walkSource.minMs : WALK_DEFAULTS.minMs, 200, 60000),
    maxMs: clamp(isFiniteNumber(walkSource.maxMs) ? walkSource.maxMs : WALK_DEFAULTS.maxMs, 200, 60000),
    speedPxPerSec: clamp(isFiniteNumber(walkSource.speedPxPerSec) ? walkSource.speedPxPerSec : WALK_DEFAULTS.speedPxPerSec, 10, 300),
  }
  if (walk.minWaitMs > walk.maxWaitMs) [walk.minWaitMs, walk.maxWaitMs] = [walk.maxWaitMs, walk.minWaitMs]
  if (walk.minMs > walk.maxMs) [walk.minMs, walk.maxMs] = [walk.maxMs, walk.minMs]

  const inset = raw.inset !== null && typeof raw.inset === 'object' ? raw.inset : {}
  const lines = Array.isArray(raw.lines)
    ? raw.lines.filter((line) => typeof line === 'string' && line.trim() !== '').slice(0, 30)
    : DEFAULT_LINES.slice()

  return {
    mount: raw.mount ?? null,
    assetsUrl: typeof raw.assetsUrl === 'string' && raw.assetsUrl !== '' ? raw.assetsUrl : DEFAULT_ASSETS_URL,
    manifest: raw.manifest ?? null,
    manifestUrl: typeof raw.manifestUrl === 'string' && raw.manifestUrl !== '' ? raw.manifestUrl : null,
    skin: typeof raw.skin === 'string' && raw.skin !== '' ? raw.skin : null,
    size: isFiniteNumber(raw.size) ? clampSize(raw.size) : null,
    opacity: clamp(isFiniteNumber(raw.opacity) ? raw.opacity : DEFAULTS.opacity, 0.2, 1),
    zIndex: isFiniteNumber(raw.zIndex) ? raw.zIndex : DEFAULTS.zIndex,
    inset: {
      right: isFiniteNumber(inset.right) ? inset.right : DEFAULTS.inset.right,
      bottom: isFiniteNumber(inset.bottom) ? inset.bottom : DEFAULTS.inset.bottom,
    },
    walk,
    joyMs: clamp(isFiniteNumber(raw.joyMs) ? raw.joyMs : DEFAULTS.joyMs, 300, 10000),
    bubbleMs: clamp(isFiniteNumber(raw.bubbleMs) ? raw.bubbleMs : DEFAULTS.bubbleMs, 500, 10000),
    lines,
    storage: raw.storage === false ? false : raw.storage,
    storageKey: normalizePrefix(raw.storageKey),
    injectStyles: raw.injectStyles !== false,
    replaceExisting: raw.replaceExisting !== false,
    onSkinChange: typeof raw.onSkinChange === 'function' ? raw.onSkinChange : null,
    onInteract: typeof raw.onInteract === 'function' ? raw.onInteract : null,
    onError: typeof raw.onError === 'function' ? raw.onError : null,
  }
}

function acquireStyles() {
  if (typeof document === 'undefined') return null
  let element = document.querySelector(`style[${STYLE_MARKER}]`)
  if (element === null) {
    element = document.createElement('style')
    element.setAttribute(STYLE_MARKER, '')
    element.textContent = WHALE_GIRL_CSS
    document.head.append(element)
  }
  element.__wgRefs = (Number.isInteger(element.__wgRefs) ? element.__wgRefs : 0) + 1
  return element
}

function releaseStyles(element) {
  if (element === null || element === undefined) return
  const next = Math.max(0, (Number.isInteger(element.__wgRefs) ? element.__wgRefs : 1) - 1)
  element.__wgRefs = next
  if (next === 0) element.remove()
}

function loadImage(url) {
  return new Promise((resolve) => {
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = url
  })
}

export class WhaleGirlPet {
  #options
  #store

  #host = null
  #stage = null
  #sprite = null
  #placeholder = null
  #effects = null
  #hitarea = null
  #menu = null
  #styleElement = null

  #model = null
  #skin = null
  #size = DEFAULT_SIZE
  #flip = 1
  #animState = null
  #frame = 0
  #frameDirection = 1
  #lastFrameAt = 0
  #blinkAt = 0
  #blinkActive = false
  #facingAt = 0
  #showingSprite = false

  #joyUntil = 0
  #dragReleaseUntil = 0
  #walking = false
  #walkRaf = null
  #walkTimer = null
  #ticker = null

  #pressed = false
  #moved = false
  #dragging = false
  #startX = 0
  #startY = 0
  #grabX = 0
  #grabY = 0
  #lastPointerX = 0
  #pointerId = null

  #switching = false
  #menuOpen = false
  #bubble = null
  #bubbleTimer = null

  #sheets = new Map()
  #sheetData = new Map()
  #boxes = new Map()
  #failedSheets = new Set()
  #warnedStates = new Set()
  #timeouts = new Set()
  #listeners = []
  #fadeTimer = null
  #destroyed = false

  /** @type {Promise<boolean>} 初始化是否成功（manifest 加载 + idle 素材可用）。 */
  ready

  constructor(options = {}) {
    this.#options = normalizeOptions(options)
    this.#store = createStore({ storage: this.#options.storage, prefix: this.#options.storageKey })

    // SSR / 非浏览器环境：不抛错，只给出明确警告（宿主可按 ready=false 处理）。
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      console.warn(`${LOG} 当前环境没有 DOM，跳过挂载`)
      this.#destroyed = true
      this.ready = Promise.resolve(false)
      return
    }

    this.ready = this.#boot()
  }

  // ---- 公共 API ----

  /** 当前动画状态：idle | walk | drag | joy。 */
  getState() {
    return this.#animState ?? 'idle'
  }

  /** 当前造型 id。 */
  getSkinId() {
    return this.#skin?.id ?? null
  }

  /** 当前造型显示名。 */
  getSkinName() {
    return this.#skin?.name ?? null
  }

  /** 造型列表（含 id/name/credit/size）。 */
  getSkins() {
    return listSkins(this.#model)
  }

  /** 角色盒尺寸（px）。 */
  getSize() {
    return this.#size
  }

  /** 当前视口坐标矩形（调试/测试/宿主定位用）。 */
  getPosition() {
    if (this.#host === null) return { x: 0, y: 0, width: 0, height: 0 }
    const rect = this.#host.getBoundingClientRect()
    return { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
  }

  /** 被挂载的宿主元素（可用于自定义主题/宿主定位）。 */
  getElement() {
    return this.#host
  }

  isMounted() {
    return !this.#destroyed && this.#host !== null && this.#host.isConnected
  }

  /** 切换造型（异步：预加载目标素材后原子替换）。未变化/非法 id 返回 false。 */
  async switchSkin(id) {
    if (this.#destroyed || this.#model === null) return false
    const target = this.#model.skins[id]
    if (target === undefined) {
      this.#reportError('skin', `未知造型：${String(id)}`)
      return false
    }
    if (this.#skin?.id === id) return true
    if (this.#switching) return false

    this.#switching = true
    this.#host?.setAttribute('data-wg-switching', '')
    this.#fadeOut()
    try {
      const states = Object.entries(target.states)
      const loaded = await Promise.all(states.map(async ([name, cfg]) => {
        const entry = await this.#loadSheet(target, cfg)
        return [name, entry]
      }))
      if (this.#destroyed) return false
      const idleEntry = loaded.find(([name]) => name === 'idle')?.[1] ?? null
      if (idleEntry === null) throw new Error('idle 素材加载失败')

      this.#skin = target
      this.#animState = 'idle'
      this.#resetPlayback()
      this.#showingSprite = false
      this.#applySize(true)
      this.#syncLabels()
      this.#renderState()
      this.#updateState()
      this.#store.write('skin', id)
      this.#renderMenu()
      if (this.#menuOpen) this.#positionMenu()
      if (this.#bubble !== null) this.#positionBubble()
      try {
        this.#options.onSkinChange?.({ id: target.id, name: target.name, credit: target.credit })
      } catch (error) {
        console.warn(`${LOG} onSkinChange 回调抛错：`, error)
      }
      return true
    } catch (error) {
      this.#reportError('skin', `切换造型失败：${id}`, error)
      return false
    } finally {
      this.#switching = false
      this.#host?.removeAttribute('data-wg-switching')
      this.#restoreOpacity()
    }
  }

  /** 循环切换到下一个造型。 */
  async nextSkin() {
    if (this.#model === null) return false
    return this.switchSkin(nextSkinId(this.#model, this.#skin?.id))
  }

  /** 主动触发一次点击回应（joy + 爱心 + 可选气泡）。 */
  react(input = {}) {
    if (this.#destroyed || this.#model === null || this.#skin === null || this.#switching) return
    const now = Date.now()
    this.#stopWalk(false)
    this.#dragReleaseUntil = 0
    this.#joyUntil = now + this.#options.joyMs
    this.#updateState(now)
    this.#spawnHearts()

    let text = null
    if (typeof input?.text === 'string' && input.text.trim() !== '') text = input.text
    else if (this.#options.lines.length > 0) text = this.#options.lines[Math.floor(Math.random() * this.#options.lines.length)]
    if (text !== null) this.#showBubble(text)

    try {
      this.#options.onInteract?.({ skinId: this.#skin.id })
    } catch (error) {
      console.warn(`${LOG} onInteract 回调抛错：`, error)
    }
    this.#scheduleWander()
  }

  /** 说一句话（气泡，不改变动画状态）。 */
  say(text) {
    if (typeof text !== 'string' || text.trim() === '') return
    this.#showBubble(text)
  }

  /** 立即开始一次游走（忽略 walk.enabled 开关；用于演示/宿主事件联动）。 */
  walkNow() {
    if (this.#destroyed || this.#model === null || this.#dragging || this.#menuOpen) return false
    this.#joyUntil = 0
    this.#dragReleaseUntil = 0
    this.#stopWalk(false)
    return this.#wander(true)
  }

  /** 开关自动游走。 */
  setWalkEnabled(enabled) {
    this.#options.walk.enabled = enabled !== false
    if (this.#options.walk.enabled) this.#scheduleWander()
    else this.#stopWalk(false)
    return this
  }

  /** 运行时改尺寸（仍受 48–240 限制）。 */
  setSize(size) {
    if (!isFiniteNumber(size)) return this
    this.#options.size = clampSize(size)
    this.#applySize(true)
    this.#applyFacing()
    if (this.#menuOpen) this.#positionMenu()
    if (this.#bubble !== null) this.#positionBubble()
    return this
  }

  /** 运行时改透明度（0.2–1）。 */
  setOpacity(opacity) {
    if (!isFiniteNumber(opacity)) return this
    this.#options.opacity = clamp(opacity, 0.2, 1)
    this.#host?.style.setProperty('--wg-opacity', String(this.#options.opacity))
    return this
  }

  /** 卸载：清计时器/监听器/DOM。幂等。 */
  destroy() {
    if (this.#destroyed) return
    this.#destroyed = true
    this.#stopTicker()
    this.#walking = false
    if (this.#walkRaf !== null) {
      cancelAnimationFrame(this.#walkRaf)
      this.#walkRaf = null
    }
    if (this.#walkTimer !== null) {
      clearTimeout(this.#walkTimer)
      this.#walkTimer = null
    }
    this.#clearBubble()
    for (const id of this.#timeouts) clearTimeout(id)
    this.#timeouts.clear()
    if (this.#pointerId !== null) {
      try { this.#hitarea?.releasePointerCapture(this.#pointerId) } catch { /* ignore */ }
      this.#pointerId = null
    }
    for (const [target, type, handler, opts] of this.#listeners) {
      try { target.removeEventListener(type, handler, opts) } catch { /* ignore */ }
    }
    this.#listeners = []
    if (this.#host !== null) {
      this.#host.__whaleGirlDestroy = null
      this.#host.remove()
      this.#host = null
    }
    if (this.#styleElement !== null) {
      releaseStyles(this.#styleElement)
      this.#styleElement = null
    }
    this.#stage = null
    this.#sprite = null
    this.#placeholder = null
    this.#effects = null
    this.#hitarea = null
    this.#menu = null
  }

  // ---- 启动 / DOM ----

  async #boot() {
    try {
      this.#mount()
      const model = await this.#fetchModel()
      if (this.#destroyed) return false
      if (model.order.length === 0) {
        throw new Error(`manifest 中没有可用造型${model.warnings.length > 0 ? `：${model.warnings.join('；')}` : ''}`)
      }
      this.#model = model
      for (const warning of model.warnings) console.warn(`${LOG} ${warning}`)

      const saved = this.#store.read('skin', null)
      const skinId = resolveSkinId(model, this.#options.skin ?? saved)
      const idleOk = await this.#applyInitialSkin(skinId)
      if (this.#destroyed) return false

      this.#restorePosition()
      this.#renderMenu()
      this.#host.style.display = ''
      this.#startTicker()
      this.#updateState()
      this.#scheduleWander()
      return idleOk
    } catch (error) {
      this.#reportError('boot', '宠物初始化失败', error)
      if (this.#host !== null) this.#host.style.display = 'none'
      return false
    }
  }

  async #fetchModel() {
    if (this.#options.manifest !== null) return normalizeManifest(this.#options.manifest)
    const url = this.#options.manifestUrl ?? joinAssetUrl(this.#options.assetsUrl, 'manifest.json')
    let lastError = null
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(url, { cache: 'no-store' })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        return normalizeManifest(await response.json())
      } catch (error) {
        lastError = error
        if (attempt < 2) await delay(400 * (attempt + 1))
      }
    }
    throw lastError ?? new Error('manifest 加载失败')
  }

  #mount() {
    if (typeof document === 'undefined') throw new Error('没有 document')
    const existing = document.querySelector('[data-wg-pet]')
    if (existing !== null && this.#options.replaceExisting) {
      if (typeof existing.__whaleGirlDestroy === 'function') existing.__whaleGirlDestroy()
      else existing.remove()
    }

    if (this.#options.injectStyles) this.#styleElement = acquireStyles()

    let mountTarget = this.#options.mount
    if (typeof mountTarget === 'string') mountTarget = document.querySelector(mountTarget)
    if (mountTarget === null || mountTarget === undefined) mountTarget = document.body
    if (mountTarget === null || mountTarget === undefined) throw new Error('mount 容器不存在')

    const host = document.createElement('div')
    host.setAttribute('data-wg-pet', '')
    host.setAttribute('data-wg-empty', 'loading')
    host.setAttribute('role', 'group')
    host.setAttribute('aria-label', '桌面宠物')
    host.style.cssText = [
      'position:fixed',
      `right:${this.#options.inset.right}px`,
      `bottom:${this.#options.inset.bottom}px`,
      `z-index:${this.#options.zIndex}`,
      'width:var(--wg-size, 110px)',
      'height:var(--wg-size, 110px)',
      'box-sizing:border-box',
      'user-select:none',
      '-webkit-user-select:none',
      'touch-action:none',
      'opacity:var(--wg-opacity, 1)',
      // 透明区域不挡页面点击；可交互区域交给 .wg-hitarea / 按钮 / 菜单。
      'pointer-events:none',
      'display:none',
    ].join(';')
    host.style.setProperty('--wg-size', `${this.#options.size ?? DEFAULT_SIZE}px`)
    host.style.setProperty('--wg-opacity', String(this.#options.opacity))

    const stage = document.createElement('div')
    stage.className = 'wg-stage'
    stage.setAttribute('role', 'button')
    stage.setAttribute('tabindex', '0')
    stage.setAttribute('aria-label', '摸摸宠物')
    stage.setAttribute('aria-keyshortcuts', 'Shift+F10')
    stage.style.cssText = 'position:relative;display:grid;place-items:center;width:100%;height:100%;pointer-events:none;'

    const sprite = document.createElement('div')
    sprite.className = 'wg-sprite'
    sprite.style.cssText = 'position:absolute;left:50%;top:50%;display:none;pointer-events:none;'

    const placeholder = document.createElement('div')
    placeholder.className = 'wg-placeholder'
    placeholder.setAttribute('aria-hidden', 'true')
    placeholder.textContent = '…'
    placeholder.style.cssText = 'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);pointer-events:none;'
    stage.append(sprite, placeholder)

    const effects = document.createElement('div')
    effects.className = 'wg-effects'
    effects.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none;z-index:2;'

    const hitarea = document.createElement('div')
    hitarea.className = 'wg-hitarea'
    hitarea.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;z-index:3;cursor:grab;touch-action:none;pointer-events:auto;'

    const menu = document.createElement('div')
    menu.className = 'wg-menu'
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', '切换造型')
    menu.style.cssText = 'position:absolute;z-index:8;display:none;pointer-events:auto;'

    host.append(effects, stage, hitarea, menu)
    host.__whaleGirlDestroy = () => this.destroy()
    mountTarget.append(host)

    this.#host = host
    this.#stage = stage
    this.#sprite = sprite
    this.#placeholder = placeholder
    this.#effects = effects
    this.#hitarea = hitarea
    this.#menu = menu

    this.#bindEvents()
  }

  #bindEvents() {
    this.#listen(this.#hitarea, 'pointerdown', this.#onPointerDown)
    this.#listen(this.#hitarea, 'pointermove', this.#onPointerMove)
    this.#listen(this.#hitarea, 'pointerup', this.#onPointerUp)
    this.#listen(this.#hitarea, 'pointercancel', this.#onPointerCancel)
    this.#listen(this.#hitarea, 'lostpointercapture', this.#onLostCapture)
    this.#listen(this.#host, 'contextmenu', this.#onContextMenu)
    this.#listen(this.#stage, 'keydown', this.#onStageKeyDown)
    this.#listen(this.#menu, 'click', this.#onMenuClick)
    this.#listen(this.#menu, 'keydown', this.#onMenuKeyDown)
    this.#listen(this.#host, 'focusout', this.#onHostFocusOut)
    this.#listen(document, 'pointerdown', this.#onDocumentPointerDown)
    this.#listen(document, 'keydown', this.#onDocumentKeyDown)
    this.#listen(document, 'visibilitychange', this.#onVisibilityChange)
    this.#listen(window, 'resize', this.#onResize)
  }

  #listen(target, type, handler, options) {
    if (target === null || target === undefined) return
    target.addEventListener(type, handler, options)
    this.#listeners.push([target, type, handler, options])
  }

  // ---- 造型 / 尺寸 ----

  async #applyInitialSkin(id) {
    const skin = this.#model.skins[id] ?? this.#model.skins[this.#model.defaultId]
    this.#skin = skin
    this.#applySize(false)
    this.#syncLabels()
    this.#animState = 'idle'
    this.#resetPlayback()

    const idleEntry = await this.#loadSheet(skin, skin.states.idle)
    if (this.#destroyed) return false
    for (const [name, cfg] of Object.entries(skin.states)) {
      if (name !== 'idle') void this.#loadSheet(skin, cfg)
    }
    if (idleEntry === null) {
      this.#reportError('assets', `造型 ${skin.id} 的 idle 素材加载失败`)
      this.#showPlaceholder('error')
      return false
    }
    this.#renderState()
    return true
  }

  #applySize(clampCurrent) {
    const preferred = this.#options.size ?? this.#skin?.size ?? DEFAULT_SIZE
    this.#size = clampSize(preferred)
    this.#host?.style.setProperty('--wg-size', `${this.#size}px`)
    if (clampCurrent) this.#clampCurrentPosition()
    this.#applyHitArea()
  }

  #syncLabels() {
    if (this.#host === null || this.#skin === null) return
    this.#host.setAttribute('data-wg-skin', this.#skin.id)
    this.#host.setAttribute('aria-label', `桌面宠物：${this.#skin.name}`)
    this.#stage?.setAttribute('aria-label', `摸摸${this.#skin.name}`)
  }

  // ---- 素材加载 ----

  #sheetKey(skin, cfg) {
    return `${skin.sheetBase}/${cfg.sheet}`
  }

  #boxKey(skin, cfg) {
    return `${this.#sheetKey(skin, cfg)}#${cfg.frames}`
  }

  /**
   * 加载一张 sheet 并分析内容 bbox。失败缓存为空（下次切换造型会重试），
   * 并发调用共享同一个 Promise。
   */
  #loadSheet(skin, cfg) {
    const key = this.#sheetKey(skin, cfg)
    const cached = this.#sheets.get(key)
    if (cached !== undefined) return cached

    const src = joinAssetUrl(this.#options.assetsUrl, sheetRelPath(skin, cfg))
    const promise = (async () => {
      let image = null
      for (let attempt = 0; attempt < 3; attempt++) {
        image = await loadImage(src)
        if (image !== null) break
        if (attempt < 2) await delay(250 * (attempt + 1))
      }
      if (image === null) {
        this.#failedSheets.add(key)
        this.#reportError('assets', `素材加载失败：${src}`)
        return null
      }
      const box = this.#analyzeSheet(image, cfg.frames)
      if (box !== null) this.#boxes.set(this.#boxKey(skin, cfg), box)
      const entry = { img: image, url: src, w: image.naturalWidth, h: image.naturalHeight }
      this.#sheetData.set(key, entry)
      this.#failedSheets.delete(key)
      return entry
    })()

    this.#sheets.set(key, promise)
    promise.then((entry) => {
      // 失败不永久缓存：切回该造型/重试时可以重新拉取。
      if (entry === null) this.#sheets.delete(key)
    })
    return promise
  }

  #analyzeSheet(image, frames) {
    try {
      const frameWidth = Math.max(1, Math.floor(image.naturalWidth / Math.max(1, frames)))
      const height = image.naturalHeight
      const canvas = document.createElement('canvas')
      canvas.width = frameWidth
      canvas.height = height
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (context === null) return null
      // 只分析首帧：多帧 sheet 若扫整张会把后续帧的内容跨度算进 bbox。
      context.drawImage(image, 0, 0, frameWidth, height, 0, 0, frameWidth, height)
      const data = context.getImageData(0, 0, frameWidth, height).data
      return contentBoxFromAlpha(data, frameWidth, height)
    } catch {
      // 跨域未开 CORS 时 canvas 被污染：放弃精确 bbox，热区回退整图。
      return null
    }
  }

  // ---- 渲染 ----

  #resetPlayback() {
    this.#frame = 0
    this.#frameDirection = 1
    this.#lastFrameAt = Date.now()
    this.#blinkAt = 0
    this.#blinkActive = false
    this.#facingAt = 0
  }

  #renderState() {
    if (this.#skin === null || this.#sprite === null) return
    const stateName = this.#animState ?? 'idle'
    const { cfg, fallback } = stateConfig(this.#skin, stateName)
    if (cfg === null) {
      this.#showPlaceholder('error')
      return
    }
    if (fallback && !this.#warnedStates.has(stateName)) {
      this.#warnedStates.add(stateName)
      console.warn(`${LOG} 造型 ${this.#skin.id} 缺少 ${stateName} 素材，回退 idle`)
    }
    const key = this.#sheetKey(this.#skin, cfg)
    const entry = this.#sheetData.get(key)
    if (entry === undefined) {
      this.#showPlaceholder(this.#failedSheets.has(key) ? 'error' : 'loading')
      return
    }
    this.#paintSprite(cfg, entry)
    this.#showingSprite = true
    this.#applyHitArea()
  }

  #paintSprite(cfg, entry) {
    const skin = this.#skin
    if (skin === null || this.#sprite === null || this.#host === null) return
    const frameWidth = entry.w / cfg.frames
    const target = this.#size
    const scale = Math.min(target / frameWidth, target / entry.h, 1)
    const filter = skin.filter !== '' ? skin.filter : 'none'
    const src = entry.url.replace(/["\\]/g, (char) => encodeURIComponent(char))

    this.#host.removeAttribute('data-wg-empty')
    this.#host.removeAttribute('data-wg-error')
    this.#sprite.style.cssText = [
      'position:absolute',
      'left:50%',
      'top:50%',
      'display:block',
      `background-image:url("${src}")`,
      `background-size:${entry.w}px ${entry.h}px`,
      `width:${frameWidth}px`,
      `height:${entry.h}px`,
      `filter:${filter}`,
      `transform:translate(-50%, -50%) scale(${scale}) scaleX(${this.#flip})`,
      'pointer-events:none',
    ].join(';')
    this.#sprite.dataset.state = this.#animState ?? 'idle'
    this.#applyFrame(cfg, entry)
  }

  #applyFrame(cfg, entry) {
    if (this.#sprite === null) return
    const frameWidth = entry.w / cfg.frames
    this.#sprite.style.backgroundPosition = `${-frameWidth * this.#frame}px 0`
  }

  #applyFacing() {
    if (this.#sprite === null || this.#skin === null) return
    if (!this.#showingSprite) {
      this.#applyHitArea()
      return
    }
    const { cfg } = stateConfig(this.#skin, this.#animState ?? 'idle')
    if (cfg === null) return
    const entry = this.#sheetData.get(this.#sheetKey(this.#skin, cfg))
    if (entry === undefined) {
      this.#applyHitArea()
      return
    }
    const frameWidth = entry.w / cfg.frames
    const target = this.#size
    const scale = Math.min(target / frameWidth, target / entry.h, 1)
    this.#sprite.style.transform = `translate(-50%, -50%) scale(${scale}) scaleX(${this.#flip})`
    this.#applyHitArea()
  }

  #showPlaceholder(mode) {
    if (this.#host === null || this.#placeholder === null || this.#sprite === null) return
    if (this.#host.getAttribute('data-wg-empty') !== mode) {
      this.#host.setAttribute('data-wg-empty', mode)
      if (mode === 'error') this.#host.setAttribute('data-wg-error', 'assets')
      else this.#host.removeAttribute('data-wg-error')
      this.#placeholder.textContent = mode === 'error' ? '!' : '…'
      this.#sprite.style.display = 'none'
    }
    this.#showingSprite = false
    this.#applyHitArea()
  }

  #applyHitArea() {
    if (this.#hitarea === null) return
    let box = { x: 0, y: 0, w: 1, h: 1 }
    if (this.#skin !== null) {
      const { cfg } = stateConfig(this.#skin, this.#animState ?? 'idle')
      if (cfg !== null) {
        const stored = this.#boxes.get(this.#boxKey(this.#skin, cfg))
        if (stored !== undefined) box = stored
      }
    }
    if (this.#flip < 0) box = mirrorBoxX(box)
    const rect = hitRectFromBox(box, this.#size)
    this.#hitarea.style.left = `${rect.left}px`
    this.#hitarea.style.top = `${rect.top}px`
    this.#hitarea.style.width = `${rect.width}px`
    this.#hitarea.style.height = `${rect.height}px`
  }

  #applyMotion(stateName) {
    if (this.#stage === null) return
    for (const cls of [...this.#stage.classList]) {
      if (cls.startsWith('wg-motion-')) this.#stage.classList.remove(cls)
    }
    if (this.#skin === null) return
    const { cfg } = stateConfig(this.#skin, stateName)
    if (cfg?.motion !== undefined) this.#stage.classList.add(`wg-motion-${cfg.motion}`)
  }

  #fadeIn() {
    if (this.#stage === null) return
    if (prefersReducedMotion()) {
      this.#stage.style.opacity = '1'
      return
    }
    this.#stage.style.opacity = '0'
    if (this.#fadeTimer !== null) this.#clearLater(this.#fadeTimer)
    const reveal = () => {
      if (!this.#destroyed && this.#stage !== null) this.#stage.style.opacity = '1'
    }
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(reveal))
    // rAF 在后台标签页不执行：setTimeout 兜底保证不会停在 opacity:0。
    this.#fadeTimer = this.#later(reveal, 80)
  }

  #fadeOut() {
    if (this.#stage !== null && !prefersReducedMotion()) this.#stage.style.opacity = '0'
  }

  #restoreOpacity() {
    if (this.#stage !== null) this.#stage.style.opacity = '1'
  }

  // ---- 状态机 / 主循环 ----

  #startTicker() {
    this.#stopTicker()
    this.#ticker = setInterval(this.#tick, TICK_MS)
  }

  #stopTicker() {
    if (this.#ticker !== null) {
      clearInterval(this.#ticker)
      this.#ticker = null
    }
  }

  #updateState(now = Date.now()) {
    if (this.#skin === null) return
    const target = pickState({
      dragging: this.#dragging,
      walking: this.#walking,
      joyUntil: this.#joyUntil,
      dragReleaseUntil: this.#dragReleaseUntil,
      now,
    })
    this.#setState(target, now)
  }

  #setState(name, now = Date.now()) {
    if (name === this.#animState) return
    this.#animState = name
    this.#frame = 0
    this.#frameDirection = 1
    this.#lastFrameAt = now
    this.#blinkAt = 0
    this.#blinkActive = false
    this.#facingAt = 0
    this.#applyMotion(name)
    this.#renderState()
    this.#fadeIn()
  }

  #tick = () => {
    if (this.#destroyed || this.#skin === null) return
    const now = Date.now()
    this.#updateState(now)

    const { cfg } = stateConfig(this.#skin, this.#animState ?? 'idle')
    if (cfg === null) return
    const entry = this.#sheetData.get(this.#sheetKey(this.#skin, cfg))
    if (entry === undefined) {
      // 素材迟到/失败：占位状态随加载结果更新。
      if (!this.#showingSprite) this.#renderState()
      return
    }
    if (!this.#showingSprite) {
      this.#renderState()
      this.#lastFrameAt = now
      this.#frame = 0
    }
    this.#updateFacing(now)
    this.#updateFrames(now, cfg, entry)
  }

  #updateFacing(now) {
    if (this.#animState !== 'idle') {
      this.#facingAt = 0
      return
    }
    if (this.#facingAt === 0) this.#facingAt = nextFacingAt({ now })
    if (now >= this.#facingAt) {
      this.#flip = -this.#flip
      this.#facingAt = nextFacingAt({ now })
      this.#applyFacing()
    }
  }

  #updateFrames(now, cfg, entry) {
    if (cfg.frames <= 1) return
    const perFrame = Array.isArray(cfg.frameMs) ? cfg.frameMs[this.#frame] : undefined
    const hold = Math.max(30, isFiniteNumber(perFrame) ? perFrame : 1000 / cfg.fps)

    if (cfg.playback === 'blink') {
      if (this.#blinkActive) {
        if (now - this.#lastFrameAt < hold) return
        const next = nextFrame({ frame: this.#frame, frames: cfg.frames, playback: 'blink', active: true })
        this.#frame = next.frame
        this.#lastFrameAt = now
        if (!next.active) {
          this.#blinkActive = false
          this.#blinkAt = nextBlinkAt({ now })
        }
        this.#applyFrame(cfg, entry)
        return
      }
      if (this.#frame !== 0) {
        this.#frame = 0
        this.#applyFrame(cfg, entry)
      }
      if (this.#blinkAt === 0) this.#blinkAt = nextBlinkAt({ now })
      if (now >= this.#blinkAt) {
        this.#blinkActive = true
        this.#lastFrameAt = now
      }
      return
    }

    if (now - this.#lastFrameAt < hold) return
    // 用经过时间补帧：低 tick 频率下也不至于整体放慢；单次最多补 4 帧防止卡顿后跳帧。
    const steps = Math.min(4, Math.max(1, Math.floor((now - this.#lastFrameAt) / hold)))
    let state = { frame: this.#frame, direction: this.#frameDirection }
    for (let i = 0; i < steps; i++) {
      state = nextFrame({ ...state, frames: cfg.frames, playback: cfg.playback })
      if (cfg.playback === 'once' && state.done) break
    }
    this.#frame = state.frame
    this.#frameDirection = state.direction
    this.#lastFrameAt = now
    this.#applyFrame(cfg, entry)
  }

  // ---- 移动：拖拽 ----

  #onPointerDown = (event) => {
    // Ctrl+左键在 macOS 是右键菜单手势：交给 contextmenu，不当作拖拽/点击。
    if (event.button !== 0 || event.isPrimary === false || event.ctrlKey) return
    this.#closeMenu()
    this.#stopWalk(false)
    this.#pressed = true
    this.#moved = false
    this.#dragging = false
    this.#startX = event.clientX
    this.#startY = event.clientY
    this.#lastPointerX = event.clientX
    const rect = this.#host.getBoundingClientRect()
    this.#grabX = event.clientX - rect.left
    this.#grabY = event.clientY - rect.top
    // 从按下起就捕获指针：即使松手时移出了热区，pointerup 仍会派发到热区，
    // 不会留下「pressed 悬空」状态（下一次悬停误触发拖拽）。
    try {
      this.#hitarea.setPointerCapture(event.pointerId)
      this.#pointerId = event.pointerId
    } catch { /* 合成事件/旧浏览器不支持捕获：退化为普通派发 */ }
  }

  #onPointerMove = (event) => {
    if (!this.#pressed) return
    if (!this.#moved) {
      const distance = Math.abs(event.clientX - this.#startX) + Math.abs(event.clientY - this.#startY)
      if (distance <= DRAG_THRESHOLD_PX) {
        this.#lastPointerX = event.clientX
        return
      }
      this.#moved = true
      this.#dragging = true
      this.#joyUntil = 0
      this.#dragReleaseUntil = 0
      this.#host.setAttribute('data-wg-dragging', '')
      try {
        this.#hitarea.setPointerCapture(event.pointerId)
        this.#pointerId = event.pointerId
      } catch { /* 某些浏览器/合成事件不支持捕获：仍可拖拽 */ }
      this.#updateState()
    }

    const deltaX = event.clientX - this.#lastPointerX
    this.#lastPointerX = event.clientX
    if (deltaX !== 0) {
      const nextFlip = facingFromDrag(deltaX, this.#flip)
      if (nextFlip !== this.#flip) {
        this.#flip = nextFlip
        this.#applyFacing()
      }
    }

    const x = event.clientX - this.#grabX
    const y = event.clientY - this.#grabY
    const position = clampPosition({
      x,
      y,
      size: { w: this.#size, h: this.#size },
      viewport: viewportSize(),
    })
    this.#moveHost(position.x, position.y)
  }

  #onPointerUp = () => {
    if (!this.#pressed) return
    const wasMoved = this.#moved
    this.#pressed = false
    this.#moved = false
    if (wasMoved) {
      this.#dragging = false
      this.#host.removeAttribute('data-wg-dragging')
    }
    if (this.#pointerId !== null) {
      try { this.#hitarea.releasePointerCapture(this.#pointerId) } catch { /* ignore */ }
      this.#pointerId = null
    }

    if (wasMoved) {
      this.#savePosition()
      this.#dragReleaseUntil = Date.now() + DRAG_RELEASE_MS
      this.#updateState()
      this.#scheduleWander()
      return
    }

    // 位移未越阈值 = 点击：摸摸回应。
    this.react()
    this.#scheduleWander()
  }

  #onPointerCancel = () => {
    this.#abortDrag()
  }

  #onLostCapture = () => {
    this.#abortDrag()
  }

  #abortDrag() {
    if (this.#destroyed) return
    if (!this.#pressed && !this.#dragging && !this.#moved) return
    const wasMoved = this.#moved || this.#dragging
    this.#pressed = false
    this.#moved = false
    this.#dragging = false
    this.#host?.removeAttribute('data-wg-dragging')
    if (this.#pointerId !== null) {
      try { this.#hitarea.releasePointerCapture(this.#pointerId) } catch { /* ignore */ }
      this.#pointerId = null
    }
    if (wasMoved) {
      this.#savePosition()
      this.#dragReleaseUntil = Date.now() + DRAG_RELEASE_MS
    }
    // 即使只是按下后被取消（未产生位移），也要重排游走——pointerdown 时清掉了计时器。
    this.#updateState()
    this.#scheduleWander()
  }

  #moveHost(x, y) {
    if (this.#host === null) return
    this.#host.style.left = `${x}px`
    this.#host.style.top = `${y}px`
    this.#host.style.right = 'auto'
    this.#host.style.bottom = 'auto'
  }

  #clampCurrentPosition() {
    if (this.#host === null || this.#host.style.left === '') return
    const x = parseFloat(this.#host.style.left)
    const y = parseFloat(this.#host.style.top)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const position = clampPosition({
      x,
      y,
      size: { w: this.#size, h: this.#size },
      viewport: viewportSize(),
    })
    this.#moveHost(position.x, position.y)
  }

  #restorePosition() {
    const saved = this.#store.read('pos', null)
    if (saved === null || typeof saved !== 'object') return
    if (!isFiniteNumber(saved.x) || !isFiniteNumber(saved.y)) return
    const position = clampPosition({
      x: saved.x,
      y: saved.y,
      size: { w: this.#size, h: this.#size },
      viewport: viewportSize(),
    })
    this.#moveHost(position.x, position.y)
  }

  #savePosition() {
    if (this.#host === null || this.#host.style.left === '') return
    const x = parseFloat(this.#host.style.left)
    const y = parseFloat(this.#host.style.top)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    this.#store.write('pos', { x: Math.round(x), y: Math.round(y) })
  }

  // ---- 移动：自动游走 ----

  #scheduleWander(delayMs) {
    if (this.#walkTimer !== null) {
      clearTimeout(this.#walkTimer)
      this.#walkTimer = null
    }
    if (this.#destroyed || this.#model === null || !this.#options.walk.enabled) return
    if (this.#dragging || this.#menuOpen || document.hidden) return
    const wait = isFiniteNumber(delayMs) ? delayMs : nextWanderDelay({ walk: this.#options.walk })
    this.#walkTimer = setTimeout(() => {
      this.#walkTimer = null
      if (this.#destroyed) return
      if (this.#dragging || this.#menuOpen || document.hidden || Date.now() < this.#joyUntil) {
        this.#scheduleWander()
        return
      }
      this.#wander(false)
    }, wait)
  }

  #wander(force) {
    if (this.#destroyed || this.#skin === null) return false
    if (!force && !this.#options.walk.enabled) return false
    if (this.#dragging || this.#menuOpen || document.hidden) {
      this.#scheduleWander()
      return false
    }
    if (Date.now() < this.#joyUntil) {
      this.#scheduleWander()
      return false
    }
    // 素材未就绪（占位中/加载失败）时不要「隐形游走」：等下一轮再试。
    if (!this.#showingSprite) {
      this.#scheduleWander()
      return false
    }
    const viewport = viewportSize()
    const maxX = viewport.w - this.#size
    const maxY = viewport.h - this.#size
    if (maxX <= 2) {
      this.#scheduleWander()
      return false
    }

    const rect = this.#host.getBoundingClientRect()
    const startLeft = clamp(rect.left, 0, maxX)
    const startTop = clamp(rect.top, 0, Math.max(0, maxY))
    const direction = Math.random() < 0.5 ? -1 : 1
    this.#walking = true
    // 素材统一朝左基准：向右走显示朝右（flip=-1），向左走 flip=1。
    this.#flip = direction > 0 ? -1 : 1
    this.#moveHost(startLeft, startTop)
    this.#updateState()
    this.#applyFacing()

    const duration = nextWalkDuration({ walk: this.#options.walk })
    const speed = this.#options.walk.speedPxPerSec
    const startedAt = performance.now()
    const step = (timestamp) => {
      this.#walkRaf = null
      if (!this.#walking || this.#destroyed) return
      if (this.#dragging || this.#menuOpen || document.hidden) {
        this.#stopWalk(false)
        this.#scheduleWander()
        return
      }
      const elapsed = timestamp - startedAt
      const x = startLeft + direction * speed * (elapsed / 1000)
      const ended = x <= 0 || x >= maxX || elapsed >= duration
      this.#moveHost(clamp(x, 0, maxX), startTop)
      if (ended) {
        this.#walking = false
        this.#savePosition()
        this.#updateState()
        this.#scheduleWander()
        return
      }
      this.#walkRaf = requestAnimationFrame(step)
    }
    this.#walkRaf = requestAnimationFrame(step)
    return true
  }

  #stopWalk(reschedule) {
    const wasWalking = this.#walking
    this.#walking = false
    if (this.#walkRaf !== null) {
      cancelAnimationFrame(this.#walkRaf)
      this.#walkRaf = null
    }
    if (this.#walkTimer !== null) {
      clearTimeout(this.#walkTimer)
      this.#walkTimer = null
    }
    if (wasWalking) {
      this.#savePosition()
      this.#updateState()
    }
    if (reschedule) this.#scheduleWander()
  }

  // ---- 切换造型菜单 ----

  #renderMenu() {
    if (this.#menu === null || this.#model === null) return
    this.#menu.replaceChildren()

    const title = document.createElement('div')
    title.className = 'wg-menu-title'
    title.textContent = '切换造型'
    this.#menu.append(title)

    if (this.#model.order.length < 2) {
      const hint = document.createElement('div')
      hint.className = 'wg-menu-hint'
      hint.textContent = '暂无其他造型'
      this.#menu.append(hint)
      return
    }

    for (const id of this.#model.order) {
      const skin = this.#model.skins[id]
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'wg-menu-item'
      item.setAttribute('role', 'menuitemradio')
      item.dataset.skinId = id
      const current = this.#skin?.id === id
      item.classList.toggle('is-current', current)
      item.setAttribute('aria-checked', current ? 'true' : 'false')
      if (skin.credit !== '') item.title = `作者：${skin.credit}`

      const check = document.createElement('span')
      check.className = 'wg-menu-check'
      check.setAttribute('aria-hidden', 'true')
      check.textContent = '✓'
      const name = document.createElement('span')
      name.className = 'wg-menu-name'
      name.textContent = skin.name
      item.append(check, name)
      this.#menu.append(item)
    }
  }

  #openMenu({ focusFirst = false } = {}) {
    if (this.#destroyed || this.#switching || this.#menu === null || this.#model === null || this.#menuOpen) return
    this.#clearBubble()
    this.#stopWalk(false)
    this.#menuOpen = true
    this.#renderMenu()
    this.#menu.style.display = 'flex'
    this.#positionMenu()
    this.#host?.setAttribute('data-wg-menu-open', '')
    if (focusFirst) {
      const items = this.#menu.querySelectorAll('.wg-menu-item')
      const current = this.#menu.querySelector('.wg-menu-item.is-current')
      const target = current ?? items[0]
      if (target !== undefined && target !== null && typeof target.focus === 'function') target.focus()
    }
  }

  #closeMenu({ focusStage = false } = {}) {
    if (!this.#menuOpen || this.#menu === null) return
    this.#menuOpen = false
    this.#menu.style.display = 'none'
    this.#host?.removeAttribute('data-wg-menu-open')
    if (focusStage) this.#stage?.focus?.()
    this.#scheduleWander()
  }

  #positionMenu() {
    if (this.#menu === null || this.#host === null) return
    const plan = planOverlay({
      rect: this.#host.getBoundingClientRect(),
      viewport: viewportSize(),
      size: { w: this.#menu.offsetWidth || 0, h: this.#menu.offsetHeight || 0 },
      above: true,
      offsetY: 10,
    })
    this.#menu.style.top = plan.top
    this.#menu.style.left = plan.left
    this.#menu.style.transform = plan.transform
  }

  async #chooseSkin(id) {
    if (this.#switching) return
    if (id === this.#skin?.id) {
      this.#closeMenu()
      return
    }
    const name = this.#model?.skins[id]?.name ?? id
    const ok = await this.switchSkin(id)
    if (ok) {
      this.#closeMenu()
      this.#showBubble(`换上了「${name}」`)
    } else {
      this.#showBubble('造型加载失败')
    }
  }

  // ---- 鼠标交互：点击 / 右键 / 键盘 ----

  #onMenuClick = (event) => {
    const target = event.target instanceof Element ? event.target.closest('.wg-menu-item') : null
    if (target === null || target.disabled === true) return
    const id = target.dataset.skinId
    if (typeof id === 'string' && id !== '') void this.#chooseSkin(id)
  }

  #onMenuKeyDown = (event) => {
    if (this.#menu === null) return
    const items = [...this.#menu.querySelectorAll('.wg-menu-item:not(:disabled)')]
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = index === -1
        ? (delta === 1 ? 0 : items.length - 1)
        : (index + delta + items.length) % items.length
      items[next].focus()
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      ;(event.key === 'Home' ? items[0] : items[items.length - 1]).focus()
    }
  }

  #onHostFocusOut = (event) => {
    if (!this.#menuOpen) return
    const next = event.relatedTarget
    if (next instanceof Node && this.#host !== null && this.#host.contains(next)) return
    this.#closeMenu()
  }

  #onContextMenu = (event) => {
    const target = event.target instanceof Element ? event.target : null
    if (target !== null && target.closest('.wg-menu') !== null) return
    event.preventDefault()
    this.#openMenu({ focusFirst: true })
  }

  #onDocumentPointerDown = (event) => {
    if (!this.#menuOpen) return
    if (this.#host !== null && event.target instanceof Node && this.#host.contains(event.target)) return
    this.#closeMenu()
  }

  #onDocumentKeyDown = (event) => {
    if (event.key !== 'Escape') return
    if (!this.#menuOpen) return
    event.preventDefault()
    this.#closeMenu({ focusStage: true })
  }

  #onStageKeyDown = (event) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      this.#openMenu({ focusFirst: true })
      return
    }
    if (event.key !== 'Enter' && event.key !== ' ' && event.key !== 'Spacebar') return
    event.preventDefault()
    this.react()
  }

  // ---- 气泡 / 爱心 ----

  #showBubble(text) {
    if (this.#destroyed || this.#model === null || this.#effects === null) return
    if (this.#host === null || this.#host.style.display === 'none') return
    if (typeof text !== 'string' || text.trim() === '') return
    this.#clearBubble()
    if (this.#menuOpen) this.#closeMenu()

    const bubble = document.createElement('div')
    bubble.className = 'wg-bubble'
    bubble.setAttribute('role', 'status')
    bubble.setAttribute('aria-live', 'polite')
    bubble.textContent = text
    bubble.style.opacity = '0'
    this.#effects.append(bubble)
    const up = this.#positionOverlay(bubble, { above: true, offsetY: 8 })

    if (!prefersReducedMotion() && typeof bubble.animate === 'function') {
      bubble.animate(
        [
          { opacity: 0, transform: up ? 'translate(-50%, -85%)' : 'translate(-50%, -15%)' },
          { opacity: 1, transform: up ? 'translate(-50%, -100%)' : 'translateX(-50%)' },
        ],
        { duration: 200, easing: 'ease-out', fill: 'forwards' },
      )
    } else {
      bubble.style.opacity = '1'
    }

    this.#bubble = bubble
    this.#bubbleTimer = setTimeout(() => {
      this.#bubbleTimer = null
      if (this.#bubble === bubble) this.#bubble = null
      bubble.remove()
    }, this.#options.bubbleMs)
  }

  #clearBubble() {
    if (this.#bubbleTimer !== null) {
      clearTimeout(this.#bubbleTimer)
      this.#bubbleTimer = null
    }
    if (this.#bubble !== null) {
      this.#bubble.remove()
      this.#bubble = null
    }
  }

  #positionBubble() {
    if (this.#bubble === null) return
    this.#positionOverlay(this.#bubble, { above: true, offsetY: 8 })
  }

  #positionOverlay(element, { above, offsetY }) {
    const plan = planOverlay({
      rect: this.#host.getBoundingClientRect(),
      viewport: viewportSize(),
      size: { w: element.offsetWidth || 0, h: element.offsetHeight || 0 },
      above,
      offsetY,
    })
    element.style.top = plan.top
    element.style.bottom = 'auto'
    element.style.right = 'auto'
    element.style.left = plan.left
    element.style.transform = plan.transform
    return plan.up
  }

  #spawnHearts() {
    if (this.#effects === null || prefersReducedMotion()) return
    if (this.#effects.querySelectorAll('.wg-heart').length > 24) return
    for (let i = 0; i < 4; i++) {
      const heart = document.createElement('span')
      heart.className = 'wg-heart'
      heart.setAttribute('aria-hidden', 'true')
      heart.textContent = '♥'
      heart.style.left = `${22 + Math.random() * 56}%`
      heart.style.top = `${38 + Math.random() * 34}%`
      this.#effects.append(heart)
      if (typeof heart.animate === 'function') {
        heart.animate(
          [
            { opacity: 1, transform: 'translateY(0) scale(.7)' },
            { opacity: 1, transform: 'translateY(-26px) scale(1.15)', offset: 0.7 },
            { opacity: 0, transform: 'translateY(-46px) scale(1.3)' },
          ],
          { duration: 1500, easing: 'ease-out', fill: 'forwards' },
        )
      }
      this.#later(() => heart.remove(), 1700)
    }
  }

  // ---- 生命周期辅助 ----

  #later(fn, ms) {
    const id = setTimeout(() => {
      this.#timeouts.delete(id)
      if (!this.#destroyed) fn()
    }, ms)
    this.#timeouts.add(id)
    return id
  }

  #clearLater(id) {
    if (id === null || id === undefined) return
    clearTimeout(id)
    this.#timeouts.delete(id)
  }

  #onVisibilityChange = () => {
    if (document.hidden) {
      this.#stopTicker()
      this.#stopWalk(false)
      this.#abortDrag()
      if (this.#bubble !== null) this.#positionBubble()
      return
    }
    this.#startTicker()
    this.#tick()
    this.#scheduleWander()
    if (this.#menuOpen) this.#positionMenu()
    if (this.#bubble !== null) this.#positionBubble()
  }

  #onResize = () => {
    if (this.#destroyed || this.#host === null) return
    this.#clampCurrentPosition()
    this.#applyHitArea()
    if (this.#walking) {
      this.#stopWalk(false)
      this.#scheduleWander()
    }
    if (this.#menuOpen) this.#positionMenu()
    if (this.#bubble !== null) this.#positionBubble()
  }

  #reportError(code, message, error) {
    console.warn(`${LOG} ${message}`, error ?? '')
    try {
      this.#options.onError?.({ code, message, error: error ?? null })
    } catch (callbackError) {
      console.warn(`${LOG} onError 回调抛错：`, callbackError)
    }
  }
}

/**
 * 创建并挂载一只鲸鱼娘。
 * @param {object} [options] 见 README「API」；返回实例同步可用，`await pet.ready` 表示素材就绪。
 * @returns {WhaleGirlPet}
 */
export function createWhaleGirl(options = {}) {
  return new WhaleGirlPet(options)
}
