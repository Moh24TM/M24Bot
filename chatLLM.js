const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '.env') })

const PROVIDER = (process.env.LLM_PROVIDER || 'ollama').toLowerCase()

const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434/api/chat'
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'bonsai-2:2b'
const OLLAMA_NUM_CTX = Number(process.env.OLLAMA_NUM_CTX || 8192)
const OLLAMA_MAX_TOKENS = Number(process.env.OLLAMA_MAX_TOKENS || 90)

const GROQ_URL = process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions'
const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.1-8b-instant'
const GROQ_API_KEY = process.env.GROQ_API_KEY || ''

const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 12000)
const MAX_LEN = Number(process.env.MAX_REPLY_LENGTH || 240)
const BOT_NAME = process.env.MC_USERNAME || 'Ember'

const MAX_HISTORY_MESSAGES = Number(process.env.MAX_HISTORY_MESSAGES || 40)
const MAX_HISTORY_CHARS = Number(process.env.MAX_HISTORY_CHARS || 12000)

let conversationHistory = []
let llmQueue = Promise.resolve()

function sanitizeReply(text) {
  if (!text) return ''
  let out = String(text)
  out = out.replace(/[\s\S]*?<\/think>/gi, '')
  out = out.replace(/```[\s\S]*?```/g, '')
  out = out.replace(/[`*_#>~]/g, '')
  out = out.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
  out = out.replace(/\s+/g, ' ').trim()
  return out ? out.slice(0, MAX_LEN) : ''
}

function trimHistory() {
  while (conversationHistory.length > MAX_HISTORY_MESSAGES) conversationHistory.shift()
  while (conversationHistory.length && conversationHistory[0].role !== 'user') conversationHistory.shift()

  let totalChars = conversationHistory.reduce((sum, m) => sum + (m.content?.length || 0), 0)
  while (totalChars > MAX_HISTORY_CHARS && conversationHistory.length > 2) {
    const removed = conversationHistory.shift()
    totalChars -= (removed.content?.length || 0)
    if (conversationHistory.length && conversationHistory[0].role !== 'user') {
      const extra = conversationHistory.shift()
      totalChars -= (extra.content?.length || 0)
    }
  }
}

function clearHistory() { conversationHistory = [] }
function getHistorySize() {
  return {
    messages: conversationHistory.length,
    chars: conversationHistory.reduce((sum, m) => sum + (m.content?.length || 0), 0)
  }
}

async function askChatLLMInternal(playerName, message, botNameOverride) {
  const nameToUse = botNameOverride || BOT_NAME

  const systemPrompt =
    `You are ${nameToUse}, a friendly and witty Minecraft bot chatting in-game. ` +
    `Reply in the same language as the player (Arabic or English). ` +
    `Keep it very short (under 100 chars), natural. ` +
    `Plain text only, no JSON, no lists, no markdown, no emojis.`

  const userEntry = { role: 'user', content: `${playerName}: ${message}` }
  const requestMessages = [
    { role: 'system', content: systemPrompt },
    ...conversationHistory,
    userEntry
  ]

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    let rawReply = ''

    if (PROVIDER === 'groq') {
      if (!GROQ_API_KEY) throw new Error('GROQ_API_KEY missing')
      const res = await fetch(GROQ_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${GROQ_API_KEY}`
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: GROQ_MODEL,
          messages: requestMessages,
          temperature: 0.7,
          max_tokens: OLLAMA_MAX_TOKENS
        })
      })
      if (!res.ok) {
        const err = await res.text().catch(() => '')
        throw new Error(`Groq HTTP ${res.status}: ${err.slice(0, 120)}`)
      }
      const data = await res.json()
      rawReply = data.choices?.[0]?.message?.content || ''
    } else {
      const res = await fetch(OLLAMA_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: OLLAMA_MODEL,
          stream: false,
          think: false,
          keep_alive: -1,
          messages: requestMessages,
          options: {
            num_ctx: OLLAMA_NUM_CTX,
            num_predict: OLLAMA_MAX_TOKENS,
            temperature: 0.7,
            top_p: 0.8,
            presence_penalty: 1.5
          }
        })
      })
      if (!res.ok) {
        const err = await res.text().catch(() => '')
        throw new Error(`Ollama HTTP ${res.status}: ${err.slice(0, 120)}`)
      }
      const data = await res.json()
      rawReply = data.message?.content || ''
    }

    const reply = sanitizeReply(rawReply)
    if (!reply) return ''

    conversationHistory.push(userEntry)
    conversationHistory.push({ role: 'assistant', content: reply })
    trimHistory()

    return reply
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(`LLM timeout after ${TIMEOUT_MS}ms`)
    throw err
  } finally {
    clearTimeout(timer)
  }
}

// طابور تسلسلي: يمنع إرسال طلبين متزامنين إلى Ollama من عدة بوتات
function askChatLLM(playerName, message, botNameOverride) {
  const run = () => askChatLLMInternal(playerName, message, botNameOverride)
  const result = llmQueue.then(run, run)
  llmQueue = result.catch(() => {})
  return result
}

module.exports = { askChatLLM, clearHistory, getHistorySize }
