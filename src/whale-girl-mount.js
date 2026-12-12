// 桌宠挂载：whale-girl 提取核心（移动 / 切换造型 / 鼠标交互）。
//
// 集成原则：本文件是唯一的接线点，不触碰聊天、Markdown、流式渲染或后端逻辑；
// 桌面宠物作为独立悬浮层运行，素材由 public/whale-girl/assets/ 提供。
// 来源与许可见 ./whale-girl/NOTICE.md、./whale-girl/LICENSE。
import { createWhaleGirl } from './whale-girl/index.js'

const pet = createWhaleGirl({
  // Vite 的 BASE_URL 默认是 '/'；部署到子路径时也会自动跟随。
  assetsUrl: `${import.meta.env.BASE_URL}whale-girl/assets/`,
  // 输入框在底部：初始位置抬到输入框上方，用户拖走后位置会被记住。
  inset: { right: 24, bottom: 150 },
  // 与宿主其他 localStorage 键隔离。
  storageKey: 'aichatter-pet',
  onError: ({ code, message }) => console.warn('[aichatter-pet]', code, message),
})

void pet.ready

// Vite HMR：模块热替换/整页重载前卸载旧实例，避免双宠物。
if (import.meta.hot) {
  import.meta.hot.dispose(() => pet.destroy())
}

// 仅开发环境暴露调试句柄（生产构建时该分支会被移除）。
if (import.meta.env.DEV) {
  window.__aichatterPet = pet
}
