// whale-girl 核心提取 · 公共入口。
//
// 只保留三个功能：移动（拖拽 + 自动游走）、切换造型（manifest 多皮肤）、鼠标交互
// （点击回应 / 右键菜单 / 键盘）。零运行时依赖，框架无关。
//
// 用法：
//   import { createWhaleGirl } from './whale-girl/src/index.js'
//   const pet = createWhaleGirl({ assetsUrl: '/whale-girl/assets/' })
//   await pet.ready
//   // pet.destroy()

export { WhaleGirlPet, createWhaleGirl, DEFAULTS } from './pet.js'
export {
  PLAYBACK_MODES,
  STATE_NAMES,
  nextFrame,
  pickState,
} from './logic.js'
export {
  normalizeManifest,
  resolveSkinId,
  listSkins,
  stateConfig,
  sheetRelPath,
  joinAssetUrl,
} from './manifest.js'
export { WHALE_GIRL_CSS, STYLE_MARKER } from './styles.js'

/** 版本号：与 package.json 保持一致（移植时用于确认来源）。 */
export const VERSION = '0.1.0'
