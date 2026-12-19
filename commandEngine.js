const fs = require('fs')
const path = require('path')

const OWNER_NAMES = (process.env.OWNER_NAMES || '')
  .split(',')
  .map(s => s.trim().toLowerCase())
  .filter(Boolean)

const COMMANDS_PATH = path.join(__dirname, 'commands.json')
const COMMANDS = JSON.parse(fs.readFileSync(COMMANDS_PATH, 'utf8'))

function isOwner(username) {
  return OWNER_NAMES.includes(String(username || '').toLowerCase())
}

function normalize(text) {
  return String(text || '')
    .trim()
    .toLowerCase()
    .replace(/[!?.,;:]+$/g, '')
    .replace(/\s+/g, ' ')
}

function buildResult(cmd, target, arg1, arg2, arg3, senderName) {
  let reply = cmd.reply || ''
  reply = reply
    .replace(/\{target\}/g, target || senderName || '')
    .replace(/\{arg\}/g, arg1 || '')
    .replace(/\{arg2\}/g, arg2 || '')
    .replace(/\{arg3\}/g, arg3 || '')

  return {
    matched: true,
    id: cmd.id,
    action: cmd.action,
    status: cmd.status || 'active',
    target: target || null,
    arg: arg1 || null,
    arg2: arg2 || null,
    arg3: arg3 || null,
    reply,
  }
}

function matchCommand(rawText, senderName) {
  const text = normalize(rawText)

  for (const cmd of COMMANDS) {
    for (const pattern of cmd.patterns) {
      if (!pattern.startsWith('^') && pattern === text) {
        const target = cmd.needsTarget ? senderName : null
        return buildResult(cmd, target, null, null, null, senderName)
      }

      if (pattern.startsWith('^')) {
        const re = new RegExp(pattern, 'i')
        const m = text.match(re)
        if (m) {
          const arg1 = m[1] !== undefined ? m[1] : null
          const arg2 = m[2] !== undefined ? m[2] : null
          const arg3 = m[3] !== undefined ? m[3] : null
          const target = cmd.needsTarget ? (arg1 || senderName) : (arg1 || null)
          return buildResult(cmd, target, arg1, arg2, arg3, senderName)
        }
      }
    }
  }

  return { matched: false }
}

module.exports = { isOwner, matchCommand }
