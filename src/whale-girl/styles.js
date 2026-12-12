// 宠物层样式（字符串注入）。所有选择器都以 [data-wg-pet] 作用域收口，不污染宿主页面。
// 关键定位/尺寸由 pet.js 内联设置，这里只负责视觉与交互态；宿主若清理 CSS 注入，
// 宠物仍可定位与交互（只是失去阴影/菜单底色等装饰）。
//
// 运动配方（bob/wiggle/...）沿用源项目语义：仅 frames=1 的状态可配，由 manifest 声明。

export const STYLE_MARKER = 'data-whale-girl-core'

export const WHALE_GIRL_CSS = `
[data-wg-pet] {
  position: fixed;
  z-index: 2147483000;
  width: var(--wg-size, 110px);
  height: var(--wg-size, 110px);
  box-sizing: border-box;
  font-family: system-ui, -apple-system, "Segoe UI", "PingFang SC", "Hiragino Sans GB",
    "Microsoft YaHei", sans-serif;
  user-select: none;
  -webkit-user-select: none;
  touch-action: none;
  opacity: var(--wg-opacity, 1);
  /* 宿主盒只作定位容器；透明区域不拦截页面点击（可点区域由 .wg-hitarea 承担）。 */
  pointer-events: none;
}
[data-wg-pet] *,
[data-wg-pet] *::before,
[data-wg-pet] *::after { box-sizing: border-box; }

[data-wg-pet] .wg-stage {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  pointer-events: none;
  filter: drop-shadow(0 5px 8px rgba(15, 23, 42, .22));
  transition: opacity .14s ease-out;
}
[data-wg-pet] .wg-stage:focus-visible {
  outline: 2px solid rgba(37, 99, 235, .8);
  outline-offset: 2px;
  border-radius: 10px;
}

[data-wg-pet] .wg-sprite {
  position: absolute;
  left: 50%;
  top: 50%;
  display: block;
  background-repeat: no-repeat;
  background-position: 0 0;
  pointer-events: none;
  will-change: transform;
}
[data-wg-pet][data-wg-empty] .wg-sprite { display: none; }

[data-wg-pet] .wg-placeholder {
  position: absolute;
  left: 50%;
  top: 50%;
  display: none;
  place-items: center;
  width: 58%;
  height: 58%;
  transform: translate(-50%, -50%);
  border: 1.5px dashed rgba(100, 116, 139, .55);
  border-radius: 50%;
  background: rgba(148, 163, 184, .14);
  color: #64748b;
  font-size: calc(var(--wg-size, 110px) * .18);
  font-weight: 600;
  line-height: 1;
}
[data-wg-pet][data-wg-empty="loading"] .wg-placeholder,
[data-wg-pet][data-wg-empty="error"] .wg-placeholder { display: grid; }
[data-wg-pet][data-wg-empty="loading"] .wg-placeholder { animation: wg-pulse 1.2s ease-in-out infinite; }
[data-wg-pet][data-wg-empty="error"] .wg-placeholder {
  border-color: rgba(220, 38, 38, .55);
  background: rgba(220, 38, 38, .08);
  color: #dc2626;
}

[data-wg-pet] .wg-effects {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  z-index: 2;
  overflow: visible;
  pointer-events: none;
}

[data-wg-pet] .wg-hitarea {
  position: absolute;
  z-index: 3;
  border-radius: 12px;
  cursor: grab;
  touch-action: none;
  pointer-events: auto;
}
[data-wg-pet][data-wg-dragging] .wg-hitarea { cursor: grabbing; }

[data-wg-pet] .wg-menu {
  position: absolute;
  left: 50%;
  top: -10px;
  z-index: 8;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 124px;
  max-width: min(220px, calc(100vw - 16px));
  max-height: 46vh;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid rgba(255, 255, 255, .12);
  border-radius: 10px;
  background: rgba(24, 28, 38, .95);
  color: #e8ebf2;
  box-shadow: 0 12px 32px rgba(0, 0, 0, .38), 0 3px 8px rgba(0, 0, 0, .28);
  backdrop-filter: blur(10px) saturate(1.15);
  transform: translate(-50%, -100%);
  pointer-events: auto;
}
[data-wg-pet] .wg-menu-title {
  padding: 2px 6px 4px;
  color: #9aa4b8;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: .06em;
  line-height: 14px;
}
[data-wg-pet] .wg-menu-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 6px 7px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: #e8ebf2;
  font: inherit;
  font-size: 11px;
  line-height: 16px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}
[data-wg-pet] .wg-menu-item:hover,
[data-wg-pet] .wg-menu-item:focus-visible {
  background: rgba(255, 255, 255, .12);
  outline: none;
}
[data-wg-pet] .wg-menu-item.is-current {
  background: rgba(86, 134, 254, .18);
  color: #c9d7ff;
}
[data-wg-pet] .wg-menu-item:disabled { opacity: .5; cursor: default; }
[data-wg-pet] .wg-menu-check {
  flex: none;
  width: 10px;
  text-align: center;
  font-size: 10px;
  opacity: 0;
}
[data-wg-pet] .wg-menu-item.is-current .wg-menu-check { opacity: 1; }
[data-wg-pet] .wg-menu-name { overflow: hidden; text-overflow: ellipsis; }
[data-wg-pet] .wg-menu-hint {
  padding: 5px 7px;
  color: #9aa4b8;
  font-size: 10.5px;
  line-height: 15px;
}

[data-wg-pet] .wg-bubble {
  position: absolute;
  left: 50%;
  top: -8px;
  z-index: 4;
  max-width: calc(100vw - 24px);
  overflow: hidden;
  padding: 5px 9px;
  border: 1px solid rgba(255, 255, 255, .10);
  border-radius: 10px;
  background: rgba(24, 28, 38, .95);
  color: #e8ebf2;
  box-shadow: 0 8px 20px rgba(0, 0, 0, .30);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
  text-overflow: ellipsis;
  transform: translateX(-50%);
  opacity: 0;
  pointer-events: none;
}

[data-wg-pet] .wg-heart {
  position: absolute;
  z-index: 5;
  color: #ff6b9d;
  font-size: 15px;
  line-height: 1;
  text-shadow: 0 1px 2px rgba(0, 0, 0, .18);
  pointer-events: none;
  will-change: transform, opacity;
}

/* 状态运动配方（manifest.motion → .wg-motion-<name>）。与帧播放器互斥，仅单帧状态使用。 */
[data-wg-pet] .wg-stage.wg-motion-bob { animation: wg-m-bob 2.4s ease-in-out infinite; }
[data-wg-pet] .wg-stage.wg-motion-wiggle { animation: wg-m-wiggle .9s ease-in-out infinite; }
[data-wg-pet] .wg-stage.wg-motion-squash { animation: wg-m-squash .7s ease-in-out infinite; }
[data-wg-pet] .wg-stage.wg-motion-shake { animation: wg-m-shake .3s linear infinite; }
[data-wg-pet] .wg-stage.wg-motion-sigh { animation: wg-m-sigh 1.6s ease-in-out infinite; }
[data-wg-pet] .wg-stage.wg-motion-hop { animation: wg-m-hop .6s ease-in-out infinite; }
[data-wg-pet] .wg-stage.wg-motion-tilt { animation: wg-m-tilt 1.2s ease-in-out infinite; }
[data-wg-pet] .wg-stage.wg-motion-float { animation: wg-m-float 3.2s ease-in-out infinite; }
[data-wg-pet] .wg-stage.wg-motion-wave { animation: wg-m-wave 1s ease-in-out infinite; }

@keyframes wg-m-bob { 0%, 100% { transform: translateY(0); } 30% { transform: translateY(-3px); } 60% { transform: translateY(-4px); } }
@keyframes wg-m-wiggle { 0%, 100% { transform: rotate(0); } 25% { transform: rotate(-2deg); } 75% { transform: rotate(2deg); } }
@keyframes wg-m-squash { 0%, 100% { transform: scale(1, 1); } 25% { transform: scale(1.06, .94); } 50% { transform: scale(.96, 1.04); } 75% { transform: scale(1.03, .97); } }
@keyframes wg-m-shake { 0%, 100% { transform: translateX(0); } 30% { transform: translateX(-2px); } 60% { transform: translateX(2px); } 80% { transform: translateX(-1px); } }
@keyframes wg-m-sigh { 0%, 100% { transform: translateY(0) scale(1, 1); } 40% { transform: translateY(1.5px) scale(1, .98); } }
@keyframes wg-m-hop { 0%, 100% { transform: translateY(0); } 40% { transform: translateY(-6px); } 70% { transform: translateY(0); } }
@keyframes wg-m-tilt { 0%, 100% { transform: rotate(0); } 30% { transform: rotate(-4deg); } 70% { transform: rotate(4deg); } }
@keyframes wg-m-float { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
@keyframes wg-m-wave { 0%, 100% { transform: rotate(0); } 20% { transform: rotate(-6deg); } 40% { transform: rotate(6deg); } 60% { transform: rotate(-4deg); } 80% { transform: rotate(4deg); } }
@keyframes wg-pulse { 0%, 100% { opacity: .45; } 50% { opacity: .9; } }

@media (prefers-reduced-motion: reduce) {
  [data-wg-pet] .wg-stage { animation: none !important; transition: none !important; }
  [data-wg-pet] .wg-sprite { transition: none !important; }
  [data-wg-pet] .wg-placeholder { animation: none !important; }
}
`
