// botRegistry.js — تتبع البوتات المُدارة + إدارة نزالات البوتات (Duels)
const activeBots = new Map()
const managedNames = new Set()
const activeDuels = new Map() // key: "a|b" (lowercase sorted) -> { a, b, until }
let mainBotName = null

function registerBot(bot, isMain = false) {
  if (!bot || !bot.username) return
  const key = bot.username.toLowerCase()
  activeBots.set(key, bot)
  managedNames.add(key)
  if (isMain) mainBotName = key
}

function unregisterActive(botOrName) {
  const name = typeof botOrName === 'string' ? botOrName : botOrName?.username
  if (!name) return
  activeBots.delete(name.toLowerCase())
}

function removeManagedName(name) {
  if (!name) return
  managedNames.delete(String(name).toLowerCase())
}

function isManagedBot(name) {
  return managedNames.has(String(name || '').toLowerCase())
}

function getManagedNames() {
  return Array.from(managedNames)
}

function getActiveBot(name) {
  return activeBots.get(String(name || '').toLowerCase()) || null
}

function getAllActiveBots() {
  return Array.from(activeBots.values())
}

function getMainBot() {
  if (!mainBotName) return null
  return activeBots.get(mainBotName) || null
}

function getMainBotName() {
  return mainBotName
}

// ================= DUEL MANAGEMENT =================
function duelKey(a, b) {
  const x = String(a || '').toLowerCase()
  const y = String(b || '').toLowerCase()
  return x < y ? `${x}|${y}` : `${y}|${x}`
}

function registerDuel(a, b, durationMs) {
  const key = duelKey(a, b)
  const until = Date.now() + durationMs
  activeDuels.set(key, {
    a: String(a).toLowerCase(),
    b: String(b).toLowerCase(),
    until
  })
  return until
}

function endDuel(a, b) {
  activeDuels.delete(duelKey(a, b))
}

function endAllDuels() {
  const list = Array.from(activeDuels.values())
  activeDuels.clear()
  return list
}

function cleanupExpiredDuels() {
  const now = Date.now()
  for (const [key, d] of activeDuels.entries()) {
    if (d.until <= now) activeDuels.delete(key)
  }
}

function getDuelFor(name) {
  cleanupExpiredDuels()
  const n = String(name || '').toLowerCase()
  for (const d of activeDuels.values()) {
    if (d.a === n) return { ...d, opponent: d.b }
    if (d.b === n) return { ...d, opponent: d.a }
  }
  return null
}

function areInDuel(a, b) {
  const d = activeDuels.get(duelKey(a, b))
  if (!d) return false
  if (d.until <= Date.now()) {
    activeDuels.delete(duelKey(a, b))
    return false
  }
  return true
}

module.exports = {
  registerBot,
  unregisterActive,
  removeManagedName,
  isManagedBot,
  getManagedNames,
  getActiveBot,
  getAllActiveBots,
  getMainBot,
  getMainBotName,
  registerDuel,
  endDuel,
  endAllDuels,
  cleanupExpiredDuels,
  getDuelFor,
  areInDuel
}
