const fs = require('fs')
const path = require('path')

const DEFAULT_STATE = {
  mode: 'idle',          // idle | follow | goto
  targetPlayer: null,
  lastPos: null          // { x, y, z }
}

function getStateFile(botName) {
  if (!botName) return path.join(__dirname, 'bot_state.json')
  const safe = String(botName).toLowerCase().replace(/[^a-z0-9_]/g, '')
  return path.join(__dirname, `bot_state_${safe || 'bot'}.json`)
}

function loadState(botName) {
  try {
    const file = getStateFile(botName)
    if (!fs.existsSync(file)) return { ...DEFAULT_STATE }
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return { ...DEFAULT_STATE, ...data }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

function saveState(state, botName) {
  try {
    const file = getStateFile(botName)
    fs.writeFileSync(file, JSON.stringify(state, null, 2))
  } catch (err) {
    console.error('[STATE SAVE ERROR]', err.message)
  }
}

function setState(partial, botName) {
  const next = { ...loadState(botName), ...partial }
  saveState(next, botName)
  return next
}

function clearState(botName) {
  saveState({ ...DEFAULT_STATE }, botName)
}

module.exports = { loadState, saveState, setState, clearState }
