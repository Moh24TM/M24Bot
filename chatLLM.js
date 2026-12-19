require('dotenv').config()

const PROVIDER = process.env.LLM_PROVIDER || 'ollama'
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://localhost:11434/api/chat'
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'bonsai-2:2b'
const OLLAMA_NUM_CTX = Number(process.env.OLLAMA_NUM_CTX || 1024)
const OLLAMA_MAX_TOKENS = Number(process.env.OLLAMA_MAX_TOKENS || 90)

const GROQ_URL = process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions'
const GROQ_MODEL = process.env.GROQ_MODEL || 'llama-3.1-8b-instant'
const GROQ_API_KEY = process.env.GROQ_API_KEY || ''

const TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 12000)
const MAX_LEN = Number(process.env.MAX_REPLY_LENGTH || 240)
const BOT_NAME = process.env.MC_USERNAME || 'test'

function sanitizeReply(text) {
  if (!text) return ''
  // إزالة أي علامات Markdown أو أسطر متعددة وجعلها سطراً واحداً قصيراً
  return text
    .replace(/```[\s\S]*?```/g, '')
    .replace(/[`*_#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_LEN)
}

async function askChatLLM(playerName, message) {
  // برومبت قصير جداً + بدون ذاكرة (كل رسالة مستقلة)
  const systemPrompt =
    `You are ${BOT_NAME}, a Minecraft bot chatting in-game. ` +
    `Reply in the same language as the player (Arabic or English). ` +
    `Keep it very short (under 100 chars), natural, friendly/witty. ` +
    `Plain text only, no JSON, no lists, no markdown.`

  const messages = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: `${playerName}: ${message}` },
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
          'Authorization': `Bearer ${GROQ_API_KEY}`,
        },
        signal: controller.signal,
        body: JSON.stringify({
          model: GROQ_MODEL,
          messages,
          temperature: 0.6,
          max_tokens: 60,
        }),
      })

      if (!res.ok) {
        const err = await res.text().catch(() => '')
        throw new Error(`Groq HTTP ${res.status}: ${err.slice(0, 100)}`)
      }

      const data = await res.json()
      rawReply = data.choices?.[0]?.message?.content || ''
    } else {
      // Ollama Native /api/chat
      const res = await fetch(OLLAMA_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          model: OLLAMA_MODEL,
          stream: false,
          think: false,
          messages,
          options: {
            num_ctx: OLLAMA_NUM_CTX,
            num_predict: OLLAMA_MAX_TOKENS,
            temperature: 0.6,
          },
        }),
      })

      if (!res.ok) {
        const err = await res.text().catch(() => '')
        throw new Error(`Ollama HTTP ${res.status}: ${err.slice(0, 100)}`)
      }

      const data = await res.json()
      rawReply = data.message?.content || ''
    }

    return sanitizeReply(rawReply)
  } finally {
    clearTimeout(timer)
  }
}

module.exports = { askChatLLM }
