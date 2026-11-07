import { marked } from 'marked'
import katex from 'katex'
import hljs from 'highlight.js'
import 'katex/dist/katex.min.css'
import 'highlight.js/styles/github.css'

/* ───── 预编译正则表达式 ───── */

// 围栏代码块：开始/结束围栏都必须位于行首（最多 3 个空格缩进），
// 结束围栏的字符必须相同，且长度不少于开始围栏。
// 不能简单用 /```([\s\S]*?)```/：代码内容里出现的行内 ``` 会把围栏提前截断。
const FENCE_OPEN_REGEX = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/
const FENCE_CLOSE_REGEX = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/
const INLINE_CODE_REGEX = /`([^`\n]+)`/g

// 块级公式：$$...$$ 或 \[...\]
const MATH_BLOCK_REGEX = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g
// 行内公式：$...$ 或 \(...\)
// $ 前后不能紧邻空白或另一个 $，避免把货币金额、流式输出中的半个 $$ 误判为公式
const MATH_INLINE_REGEX = /(?<!\\)(?<!\$)\$(?!\$)([^$\n]+?)(?<!\s)\$(?!\$)|\\\(([\s\S]+?)\\\)/g

/* ───── 缓存层（基于Map插入顺序的LRU + 总字符数上限） ───── */

const cacheConfig = {
    // 全文 HTML 缓存只服务已完成的内容；流式渲染会显式跳过它，
    // 避免把每个 token 的中间态都存下来（200 条长回答可达上百 MB）。
    markdown: { maxSize: 50, maxChars: 8 * 1024 * 1024 },
    highlight: { maxSize: 500, maxChars: 8 * 1024 * 1024 },
    katex: { maxSize: 1000, maxChars: 8 * 1024 * 1024 },
}

/** @type {Record<string, Map<string, string>>} */
const stores = {}
/** @type {Record<string, number>} */
const cacheChars = {}
for (const name of Object.keys(cacheConfig)) {
    stores[name] = new Map()
    cacheChars[name] = 0
}

/**
 * 从缓存获取值，同时将其标记为最近使用
 */
function cacheGet(storeName, key) {
    const store = stores[storeName]
    const value = store.get(key)
    if (value !== undefined) {
        store.delete(key)
        store.set(key, value)
        return value
    }
    return null
}

/**
 * 淘汰最久未使用的一条缓存，并同步扣减字符数
 */
function evictOldest(storeName) {
    const store = stores[storeName]
    const oldestKey = store.keys().next().value
    if (oldestKey === undefined) return

    // 缓存同时保留 key 与 value，预算按两者字符数之和计算
    cacheChars[storeName] -= oldestKey.length + store.get(oldestKey).length
    store.delete(oldestKey)
}

/**
 * 写入缓存；条目数或总字符数超限时淘汰最久未使用的条目
 */
function cacheSet(storeName, key, value) {
    const store = stores[storeName]
    const { maxSize, maxChars } = cacheConfig[storeName]
    const weight = key.length + value.length

    // 单条就超过预算的内容不缓存，避免一次写入冲掉整个缓存
    if (weight > maxChars) return

    // 同 key 重新写入时先扣掉旧值，保证字符数统计准确
    if (store.has(key)) {
        cacheChars[storeName] -= key.length + store.get(key).length
        store.delete(key)
    }

    while (store.size > 0 && (store.size >= maxSize || cacheChars[storeName] + weight > maxChars)) {
        evictOldest(storeName)
    }

    store.set(key, value)
    cacheChars[storeName] += weight
}

/* ───── 辅助函数 ───── */

function ensureString(input) {
    if (typeof input === 'string') return input
    if (input === null || input === undefined) return ''
    if (typeof input === 'object') {
        if (input.text) return String(input.text)
        if (input.raw) return String(input.raw)
        return JSON.stringify(input)
    }
    return String(input)
}

function escapeHtml(input) {
    const str = ensureString(input)
    if (!str) return ''
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/**
 * 渲染KaTeX公式（带缓存）
 */
function renderKatex(formula, displayMode) {
    const key = `${displayMode ? 'display:' : 'inline:'}${formula}`

    const cached = cacheGet('katex', key)
    if (cached !== null) return cached

    try {
        const result = katex.renderToString(formula, {
            throwOnError: false,
            displayMode,
            output: 'html'
        })
        cacheSet('katex', key, result)
        return result
    } catch (error) {
        console.error('KaTeX渲染失败:', error, 'formula:', formula)
        const errorHtml = displayMode
            ? `<div class="katex-error">${escapeHtml(formula)}</div>`
            : `<span class="katex-error">${escapeHtml(formula)}</span>`
        cacheSet('katex', key, errorHtml)
        return errorHtml
    }
}

/**
 * 代码高亮（带缓存）
 */
function highlightCode(code, language) {
    const codeStr = ensureString(code)
    if (!codeStr) return ''

    const safeLanguage = (language || '').trim().replace(/[^\w-]/g, '')
    const cacheKey = `${codeStr}|${safeLanguage || 'plain'}`

    const cached = cacheGet('highlight', cacheKey)
    if (cached !== null) return cached

    let result

    // 只在代码块明确标注了语言时高亮。
    // highlightAuto 会编译并尝试全部语言语法：首次调用可达数百毫秒，
    // 之后每个无语言代码块也要几十毫秒，是流式卡顿的隐藏来源。
    if (safeLanguage && hljs.getLanguage(safeLanguage)) {
        try {
            const hljsResult = hljs.highlight(codeStr, { language: safeLanguage })
            result = `<pre><code class="hljs language-${safeLanguage}">${hljsResult.value}</code></pre>`
        } catch (error) {
            console.warn(`高亮失败 (${safeLanguage}):`, error)
            result = `<pre><code>${escapeHtml(codeStr)}</code></pre>`
        }
    } else {
        result = `<pre><code>${escapeHtml(codeStr)}</code></pre>`
    }

    cacheSet('highlight', cacheKey, result)
    return result
}

/* ───── 数学公式与代码块预处理 ───── */

/**
 * 把围栏代码块替换成占位符。
 *
 * 这里按行判断开始/结束围栏，而不是用 /```([\s\S]*?)```/：
 * - 开始围栏：行首最多 3 个空格 + 3 个以上 ` 或 ~，后面是 info string；
 * - 结束围栏：行首最多 3 个空格 + 相同字符、数量不少于开始围栏，行尾只能是空白。
 *
 * 代码内容里出现的行内 ```（例如 "% 部分渲染器支持 ```math 代码块"）不再会提前截断围栏。
 * 未闭合的围栏按 CommonMark 处理为"直到文末的代码块"，避免流式输出中半截代码块里的
 * $...$ 先被公式正则吃掉、最终以占位符文本泄漏到页面上。
 */
