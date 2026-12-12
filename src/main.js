import './style.css'
import './code-style.css'
import './whale-girl-mount.js'
import { renderMarkdown } from './utils/markdown.js'

/* DOM 对象 */
const messageContainer = document.getElementById('message-container')
const inputBox = document.getElementById('input-box')
const submitButton = document.getElementById('submit-button')
const stopButton = document.getElementById('stop-button')
const newSessionButton = document.getElementById('new-session-button')
const thinkingToggle = document.getElementById('thinking-toggle')

/* 状态管理 */
let isSending = false
let currentAbortController = null
let currentLoadingIndicator = null

/* 思考模式默认开启（输入区开关缺省时的兜底值，与 index.html 中的 checked 保持一致） */
const DEFAULT_THINKING_ENABLED = true

/*
 * 流式渲染合并间隔（ms）。
 * SSE 可能每秒推送几十个 token；如果每个 token 都重新解析整条 markdown 并重建 DOM，
 * 成本会随回复长度平方增长。这里把同一时间窗口内的增量合并成一次渲染。
 */
const STREAM_RENDER_INTERVAL = 80

/* ───── 消息内容渲染 ───── */

/**
 * 渲染用户消息内容（纯文本，保留换行）
 */
async function renderUserMessageContent(element, content) {
    element.textContent = content
}

/**
 * 渲染Markdown内容到指定元素，失败时降级为纯文本
 *
 * @param {{ cache?: boolean }} [options] 流式渲染传 cache:false
 */
async function renderMarkdownContent(element, content, options = {}) {
    try {
        element.innerHTML = await renderMarkdown(content, options)
        element.classList.remove('plain-fallback')
    } catch (error) {
        console.error('Markdown渲染失败:', error)
        element.textContent = content
        element.classList.add('plain-fallback')
    }
}

/* ───── 对话历史管理 ───── */

/**
 * 从后端加载对话列表并渲染到侧边栏
 */
async function loadConversations() {
    try {
        const response = await fetch('/api/conversations')
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data = await response.json()
        if (data.success) {
            renderConversations(data.conversations)
        } else {
            showConversationsError('加载对话列表失败: ' + (data.error || '未知错误'))
        }
    } catch (error) {
        console.error('加载对话列表失败:', error)
        showConversationsError('加载对话列表失败，请刷新页面')
    }
}

/**
 * 加载指定对话的历史消息
 */
async function loadCurrentConversationMessages(conversationId) {
    try {
        const response = await fetch(`/api/chat/${conversationId}/messages`)
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const data = await response.json()
        if (data.success && data.messages) {
            await renderConversationMessages(data.messages)
        } else {
            throw new Error(data.error || '加载消息失败')
        }
    } catch (error) {
        console.error('加载对话消息失败:', error)
        addErrorMessage(`加载对话消息失败: ${error.message}`)
    }
}

/**
 * 将历史消息批量渲染到UI（仅展示，不触发发送）
 */
async function renderConversationMessages(messages) {
    const selectors = [
        '.user-message-container',
        '.assistant-message-container',
        '.reasoning-message-container',
        '.message-status',
        '.error-message'
    ].join(',')
    messageContainer.querySelectorAll(selectors).forEach(el => el.remove())

    if (!messages.length) {
        showWelcome()
        return
    }

    hideWelcome()
    for (const msg of messages) {
        if (msg.role === 'user') {
            await addUserMessageToUI(msg.content)
        } else if (msg.role === 'assistant') {
            if (msg.is_reasoning) {
                await addReasoningMessageToUI(msg.content)
            } else {
                await addAssistantMessage(msg.content)
            }
        }
    }

    messageContainer.scrollTop = messageContainer.scrollHeight
}

/**
 * 渲染对话列表到侧边栏
 */
