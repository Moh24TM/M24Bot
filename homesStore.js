const fs = require('fs')
const path = require('path')

const HOMES_FILE = path.join(__dirname, 'homes.json')

function loadHomes() {
  try {
    if (!fs.existsSync(HOMES_FILE)) return {}
    const data = JSON.parse(fs.readFileSync(HOMES_FILE, 'utf8'))
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

function saveHomes(homes) {
  try {
    fs.writeFileSync(HOMES_FILE, JSON.stringify(homes, null, 2))
  } catch (err) {
    console.error('[HOMES SAVE ERROR]', err.message)
  }
}

function normalizeName(name) {
  return String(name || 'home').trim().toLowerCase().replace(/[^a-z0-9_]/g, '') || 'home'
}

function setHome(name, pos) {
  const homes = loadHomes()
  const key = normalizeName(name)
  homes[key] = {
    x: Math.round(pos.x * 10) / 10,
    y: Math.round(pos.y * 10) / 10,
    z: Math.round(pos.z * 10) / 10
  }
  saveHomes(homes)
  return { name: key, pos: homes[key] }
}

function getHome(name) {
  const homes = loadHomes()
  const key = normalizeName(name)
  return homes[key] ? { name: key, pos: homes[key] } : null
}

function deleteHome(name) {
  const homes = loadHomes()
  const key = normalizeName(name)
  if (!homes[key]) return false
  delete homes[key]
  saveHomes(homes)
  return true
}

function listHomes() {
  const homes = loadHomes()
  return Object.entries(homes).map(([name, pos]) => ({ name, pos }))
}

module.exports = { setHome, getHome, deleteHome, listHomes, normalizeName }