function protectCodeBlocks(text, prefix, blockCodes) {
    const lines = text.split('\n')
    const output = []
    let index = 0

    while (index < lines.length) {
        const line = lines[index]
        const open = FENCE_OPEN_REGEX.exec(line)

        if (!open) {
            output.push(line)
            index++
            continue
        }

        const fence = open[1]
        const fenceChar = fence[0]
        const info = open[2].trim()

        // 反引号围栏的 info string 不允许再包含反引号
        if (fenceChar === '`' && info.includes('`')) {
            output.push(line)
            index++
            continue
        }

        // 结束围栏必须与开始围栏同字符，且长度不短于开始围栏
        let closeIndex = -1
        for (let i = index + 1; i < lines.length; i++) {
            const close = FENCE_CLOSE_REGEX.exec(lines[i])
            if (!close) continue

            const closeFence = close[1]
            if (closeFence[0] === fenceChar && closeFence.length >= fence.length) {
                closeIndex = i
                break
            }
        }

        const codeEnd = closeIndex === -1 ? lines.length : closeIndex
        const code = lines.slice(index + 1, codeEnd).join('\n')
        const token = `${prefix}_CB_${blockCodes.length}`
        const raw = line + '\n' + code + (closeIndex === -1 ? '' : '\n' + lines[closeIndex])
        blockCodes.push({ lang: info, code, raw })

        // 用空行把占位符包起来，保证 marked 将其识别为独立 HTML 块
        if (output.length > 0 && output[output.length - 1] !== '') {
            output.push('')
        }
        output.push(`<!--${token}-->`)
        output.push('')

        index = closeIndex === -1 ? lines.length : closeIndex + 1
    }

    return output.join('\n')
}

/**
 * 保护代码区域与数学公式：
 * 代码块/行内代码/块级公式/行内公式全部先替换为 HTML 注释占位符，
 * 等 marked 解析完成后再各自还原成高亮代码 / KaTeX HTML。
 *
 * 注意：公式必须"先占位、后渲染"—— 如果先将 KaTeX 生成的 HTML 交给
 * marked 解析，marked 会把它当作普通 markdown 文本处理，破坏其中的
 * SVG path 数据、属性引号等（表现为表格里泄漏出 c-2.7,0,...、H400000v40H...
 * 之类的裸文本，或公式显示为原始 LaTeX 源码）。
 * 占位符是纯 HTML 注释，不包含 | 等字符，因此还能避免公式中的 | 撑坏表格。
 */
