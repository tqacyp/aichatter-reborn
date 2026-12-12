// 几何计算（纯函数，零 DOM）：视口边界收敛、内容透明边分析、浮层定位。
// 这些计算在浏览器里靠肉眼极难验证符号错误，全部抽成纯函数由 tests/geometry.test.mjs 守住。

/** 数值钳制。 */
export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max)
}

/**
 * 把角色位置收敛进视口。
 * @param {{ x: number, y: number, size: { w: number, h: number }, viewport: { w: number, h: number } }} input
 * @returns {{ x: number, y: number }}
 */
export function clampPosition({ x, y, size, viewport }) {
  const maxX = Math.max(0, (viewport?.w ?? 0) - (size?.w ?? 0))
  const maxY = Math.max(0, (viewport?.h ?? 0) - (size?.h ?? 0))
  return {
    x: clamp(Number.isFinite(x) ? x : 0, 0, maxX),
    y: clamp(Number.isFinite(y) ? y : 0, 0, maxY),
  }
}

/**
 * 浮层（造型菜单/气泡）定位：把锚定在角色上的浮层收敛进视口。
 *
 * 契约（数值入、可直接写入内联样式的字符串出）：
 * - 纵向：优先请求的朝向；该侧空间不足且另一侧更宽裕时翻面。可用空间要扣掉
 *   `offsetY`（角色与浮层的间隙）与 `margin`，因为浮层实际占用 `offsetY + size.h`。
 * - 横向：以角色中心居中；越界时按实测宽度反向平移；比视口还宽时以视口居中。
 * - `left` 用 calc 表达位移而不用 transform——入场动画的关键帧占用了 transform。
 *
 * @param {object} input
 * @param {{ left: number, top: number, right: number, bottom: number, width: number, height: number }} input.rect 角色矩形
 * @param {{ w: number, h: number }} input.viewport 视口尺寸
 * @param {{ w: number, h: number }} input.size 浮层实测尺寸
 * @param {boolean} input.above 首选上方？
 * @param {number} [input.offsetY] 角色与浮层间隙
 * @param {number} [input.margin] 视口边距
 * @returns {{ up: boolean, top: string, left: string, transform: string }}
 */
export function planOverlay({ rect, viewport, size, above, offsetY = 0, margin = 8 }) {
  const roomAbove = rect.top - margin - offsetY
  const roomBelow = viewport.h - rect.bottom - margin - offsetY
  let up = above
  if (above && roomAbove < size.h && roomBelow > roomAbove) up = false
  else if (!above && roomBelow < size.h && roomAbove > roomBelow) up = true

  const centerX = rect.left + rect.width / 2
  let dx = 0
  if (size.w >= viewport.w - margin * 2) dx = viewport.w / 2 - centerX
  else if (centerX - size.w / 2 < margin) dx = margin - centerX + size.w / 2
  else if (centerX + size.w / 2 > viewport.w - margin) dx = viewport.w - margin - centerX - size.w / 2
  const shift = Math.round(dx)

  return {
    up,
    top: up ? `-${offsetY}px` : `calc(100% + ${offsetY}px)`,
    transform: up ? 'translate(-50%, -100%)' : 'translateX(-50%)',
    left: shift === 0 ? '50%' : `calc(50% ${shift > 0 ? '+' : '-'} ${Math.abs(shift)}px)`,
  }
}

/**
 * 从 RGBA 像素数据计算不透明内容的包围盒（0–1 归一化）。
 * 用于让点击热区贴合角色实际轮廓，透明边缘不拦截页面点击。
 * @param {Uint8ClampedArray|number[]} data RGBA 序列
 * @param {number} width 帧宽
 * @param {number} height 帧高
 * @param {number} [alphaThreshold] 视为不透明的 alpha 阈值
 * @returns {{ x: number, y: number, w: number, h: number } | null} 全透明返回 null
 */
export function contentBoxFromAlpha(data, width, height, alphaThreshold = 10) {
  if (!data || width <= 0 || height <= 0 || data.length < width * height * 4) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > alphaThreshold) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) return null
  return {
    x: minX / width,
    y: minY / height,
    w: (maxX - minX + 1) / width,
    h: (maxY - minY + 1) / height,
  }
}

/** 水平镜像内容盒（sprite 以中心 scaleX(-1) 时，内容位置随之镜像）。 */
export function mirrorBoxX(box) {
  return { x: 1 - box.x - box.w, y: box.y, w: box.w, h: box.h }
}

/**
 * 把内容盒换算成热区矩形（最小触控尺寸 + 以内容为中心外扩 + 收敛进角色盒）。
 * @param {{ x: number, y: number, w: number, h: number }} box
 * @param {number} size 角色盒边长
 * @param {number} [minHit] 最小触控边长（a11y）
 * @returns {{ left: number, top: number, width: number, height: number }}
 */
export function hitRectFromBox(box, size, minHit = 44) {
  const boxW = size * box.w
  const boxH = size * box.h
  const width = Math.max(minHit, boxW)
  const height = Math.max(minHit, boxH)
  const left = clamp(size * box.x - (width - boxW) / 2, 0, Math.max(0, size - width))
  const top = clamp(size * box.y - (height - boxH) / 2, 0, Math.max(0, size - height))
  return { left, top, width, height }
}
