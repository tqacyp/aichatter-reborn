// 本地持久化（位置 / 造型）。默认 localStorage，隐私模式/配额异常时静默降级。
// 键名带命名空间前缀，避免与宿主项目（如 aichatter-reborn）的其他键冲突。

const KEY_RE = /^[A-Za-z0-9:_-]+$/

function normalizePrefix(prefix) {
  return typeof prefix === 'string' && KEY_RE.test(prefix) && prefix !== '' ? prefix : 'whale-girl'
}

/**
 * 包一层 Storage，任何读取/写入异常都不冒泡（Safari 隐私模式、磁盘配额等）。
 * @param {Storage | null | undefined} storage
 */
export function safeStorage(storage) {
  const available = storage !== null && storage !== undefined
    && typeof storage.getItem === 'function'
    && typeof storage.setItem === 'function'
  return {
    get(key) {
      if (!available) return null
      try { return storage.getItem(key) } catch { return null }
    },
    set(key, value) {
      if (!available) return false
      try { storage.setItem(key, value); return true } catch { return false }
    },
    remove(key) {
      if (!available) return false
      try { storage.removeItem(key); return true } catch { return false }
    },
  }
}

/** 读取 JSON；不存在/损坏都返回 fallback。 */
export function readJSON(store, key, fallback = null) {
  const raw = store.get(key)
  if (raw === null || raw === undefined) return fallback
  try {
    const value = JSON.parse(raw)
    return value === null ? fallback : value
  } catch {
    return fallback
  }
}

/** 写入 JSON；失败返回 false。 */
export function writeJSON(store, key, value) {
  try {
    return store.set(key, JSON.stringify(value))
  } catch {
    return false
  }
}

/** 取默认 localStorage；不可用时返回 null。 */
export function defaultStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/**
 * 命名空间存储门面。
 * @param {{ storage?: Storage | null | false, prefix?: string }} options
 *   storage=false 表示禁用持久化（读写均为空操作）。
 */
export function createStore({ storage, prefix = 'whale-girl' } = {}) {
  const ns = normalizePrefix(prefix)
  const enabled = storage !== false
  const backend = safeStorage(enabled ? (storage ?? defaultStorage()) : null)
  const fullKey = (name) => `${ns}:${name}`
  return {
    key: fullKey,
    read(name, fallback = null) {
      return enabled ? readJSON(backend, fullKey(name), fallback) : fallback
    },
    write(name, value) {
      return enabled ? writeJSON(backend, fullKey(name), value) : false
    },
    remove(name) {
      return enabled ? backend.remove(fullKey(name)) : false
    },
  }
}