function processMathExpressions(text) {
    const str = ensureString(text)
    if (!str) return { text: '', blockCodes: [], inlineCodes: [], blockMaths: [], inlineMaths: [], prefix: '' }

    const prefix = `AICHAT_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
    const blockCodes = []
    const inlineCodes = []
    const blockMaths = []
    const inlineMaths = []

    // 第一步：保护围栏代码块（未闭合围栏也一并保护）
    let result = protectCodeBlocks(str, prefix, blockCodes)

    // 第二步：保护行内代码
    result = result.replace(INLINE_CODE_REGEX, (match, code) => {
        const token = `${prefix}_IC_${inlineCodes.length}`
        inlineCodes.push({ code, raw: match })
        return `<!--${token}-->`
    })

    // 第三步：保护块级公式（必须先于行内，避免 $$ 被行内正则拆坏）
    result = result.replace(MATH_BLOCK_REGEX, (match, f1, f2) => {
        const formula = (f1 || f2 || '').trim()
        if (!formula) return match
        const token = `${prefix}_MB_${blockMaths.length}`
        blockMaths.push({ formula, raw: match })
        return `<!--${token}-->`
    })

    // 第四步：保护行内公式
    result = result.replace(MATH_INLINE_REGEX, (match, f1, f2) => {
        const formula = (f1 || f2 || '').trim()
        if (!formula) return match
        const token = `${prefix}_MI_${inlineMaths.length}`
        inlineMaths.push({ formula, raw: match })
        return `<!--${token}-->`
    })

    return { text: result, blockCodes, inlineCodes, blockMaths, inlineMaths, prefix }
}

/**
 * 把 marked 输出中的占位注释替换为 公式HTML / 高亮代码HTML。
 *
 * 注意这里必须用「单遍正则替换」：旧实现对每个占位符执行一次
 * split(token).join(html)，每次都会复制整篇 HTML，复杂度是
 * O(占位符数 × HTML 长度)，公式一多就会占掉大部分渲染时间。
 * 用 replace 回调时返回值按字面量插入，也不会触发 $& / $' 等替换语义。
 */
function restorePlaceholders(html, prepared) {
    const { prefix, blockMaths, inlineMaths, blockCodes, inlineCodes } = prepared

    // prefix 只包含字母、数字和下划线，可直接嵌入正则
    const tokenRegex = new RegExp(`<!--${prefix}_(MB|MI|CB|IC)_(\\d+)-->`, 'g')

    const result = html.replace(tokenRegex, (match, kind, index) => {
        const i = Number(index)

        switch (kind) {
            case 'MB':
                return renderKatex(blockMaths[i].formula, true)
            case 'MI':
                return renderKatex(inlineMaths[i].formula, false)
            case 'CB': {
                const { lang, code } = blockCodes[i]
                return highlightCode(code, lang)
            }
            case 'IC':
                return `<code>${escapeHtml(inlineCodes[i].code)}</code>`
            default:
                return match
        }
    })

    /*
     * 兜底：如果占位符落在没有被预处理器保护的代码区域里（例如 4 空格缩进代码块），
     * marked 会把它转义成 &lt;!--AICHAT_...--&gt; 放进 <pre><code>，上面的正则匹配不到，
     * 页面上就会出现 AICHAT_... 字样的"渲染中间产物"。
     *
     * 这种情况下代码块的正确内容是原始 markdown 文本，而不是 KaTeX HTML，
     * 因此把转义占位符还原成「转义后的原始片段」。
     */
    const escapedTokenRegex = new RegExp(`&lt;!--${prefix}_(MB|MI|CB|IC)_(\\d+)--&gt;`, 'g')
    const rawSources = { MB: blockMaths, MI: inlineMaths, CB: blockCodes, IC: inlineCodes }

    return result.replace(escapedTokenRegex, (match, kind, index) => {
        const source = rawSources[kind]?.[Number(index)]?.raw
        return escapeHtml(source ?? '')
    })
}

/* ───── 主渲染函数 ───── */

/**
 * 完整Markdown渲染管线：保护代码块/公式 → marked 解析 → 还原 公式HTML与高亮代码
 *
 * @param {string} markdownText
 * @param {{ cache?: boolean }} [options] 流式渲染时传 cache:false，
 *        避免把不断增长的中间态全文写入缓存。
 */
export async function renderMarkdown(markdownText, options = {}) {
    if (!markdownText) return ''

    const { cache = true } = options
    const text = ensureString(markdownText)

    if (cache) {
        const cached = cacheGet('markdown', text)
        if (cached !== null) return cached
    }

    try {
        const prepared = processMathExpressions(text)
        const html = marked.parse(prepared.text, {
            gfm: true,
            breaks: false,
            async: false
        })

        const finalHtml = restorePlaceholders(html, prepared)
        if (cache) cacheSet('markdown', text, finalHtml)
        return finalHtml
    } catch (error) {
        console.error('Markdown渲染错误:', error)
        return `<div class="error">渲染失败: ${escapeHtml(error.message)}</div>`
    }
}