function renderConversations(conversations) {
    const container = document.getElementById('chat-histories-container')
    container.innerHTML = ''

    if (conversations.length === 0) {
        const empty = document.createElement('div')
        empty.className = 'empty-history'
        empty.textContent = '暂无对话记录'
        container.appendChild(empty)
        return
    }

    conversations.forEach(conv => {
        const link = document.createElement('a')
        link.href = `/chat/${conv.id}`
        link.textContent = conv.title || '新对话'
        link.dataset.conversationId = conv.id

        link.addEventListener('click', async (e) => {
            e.preventDefault()
            if (isSending) {
                if (!confirm('正在生成回复，切换对话将中断本次生成，确定继续？')) {
                    return
                }
                await handleStop()
            }
            if (inputBox.value.trim() && !confirm('切换对话将丢失未发送内容，确定继续？')) {
                return
            }
            window.location.href = `/chat/${conv.id}`
        })

        container.appendChild(link)
    })

    highlightCurrentConversation()
}

/**
 * 高亮侧边栏中当前对话的链接，并将其滚动到可视范围内
 */
function highlightCurrentConversation() {
    const currentId = getCurrentConversationId()
    if (!currentId) return

    document.querySelectorAll('#chat-histories-container a').forEach(link => {
        const isActive = link.dataset.conversationId === currentId
        link.classList.toggle('active', isActive)
        if (isActive) {
            link.scrollIntoView({ block: 'nearest' })
        }
    })
}

/**
 * 在侧边栏显示错误信息
 */
function showConversationsError(message) {
    const container = document.getElementById('chat-histories-container')
    const error = document.createElement('div')
    error.className = 'error-message'
    error.textContent = message
    container.replaceChildren(error)
}

/* ───── 加载/错误状态UI ───── */

function showWelcome() {
    const welcome = document.getElementById('welcome')
    if (welcome) welcome.hidden = false
}

function hideWelcome() {
    const welcome = document.getElementById('welcome')
    if (welcome) welcome.hidden = true
}

/**
 * 显示"AI正在思考"加载指示器，并切换到发送中状态
 */
function showLoading() {
    removeLoadingIndicator()
    document.querySelectorAll('.retry-status').forEach(el => el.remove())

    const statusDiv = document.createElement('div')
    statusDiv.className = 'message-status'
    statusDiv.id = 'loading-indicator'
    statusDiv.innerHTML = 'AI正在思考<span class="loading-dots"></span>'

    messageContainer.appendChild(statusDiv)
    currentLoadingIndicator = statusDiv

    // 流式期间关闭 scroll-behavior:smooth：高频 scrollTop 赋值会不断重启平滑动画
    messageContainer.classList.add('is-streaming')

    setInputEnabled(false)
    if (stopButton) {
        stopButton.hidden = false
        stopButton.disabled = false
        stopButton.textContent = '停止'
    }

    scrollToBottom(messageContainer)
}

/**
 * 仅移除加载指示器，不恢复输入控件（流式内容已经开始输出时使用）
 */
function removeLoadingIndicator() {
    if (currentLoadingIndicator) {
        currentLoadingIndicator.remove()
        currentLoadingIndicator = null
    }
}

/**
 * 恢复输入控件，移除加载指示器
 */
function hideLoading() {
    removeLoadingIndicator()
    messageContainer.classList.remove('is-streaming')
    setInputEnabled(true)
    if (stopButton) {
        stopButton.hidden = true
        stopButton.disabled = true
    }
}

function setInputEnabled(enabled) {
    if (inputBox) inputBox.disabled = !enabled
    if (submitButton) submitButton.disabled = !enabled
    if (newSessionButton) newSessionButton.disabled = !enabled
}

/**
 * 在消息区展示一行轻量状态
 */
function showMessageStatus(message) {
    const statusDiv = document.createElement('div')
    statusDiv.className = 'message-status'
    statusDiv.textContent = message
    messageContainer.appendChild(statusDiv)
    scrollToBottom(messageContainer)
}

/**
 * 显示发送失败提示及重试按钮
 */
function showRetryButton(errorMessage, retryPayload) {
    document.querySelectorAll('.retry-status').forEach(el => el.remove())

    const errorDiv = document.createElement('div')
    errorDiv.className = 'message-status retry-status'

    const errorText = document.createElement('span')
    errorText.textContent = `发送失败: ${errorMessage}`

    const retryButton = document.createElement('button')
    retryButton.className = 'retry-button'
    retryButton.textContent = '重试'
    retryButton.onclick = () => {
        errorDiv.remove()
        sendMessage(retryPayload)
    }

    errorDiv.appendChild(errorText)
    errorDiv.appendChild(retryButton)
    messageContainer.appendChild(errorDiv)

    scrollToBottom(messageContainer)
}

