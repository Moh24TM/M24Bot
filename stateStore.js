const fs = require('fs')
const path = require('path')

const STATE_FILE = path.join(__dirname, 'bot_state.json')

const DEFAULT_STATE = {
  mode: 'idle',          // idle | follow | goto
  targetPlayer: null,
  lastPos: null          // { x, y, z }
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return { ...DEFAULT_STATE }
    const data = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    return { ...DEFAULT_STATE, ...data }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

function saveState(state) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))
  } catch (err) {
    console.error('[STATE SAVE ERROR]', err.message)
  }
}

function setState(partial) {
  const next = { ...loadState(), ...partial }
  saveState(next)
  return next
}

function clearState() {
  saveState({ ...DEFAULT_STATE })
}

module.exports = { loadState, saveState, setState, clearState }