/**
 * 添加错误消息到消息列表
 */
function addErrorMessage(content) {
    const errorDiv = document.createElement('div')
    errorDiv.className = 'error-message'
    errorDiv.textContent = `错误: ${content}`
    messageContainer.appendChild(errorDiv)
    scrollToBottom(messageContainer)
}

/* ───── 消息发送 ───── */

/**
 * 处理新用户消息：先渲染用户气泡，再发起请求。
 * 返回 true 表示已接收并开始发送，false 表示被拒绝。
 */
async function handleUserMessage(content, options = {}) {
    if (isSending) {
        console.warn('已有消息正在发送，请等待')
        return false
    }

    const conversationId = getCurrentConversationId()
    if (!conversationId) {
        addErrorMessage('未找到对话ID，请先创建或选择对话')
        return false
    }

    const thinking = options.thinking ?? (thinkingToggle ? thinkingToggle.checked : DEFAULT_THINKING_ENABLED)
    const clientMessageId = options.clientMessageId || createClientMessageId()

    await addUserMessageToUI(content)
    sendMessage({ content, thinking, clientMessageId })

    return true
}

function createClientMessageId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID()
    }
    return `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

/**
 * 将用户消息添加到UI（仅DOM操作，不发送）
 */
async function addUserMessageToUI(content) {
    hideWelcome()

    const container = document.createElement('div')
    container.className = 'user-message-container'
    const messageDiv = document.createElement('div')
    messageDiv.className = 'user-message'
    await renderUserMessageContent(messageDiv, content)
    container.appendChild(messageDiv)
    messageContainer.appendChild(container)
    scrollToBottom(messageContainer)
}

/**
 * 将助手消息添加到UI（仅DOM操作）
 */
async function addAssistantMessage(content) {
    hideWelcome()

    const container = document.createElement('div')
    container.className = 'assistant-message-container'

    const messageDiv = document.createElement('div')
    messageDiv.className = 'assistant-message markdown-body'
    await renderMarkdownContent(messageDiv, content)

    container.appendChild(messageDiv)
    messageContainer.appendChild(container)
    scrollToBottom(messageContainer)
}

/**
 * 将思考消息添加到UI（默认折叠，用于历史消息）
 */
async function addReasoningMessageToUI(content) {
    hideWelcome()
    const view = createReasoningMessage()
    await renderMarkdownContent(view.messageDiv, content)
}

/**
 * 发送消息到后端（流式响应）
 */
async function sendMessage({ content, thinking, clientMessageId }) {
    if (isSending) {
        console.warn('已有消息正在发送，请等待')
        return
    }

    const conversationId = getCurrentConversationId()
    if (!conversationId) {
        addErrorMessage('未找到对话ID，请先创建或选择对话')
        return
    }

    isSending = true
    currentAbortController = new AbortController()
    showLoading()

    try {
        const makeRequest = () => fetch('/api/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                conversation_id: conversationId,
                message: content,
                thinking: thinking,
                client_message_id: clientMessageId
            }),
            signal: currentAbortController.signal
        })

        let response = await makeRequest()

        // 上一轮回复可能刚结束、后端还在保存；短暂等待后自动重试一次
        if (response.status === 409) {
            await new Promise(resolve => setTimeout(resolve, 400))
            response = await makeRequest()
        }

        if (!response.ok) {
            let detail = ''
            try {
                const errorData = await response.json()
                detail = errorData.error || ''
            } catch {
                detail = await response.text()
            }
            throw new Error(detail || `HTTP错误 ${response.status}`)
        }

        await processStreamResponse(response, thinking)
        // 回复结束后刷新侧边栏标题（首次回复会生成对话标题）
        loadConversations()
    } catch (error) {
        if (error.name === 'AbortError') {
            showMessageStatus('已停止生成')
        } else {
            console.error('发送消息失败:', error)
            // 移除本次失败请求已经画出来的半截回复，避免重试后出现两段回答
            messageContainer.querySelectorAll('.streaming-message').forEach(el => el.remove())
            showRetryButton(error.message, { content, thinking, clientMessageId })
        }
    } finally {
        isSending = false
        currentAbortController = null
        hideLoading()
    }
}

/**
 * 停止当前生成：先通知后端（后端会保存已生成的部分内容），再断开前端流
 */
async function handleStop() {
    if (!isSending || !currentAbortController) return

    if (stopButton) {
        stopButton.disabled = true
        stopButton.textContent = '停止中...'
    }

    const conversationId = getCurrentConversationId()
    if (conversationId) {
        try {
            await fetch('/api/stop', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ conversation_id: conversationId })
            })
        } catch (error) {
            console.warn('通知后端停止失败，将直接断开连接:', error)
        }
    }

    // 后端正常结束时会发送 done；这里 abort 只是兜底，避免前端一直等待
    currentAbortController?.abort()
}

/* ───── 输入事件处理 ───── */

function autoResizeInput() {
    inputBox.style.height = 'auto'
    inputBox.style.height = Math.min(inputBox.scrollHeight, 220) + 'px'
}

/**
 * 统一的发送处理逻辑（键盘Enter和按钮点击共用）
 */
async function handleSendAction() {
    if (isSending) return

    const content = inputBox.value.trim()
    if (!content) return

    const accepted = await handleUserMessage(content)
    if (accepted) {
        inputBox.value = ''
        autoResizeInput()
    }
}

inputBox.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        handleSendAction()
    }
})

inputBox.addEventListener('input', autoResizeInput)

submitButton.addEventListener('click', (event) => {
    event.preventDefault()
    handleSendAction()
})

stopButton.addEventListener('click', (event) => {
    event.preventDefault()
    handleStop()
})

/* ───── 新对话 ───── */

/**
 * 创建新对话并重定向到其页面
 */
async function createAndRedirectToNewConversation() {
    try {
        const response = await fetch('/api/newsession', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ timestamp: Date.now() })
        })

        if (!response.ok) {
            throw new Error(`HTTP错误 ${response.status}`)
        }

        const result = await response.json()
        if (result.uuid) {
            window.location.href = `/chat/${result.uuid}`
        } else {
            throw new Error('服务端未返回对话ID')
        }
    } catch (error) {
        console.error('自动创建对话失败:', error)
        addErrorMessage(`无法创建新对话: ${error.message}`)
    }
}

newSessionButton.addEventListener('click', async (event) => {
    event.preventDefault()
    if (isSending && !confirm('正在生成回复，开启新对话将中断本次生成，确定继续？')) {
        return
    }
    if (inputBox.value.trim() && !confirm('开启新对话将丢失未发送内容，确定继续？')) {
        return
    }
    await createAndRedirectToNewConversation()
})

/* ───── 工具函数 ───── */

/**
 * 从当前URL路径中提取对话UUID
 */
function getCurrentConversationId() {
    const match = window.location.pathname.match(/\/chat\/([a-f0-9-]+)/)
    return match ? match[1] : null
}

/**
 * 判断元素是否滚动到接近底部
 */
function isScrolledToBottom(element) {
    const { scrollTop, scrollHeight, clientHeight } = element
    return scrollTop + clientHeight >= scrollHeight - 70
}

/**
 * 滚动容器到底部（仅当用户没有主动上翻时）
 */
function scrollToBottom(element) {
    if (isScrolledToBottom(element)) {
        element.scrollTop = element.scrollHeight
    }
}

/* ───── 流式响应处理 ───── */

/**
 * 处理SSE流式响应，实时更新UI。
 * 使用行缓冲 + streaming TextDecoder，避免网络分片把一行 JSON 拆坏。
 */
async function processStreamResponse(response, thinkingEnabled) {
    const reader = response.body.getReader()
    const decoder = new TextDecoder('utf-8', { stream: true })
    let buffer = ''
    let assistantContent = ''
    let reasoningContent = ''
    let assistantMessageDiv = null
    let reasoningView = null
    let isFirstChunk = true
    let hasReceivedContent = false
    let sawDone = false
    let sawError = false

    /* 流式渲染状态 */
    let lastRenderedAssistantContent = ''
    let renderedReasoningChars = 0
    let reasoningFinalized = false
    let renderTimer = null
    let renderPromise = null
    let lastRenderAt = 0
    let streamClosed = false

    /*
     * 是否继续跟随到底部。
     * 不能每次渲染后重新判断 isScrolledToBottom：合并渲染时一帧内容可能长高很多，
     * 判断会被误判成"用户上翻了"，导致自动滚动提前停住。
     * 这里只在用户真正触发 scroll 时更新，内容增长本身不改变跟随状态。
     */
    let followBottom = true
    const handleUserScroll = () => {
        followBottom = isScrolledToBottom(messageContainer)
    }
    messageContainer.addEventListener('scroll', handleUserScroll, { passive: true })

    /**
     * 思考过程流式阶段只追加纯文本节点：
     * 解析 markdown + KaTeX 的成本远高于纯文本，而思考框只有 132px 高，
     * 结束时再完整渲染一次 markdown 即可。
     */
    function appendPendingReasoningText() {
        if (!reasoningView || !reasoningView.thinking || reasoningFinalized) return false
        if (renderedReasoningChars >= reasoningContent.length) return false

        const pending = reasoningContent.slice(renderedReasoningChars)
        reasoningView.messageDiv.appendChild(document.createTextNode(pending))
        renderedReasoningChars = reasoningContent.length
        return true
    }

    /**
     * 合并渲染：同一时间窗口内只跑一次，避免每个 SSE chunk 都重建整条消息。
     * DOM 写入集中完成后，再一次性读取布局并滚动，减少强制同步布局。
     */
    async function renderPending() {
        if (streamClosed) return
        renderTimer = null
        lastRenderAt = performance.now()

        const appendedReasoning = appendPendingReasoningText()
        let renderedAssistant = false

        if (assistantMessageDiv && assistantContent !== lastRenderedAssistantContent) {
            lastRenderedAssistantContent = assistantContent
            await renderMarkdownContent(assistantMessageDiv, assistantContent, { cache: false })
            renderedAssistant = true
        }

        if (!appendedReasoning && !renderedAssistant) return

        // 集中读取一次布局（此时本轮的 DOM 写入已全部完成）
        const reasoningArea = appendedReasoning ? reasoningView.contentContainer : null
        const reasoningScrollHeight = reasoningArea ? reasoningArea.scrollHeight : 0
        const hasOverflow = reasoningArea
            ? reasoningScrollHeight > reasoningArea.clientHeight + 1
            : false

        // 集中写入
        if (reasoningArea) {
            reasoningArea.classList.toggle('has-overflow', hasOverflow)
            reasoningArea.scrollTop = reasoningScrollHeight
        }
        if (followBottom) {
            messageContainer.scrollTop = messageContainer.scrollHeight
        }
    }

    function scheduleRender() {
        if (streamClosed || renderTimer !== null) return

        const wait = Math.max(0, STREAM_RENDER_INTERVAL - (performance.now() - lastRenderAt))
        renderTimer = setTimeout(() => {
            renderTimer = null
            renderPromise = renderPending()
                .catch(error => console.error('流式渲染失败:', error))
                .finally(() => { renderPromise = null })
        }, wait)
    }

    /** 思考结束：把完整思考内容渲染一次 markdown，再折叠 */
    async function finalizeReasoning() {
        if (!reasoningView || reasoningFinalized) return
        reasoningFinalized = true

        // 取消尚未执行的合并渲染，避免它往即将被整体替换的纯文本 DOM 里追加内容
        if (renderTimer !== null) {
            clearTimeout(renderTimer)
            renderTimer = null
        }

        reasoningView.messageDiv.classList.remove('streaming-plain')
        if (reasoningView.thinking) {
            await renderMarkdownContent(reasoningView.messageDiv, reasoningContent, { cache: false })
        }
        reasoningView.finish()
    }

    /** 流结束（正常/停止/出错）时补最后一帧，保证 DOM 与完整内容一致 */
    async function finalizeStream() {
        if (streamClosed) return
        streamClosed = true

        // 正常结束/出错/中断都在这里统一清掉流式标记
        messageContainer.querySelectorAll('.streaming-message').forEach(el => el.classList.remove('streaming-message'))

        if (renderTimer !== null) {
            clearTimeout(renderTimer)
            renderTimer = null
        }

        // 等正在进行的合并渲染结束，避免它在最终滚动之后才写入 DOM
        if (renderPromise) {
            await renderPromise
            renderPromise = null
        }

        await finalizeReasoning()

        // 只有最后一帧还没渲染时才补渲染，避免内容已完整时再整体重建一次 DOM
        if (assistantMessageDiv && assistantContent !== lastRenderedAssistantContent) {
            lastRenderedAssistantContent = assistantContent
            await renderMarkdownContent(assistantMessageDiv, assistantContent, { cache: false })
        }

        if (followBottom) {
            messageContainer.scrollTop = messageContainer.scrollHeight
        }

        messageContainer.removeEventListener('scroll', handleUserScroll)
    }

    const handleData = async (data) => {
        if (data.success === false) {
            sawError = true
            messageContainer.querySelectorAll('.streaming-message').forEach(el => el.classList.remove('streaming-message'))
            addErrorMessage(data.message || '未知错误')
            return 'error'
        }

        if (data.done) {
            sawDone = true
            messageContainer.querySelectorAll('.streaming-message').forEach(el => el.classList.remove('streaming-message'))
            if (data.cancelled) {
                showMessageStatus('已停止生成')
            }
            return 'done'
        }

        const delta = typeof data.message_delta === 'string' ? data.message_delta : ''
        if (!delta) return null

        if (!hasReceivedContent) {
            removeLoadingIndicator()
            hasReceivedContent = true
        }

        if (data.reasoning) {
            reasoningContent += delta
            if (thinkingEnabled) {
                if (!reasoningView) {
                    reasoningView = createReasoningMessage({ streaming: true })
                }
                scheduleRender()
            }
        } else {
            // 正文开始输出说明思考已结束：先把完整思考过程渲染并折叠
            await finalizeReasoning()

            assistantContent += delta
            if (isFirstChunk) {
                assistantMessageDiv = createAssistantMessage({ streaming: true })
                isFirstChunk = false
                // 首帧立即渲染，避免先闪出一个空白气泡
                lastRenderedAssistantContent = assistantContent
                await renderMarkdownContent(assistantMessageDiv, assistantContent, { cache: false })
                lastRenderAt = performance.now()
                scrollToBottom(messageContainer)
            } else {
                scheduleRender()
            }
        }

        return null
    }

    const processCompleteLines = async () => {
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const line of lines) {
            if (!line.startsWith('data: ')) continue

            const dataStr = line.slice(6).trim()
            if (!dataStr) continue

            try {
                const data = JSON.parse(dataStr)
                const result = await handleData(data)
                if (result === 'done' || result === 'error') {
                    return result
                }
            } catch (error) {
                console.error('解析SSE数据失败:', error, line)
            }
        }
        return null
    }

    try {
        while (true) {
            const { done, value } = await reader.read()
            if (done) break

            buffer += decoder.decode(value, { stream: true })
            const result = await processCompleteLines()
            if (result === 'done' || result === 'error') break
        }

        // 服务端结束流时，把 decoder 中剩余的字节刷出来
        buffer += decoder.decode()
        await processCompleteLines()

        if (!sawDone && !sawError) {
            showMessageStatus('连接意外结束')
        }
    } catch (error) {
        if (error.name !== 'AbortError') {
            console.error('读取流式响应失败:', error)
            addErrorMessage(`流式响应处理失败: ${error.message}`)
        }
        throw error
    } finally {
        reader.releaseLock()
        // 生成被停止或连接异常时，也要把思考过程收起来，并补上最后一帧
        try {
            await finalizeStream()
        } catch (error) {
            console.error('流式收尾渲染失败:', error)
        }
    }
}

/**
 * 创建助手消息容器DOM，追加到消息列表
 */
function createAssistantMessage({ streaming = false } = {}) {
    hideWelcome()

    const container = document.createElement('div')
    container.className = 'assistant-message-container'
    if (streaming) container.classList.add('streaming-message')

    const messageDiv = document.createElement('div')
    messageDiv.className = 'assistant-message markdown-body'

    container.appendChild(messageDiv)
    messageContainer.appendChild(container)

    return messageDiv
}

/**
 * 创建可折叠的思考过程视图，追加到消息列表
 *
 * - streaming=true（思考中）：标题显示"正在思考"，内容区固定高度、自动滚动到最新一段
 * - 思考结束：调用 view.finish() 自动折叠，标题变为"已思考（用时 X 秒）"
 * - streaming=false（历史消息）：默认折叠
 *
 * @returns {{container: HTMLElement, contentContainer: HTMLElement, messageDiv: HTMLElement,
 *            thinking: boolean, finish: () => void}}
 */
function createReasoningMessage({ streaming = false } = {}) {
    hideWelcome()

    const container = document.createElement('div')
    container.className = 'reasoning-message-container'
    if (streaming) container.classList.add('streaming-message')

    const header = document.createElement('div')
    header.className = 'reasoning-header'
    header.setAttribute('role', 'button')
    header.tabIndex = 0

    const title = document.createElement('span')
    title.className = 'reasoning-title'

    const arrow = document.createElement('span')
    arrow.className = 'reasoning-arrow'
    arrow.setAttribute('aria-hidden', 'true')

    header.appendChild(title)
    header.appendChild(arrow)

    const contentContainer = document.createElement('div')
    contentContainer.className = 'reasoning-content'

    const messageDiv = document.createElement('div')
    messageDiv.className = 'reasoning-message markdown-body'
    // 思考中先以纯文本流式展示，结束时再渲染一次 markdown
    if (streaming) messageDiv.classList.add('streaming-plain')
    contentContainer.appendChild(messageDiv)

    container.appendChild(header)
    container.appendChild(contentContainer)
    messageContainer.appendChild(container)
    scrollToBottom(messageContainer)

    const startedAt = Date.now()
    let thinking = streaming

    const view = {
        container,
        contentContainer,
        messageDiv,
        get thinking() {
            return thinking
        },
        /** 结束思考：自动折叠并显示本次思考耗时（可重复调用） */
        finish() {
            if (!thinking) return
            thinking = false
            messageDiv.classList.remove('streaming-plain')
            container.classList.remove('is-thinking')
            contentContainer.classList.remove('has-overflow')
            title.textContent = `已思考（用时 ${formatDuration(Date.now() - startedAt)}）`
            setCollapsed(true)
        }
    }

    function setCollapsed(collapsed) {
        container.classList.toggle('collapsed', collapsed)
        header.setAttribute('aria-expanded', collapsed ? 'false' : 'true')
    }

    function toggle() {
        // 思考中固定展开，避免流式内容被折叠起来看不到
        if (thinking) return
        setCollapsed(!container.classList.contains('collapsed'))
    }

    header.addEventListener('click', toggle)
    header.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            toggle()
        }
    })

    container.classList.toggle('is-thinking', thinking)
    title.textContent = thinking ? '正在思考' : '已思考'
    setCollapsed(!thinking)

    return view
}

/**
 * 把毫秒时长转成"X 秒 / X 分 Y 秒"文案（不足 1 秒按 1 秒算，避免出现"用时 0 秒"）
 */
function formatDuration(ms) {
    const seconds = Math.max(1, Math.round(ms / 1000))
    if (seconds < 60) return `${seconds} 秒`

    const minutes = Math.floor(seconds / 60)
    const rest = seconds % 60
    return rest ? `${minutes} 分 ${rest} 秒` : `${minutes} 分`
}

/* ───── 页面初始化 ───── */

document.addEventListener('DOMContentLoaded', () => {
    const currentPath = window.location.pathname

    if (currentPath === '/' || currentPath === '/index.html') {
        createAndRedirectToNewConversation()
    } else {
        loadConversations()

        const currentId = getCurrentConversationId()
        if (currentId) {
            loadCurrentConversationMessages(currentId)
        }
    }
})
