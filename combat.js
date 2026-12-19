const { Vec3 } = require('vec3')
const { goals } = require('mineflayer-pathfinder')
const { GoalFollow, GoalNear } = goals
const { autoEquipBestArmor } = require('./armor')
const { autoEquipTotem, getOffhandItem, isTotem } = require('./totem')

const HOSTILE_MOBS = new Set([
  'zombie', 'skeleton', 'creeper', 'spider', 'enderman', 'witch', 'drowned', 'husk',
  'stray', 'pillager', 'vindicator', 'ravager', 'phantom', 'slime', 'magma_cube',
  'blaze', 'hoglin', 'zoglin', 'cave_spider', 'silverfish', 'vex', 'guardian',
  'elder_guardian', 'wither_skeleton', 'piglin_brute', 'breeze', 'bogged', 'zombie_villager'
])

const OWNER_NAMES = (process.env.OWNER_NAMES || '')
  .split(',')
  .map(s => s.trim().toLowerCase())
  .filter(Boolean)

const TIER_ORDER = ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden']

const FOOD_SCORE = [
  'enchanted_golden_apple', 'golden_apple', 'cooked_beef', 'cooked_porkchop',
  'cooked_mutton', 'cooked_salmon', 'cooked_chicken', 'cooked_cod',
  'bread', 'baked_potato', 'apple', 'carrot', 'melon_slice', 'sweet_berries',
  'beef', 'porkchop', 'chicken', 'mutton', 'cod', 'salmon', 'potato'
]

const COMBAT_EAT_HP_PERCENT = Number(process.env.COMBAT_EAT_HP_PERCENT || 35)
const AUTO_EAT_COOLDOWN_MS = Number(process.env.AUTO_EAT_COOLDOWN_MS || 3000)

let lastAttackAt = 0
let lastWeaponName = ''
let lastAutoEatAt = 0
let isAutoEating = false
let eatLockUntil = 0

function isOwner(name) {
  return OWNER_NAMES.includes(String(name || '').toLowerCase())
}

function weaponScore(name) {
  let score = 0
  const idx = TIER_ORDER.findIndex(t => name.startsWith(t))
  if (idx !== -1) score += (TIER_ORDER.length - idx) * 10
  if (name.endsWith('_sword')) score += 5
  else if (name.endsWith('_axe')) score += 4
  else if (name.endsWith('_trident')) score += 6
  else if (name.endsWith('_pickaxe')) score += 2
  return score
}

function getWeaponCooldownMs(name) {
  if (!name) return 650
  if (name.endsWith('_sword')) return 650
  if (name.endsWith('_axe')) return 1000
  if (name.endsWith('_trident')) return 900
  if (name.endsWith('_pickaxe')) return 850
  return 700
}

async function equipBestWeapon(bot) {
  // لا نبدل السلاح أثناء الأكل أو في نافذة القفل القصيرة بعده
  if (isAutoEating || Date.now() < eatLockUntil) return null

  const items = bot.inventory.items().filter(i =>
    i.name.endsWith('_sword') ||
    i.name.endsWith('_axe') ||
    i.name.endsWith('_trident') ||
    i.name.endsWith('_pickaxe')
  )
  if (!items.length) return null
  items.sort((a, b) => weaponScore(b.name) - weaponScore(a.name))
  const best = items[0]
  try {
    await bot.equip(best, 'hand')
    return best
  } catch {
    return null
  }
}

function findBestFoodItem(bot, allowGoldenOnlyWhenFull = false) {
  const items = bot.inventory.items()
  if (!items.length) return null

  const isGolden = (name) =>
    name === 'golden_apple' || name === 'enchanted_golden_apple'

  const isFullHunger = (bot.food ?? 20) >= 20

  const candidates = items.filter(it => {
    const knownFood = bot.registry.foodsByName?.[it.name]
    const inScore = FOOD_SCORE.includes(it.name)
    if (!knownFood && !inScore) return false

    if (isFullHunger) {
      if (allowGoldenOnlyWhenFull) return isGolden(it.name)
      return false
    }
    return true
  })

  if (!candidates.length) return null

  candidates.sort((a, b) => {
    const ia = FOOD_SCORE.indexOf(a.name)
    const ib = FOOD_SCORE.indexOf(b.name)
    const sa = ia === -1 ? 999 : ia
    const sb = ib === -1 ? 999 : ib
    return sa - sb
  })

  return candidates[0]
}

async function eatBestFood(bot) {
  const items = bot.inventory.items()
  if (!items.length) return 'Inventory is empty.'

  const best = findBestFoodItem(bot, false)
  if (!best) {
    if ((bot.food ?? 20) >= 20) {
      const golden = findBestFoodItem(bot, true)
      if (!golden) return 'Food bar is full and no golden apple.'
      try {
        await bot.equip(golden, 'hand')
        await bot.consume()
        return `Ate ${golden.name}.`
      } catch {
        return `Could not eat ${golden.name}.`
      }
    }
    return 'I have no food.'
  }

  try {
    await bot.equip(best, 'hand')
    await bot.consume()
    return `Ate ${best.name}.`
  } catch {
    return `Could not eat ${best.name}.`
  }
}

async function autoEatIfLow(bot, opts = {}) {
  const threshold = opts.healthPercent ?? COMBAT_EAT_HP_PERCENT
  const hp = bot.health ?? 20
  const hpPercent = (hp / 20) * 100

  if (hpPercent > threshold) return false
  if (isAutoEating) return true

  const now = Date.now()
  if (now - lastAutoEatAt < AUTO_EAT_COOLDOWN_MS) return false

  const food = findBestFoodItem(bot, true)
  if (!food) return false

  isAutoEating = true
  eatLockUntil = Date.now() + 3000

  try {
    // إيقاف الحركة لمنع إلغاء الأكل
    try {
      bot.pathfinder.setGoal(null)
      bot.clearControlStates()
    } catch {}

    await bot.waitForTicks(2)
    await bot.equip(food, 'hand')
    await bot.waitForTicks(2)

    await Promise.race([
      bot.consume(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('EAT_TIMEOUT')), 2200))
    ])

    lastAutoEatAt = Date.now()
    eatLockUntil = Date.now() + 150
    return true
  } catch {
    // إذا انقطع الأكل (ضرر/حركة) نمنحه تأخيراً بسيطاً ثم يعيد المحاولة في الدورة القادمة
    eatLockUntil = Date.now() + 150
    return false
  } finally {
    isAutoEating = false
  }
}

function getPlayerEntityByName(bot, name) {
  if (!name) return null
  const target = String(name).toLowerCase()
  for (const [n, p] of Object.entries(bot.players)) {
    if (n.toLowerCase() === target && p.entity && p.entity.isValid) {
      return p.entity
    }
  }
  return null
}

function findNearestHostileMob(bot, radius) {
  const pos = bot.entity.position
  let best = null
  let bestD = Infinity
  for (const e of Object.values(bot.entities)) {
    if (!e || !e.position || !e.isValid) continue
    if (!HOSTILE_MOBS.has(e.name)) continue
    const d = e.position.distanceTo(pos)
    if (d <= radius && d < bestD) {
      bestD = d
      best = e
    }
  }
  return best
}

function findNearestNonOwnerPlayer(bot, radius, ownerName, centerPos) {
  const pos = centerPos || bot.entity.position
  let best = null
  let bestD = Infinity
  for (const [name, p] of Object.entries(bot.players)) {
    if (name === bot.username) continue
    if (isOwner(name) || (ownerName && name.toLowerCase() === ownerName.toLowerCase())) continue
    if (!p.entity || !p.entity.isValid) continue
    const d = p.entity.position.distanceTo(pos)
    if (d <= radius && d < bestD) {
      bestD = d
      best = p.entity
    }
  }
  return best
}

// صيانة مستمرة أثناء القتال: التوتيم + الدرع + الأكل التلقائي عند الصحة <= 35%
async function maintainCombatGear(bot, opts = {}) {
  if (isAutoEating) return

  try {
    if (!isTotem(getOffhandItem(bot))) {
      await autoEquipTotem(bot, { silent: true })
    }
  } catch {}

  try {
    await autoEquipBestArmor(bot, { silent: true })
  } catch {}

  if (isAutoEating) return

  try {
    await autoEatIfLow(bot, opts)
  } catch {}
}

async function attackEntity(bot, target, opts) {
  if (!target || !target.isValid) return false

  await maintainCombatGear(bot, opts)

  // أثناء الأكل أو القفل: لا نغير السلاح ولا نهاجم
  if (isAutoEating || Date.now() < eatLockUntil) {
    await bot.waitForTicks(2)
    return false
  }

  const dist = bot.entity.position.distanceTo(target.position)

  if (dist > 3.3) {
    try {
      bot.pathfinder.setGoal(new GoalFollow(target, 1.5), true)
    } catch {}
    await bot.waitForTicks(4)
    return false
  }

  const weapon = await equipBestWeapon(bot)
  const cd = getWeaponCooldownMs(weapon ? weapon.name : lastWeaponName)
  const now = Date.now()

  if (now - lastAttackAt < cd) {
    await bot.waitForTicks(2)
    return false
  }

  try {
    const h = target.height || 1.8
    await bot.lookAt(target.position.offset(0, h * 0.8, 0), true)
    bot.attack(target)
    lastAttackAt = Date.now()
    lastWeaponName = weapon ? weapon.name : ''
    return true
  } catch {
    return false
  }
}

// ================= KILL MOBS =================
async function doKillMobs(bot, countArg, timeArg, opts) {
  await autoEquipBestArmor(bot, { silent: true })
  await autoEquipTotem(bot, { silent: true })

  let count = countArg !== undefined && countArg !== null && countArg !== ''
    ? parseInt(countArg, 10)
    : 3
  if (isNaN(count)) count = 3

  let timeSec = timeArg !== undefined && timeArg !== null && timeArg !== ''
    ? parseInt(timeArg, 10)
    : 12
  if (isNaN(timeSec)) timeSec = 12

  const safetyCap = 60
  const durationMs = (timeSec === -1 ? safetyCap : Math.min(timeSec, safetyCap)) * 1000
  const radius = 12

  const t0 = Date.now()
  let hits = 0

  while (true) {
    if (opts.wasInterrupted()) return { interrupted: true }
    if (count > 0 && hits >= count) break
    if (Date.now() - t0 >= durationMs) break

    await maintainCombatGear(bot, { healthPercent: 35 })

    if (isAutoEating || Date.now() < eatLockUntil) {
      await bot.waitForTicks(3)
      continue
    }

    const target = findNearestHostileMob(bot, radius)
    if (!target) break

    const hit = await attackEntity(bot, target, { healthPercent: 35 })
    if (hit) hits++
    await bot.waitForTicks(2)
  }

  if (opts.wasInterrupted()) return { interrupted: true }
  opts.stopMovement(bot)
  return hits > 0 ? `Attacked mobs (${hits} hits).` : 'No hostile mobs nearby.'
}

// ================= ATTACK PLAYER =================
async function doAttackPlayer(bot, playerName, timeArg, opts, senderName) {
  const name = playerName || senderName
  if (!name) return 'Usage: !attack <player> [time]'
  if (isOwner(name)) return 'Cannot attack owner.'

  await autoEquipBestArmor(bot, { silent: true })
  await autoEquipTotem(bot, { silent: true })

  let timeSec = timeArg ? parseInt(timeArg, 10) : 8
  if (isNaN(timeSec)) timeSec = 8

  const durationMs = Math.min(timeSec === -1 ? 60 : timeSec, 60) * 1000
  const t0 = Date.now()
  let hits = 0

  while (Date.now() - t0 < durationMs) {
    if (opts.wasInterrupted()) return { interrupted: true }
    await maintainCombatGear(bot, { healthPercent: 35 })

    if (isAutoEating || Date.now() < eatLockUntil) {
      await bot.waitForTicks(3)
      continue
    }

    const target = getPlayerEntityByName(bot, name)
    if (!target) {
      opts.stopMovement(bot)
      return `Cannot see ${name}.`
    }

    const hit = await attackEntity(bot, target, { healthPercent: 35 })
    if (hit) hits++
    await bot.waitForTicks(2)
  }

  if (opts.wasInterrupted()) return { interrupted: true }
  opts.stopMovement(bot)
  return hits > 0 ? `Attacked ${name} (${hits} hits).` : `Could not reach ${name}.`
}

// ================= FLEE =================
async function doFlee(bot, timeArg, opts) {
  let timeSec = timeArg ? parseInt(timeArg, 10) : 7
  if (isNaN(timeSec)) timeSec = 7

  const durationMs = Math.min(timeSec === -1 ? 30 : timeSec, 30) * 1000
  const pos = bot.entity.position

  let threat = null
  let threatD = Infinity

  for (const e of Object.values(bot.entities)) {
    if (!e || !e.position || !e.isValid) continue

    if (e.name === 'player') {
      if (e.username && isOwner(e.username)) continue
    } else if (!HOSTILE_MOBS.has(e.name)) {
      continue
    }

    const d = e.position.distanceTo(pos)
    if (d <= 14 && d < threatD) {
      threatD = d
      threat = e
    }
  }

  if (!threat) return 'No threats nearby.'

  const dx = pos.x - threat.position.x
  const dz = pos.z - threat.position.z
  const len = Math.hypot(dx, dz) || 1
  const ux = dx / len
  const uz = dz / len

  const candidates = [
    { x: pos.x + ux * 6, z: pos.z + uz * 6 },
    { x: pos.x + (ux * 0.7 - uz * 0.7) * 6, z: pos.z + (uz * 0.7 + ux * 0.7) * 6 },
    { x: pos.x + (ux * 0.7 + uz * 0.7) * 6, z: pos.z + (uz * 0.7 - ux * 0.7) * 6 }
  ]

  let safePoint = null
  for (const c of candidates) {
    const bx = Math.floor(c.x)
    const bz = Math.floor(c.z)
    const b = bot.blockAt(new Vec3(bx, Math.floor(pos.y), bz))
    if (b && !['lava', 'flowing_lava', 'water', 'flowing_water', 'air', 'cave_air'].some(w => b.name.includes(w))) {
      safePoint = new Vec3(c.x, pos.y, c.z)
      break
    }
  }
  if (!safePoint) safePoint = new Vec3(pos.x + ux * 5, pos.y, pos.z + uz * 5)

  try { bot.setControlState('sprint', true) } catch {}
  try {
    await Promise.race([
      bot.pathfinder.goto(new GoalNear(safePoint.x, safePoint.y, safePoint.z, 2)),
      new Promise(r => setTimeout(r, durationMs))
    ])
  } catch {}

  try { bot.setControlState('sprint', false) } catch {}
  if (opts.wasInterrupted()) return { interrupted: true }
  opts.stopMovement(bot)
  return 'Fled to safety.'
}

// ================= ESCAPE =================
async function doEscape(bot, opts) {
  const t0 = Date.now()
  const limit = 6000
  const feet = bot.entity.position.floored()

  const feetBlock = bot.blockAt(feet)
  const isLiquid = feetBlock && (feetBlock.name.includes('water') || feetBlock.name.includes('lava'))

  if (isLiquid) {
    try {
      bot.setControlState('jump', true)
      bot.setControlState('forward', true)
      await bot.waitForTicks(30)
    } catch {}
    try {
      bot.setControlState('jump', false)
      bot.setControlState('forward', false)
    } catch {}
    return 'Escaped liquid.'
  }

  for (let i = 0; i < 3; i++) {
    if (opts.wasInterrupted()) return { interrupted: true }
    if (Date.now() - t0 > limit) break

    const head = bot.blockAt(bot.entity.position.offset(0, 2, 0))
    const above = bot.blockAt(bot.entity.position.offset(0, 3, 0))
    const target = (head && head.name !== 'air') ? head : (above && above.name !== 'air' ? above : null)
    if (!target) break

    try {
      if (!bot.canDigBlock(target)) break
      await bot.dig(target, true)
      await bot.waitForTicks(4)
    } catch {
      break
    }
  }

  try {
    bot.setControlState('jump', true)
    bot.setControlState('forward', true)
    await bot.waitForTicks(15)
    bot.setControlState('jump', false)
    bot.setControlState('forward', false)
  } catch {}

  if (opts.wasInterrupted()) return { interrupted: true }
  opts.stopMovement(bot)
  return 'Tried to escape.'
}

// ================= DANGER MODE (players only, except owner) =================
async function doDanger(bot, timeArg, radiusArg, opts, ownerName) {
  await autoEquipBestArmor(bot, { silent: true })
  await autoEquipTotem(bot, { silent: true })

  let timeSec = timeArg ? parseInt(timeArg, 10) : 15
  if (isNaN(timeSec)) timeSec = 15

  const safetyCap = 60
  const durationMs = (timeSec === -1 ? safetyCap : Math.min(timeSec, safetyCap)) * 1000

  let radius = radiusArg ? parseInt(radiusArg, 10) : 16
  if (isNaN(radius) || radius < 3) radius = 16

  const t0 = Date.now()
  let hits = 0

  while (Date.now() - t0 < durationMs) {
    if (opts.wasInterrupted()) return { interrupted: true }
    await maintainCombatGear(bot, { healthPercent: 35 })

    if (isAutoEating || Date.now() < eatLockUntil) {
      await bot.waitForTicks(3)
      continue
    }

    const target = findNearestNonOwnerPlayer(bot, radius, ownerName)
    if (!target) {
      try { bot.pathfinder.setGoal(null) } catch {}
      await bot.waitForTicks(6)
      continue
    }

    const hit = await attackEntity(bot, target, { healthPercent: 35 })
    if (hit) hits++
    await bot.waitForTicks(2)
  }

  if (opts.wasInterrupted()) return { interrupted: true }
  opts.stopMovement(bot)
  return hits > 0
    ? `Danger mode ended. Attacks: ${hits}.`
    : 'Danger mode ended. No players engaged.'
}

// ================= PROTECT MODE =================
async function doProtect(bot, timeArg, radiusArg, opts, ownerName) {
  await autoEquipBestArmor(bot, { silent: true })
  await autoEquipTotem(bot, { silent: true })

  let timeSec = timeArg ? parseInt(timeArg, 10) : 30
  if (isNaN(timeSec)) timeSec = 30

  const safetyCap = 60
  const durationMs = (timeSec === -1 ? safetyCap : Math.min(timeSec, safetyCap)) * 1000

  let radius = radiusArg ? parseInt(radiusArg, 10) : 8
  if (isNaN(radius) || radius < 2) radius = 8

  const t0 = Date.now()
  let hits = 0

  while (Date.now() - t0 < durationMs) {
    if (opts.wasInterrupted()) return { interrupted: true }
    await maintainCombatGear(bot, { healthPercent: 35 })

    if (isAutoEating || Date.now() < eatLockUntil) {
      await bot.waitForTicks(3)
      continue
    }

    const ownerEntity = getPlayerEntityByName(bot, ownerName)
    if (!ownerEntity) {
      opts.stopMovement(bot)
      return `Cannot see owner ${ownerName}.`
    }

    let target = findNearestNonOwnerPlayer(bot, radius, ownerName, ownerEntity.position)

    if (!target) {
      let bestMob = null
      let bestD = Infinity
      for (const e of Object.values(bot.entities)) {
        if (!e || !e.position || !e.isValid) continue
        if (!HOSTILE_MOBS.has(e.name)) continue
        const d = e.position.distanceTo(ownerEntity.position)
        if (d <= radius && d < bestD) {
          bestD = d
          bestMob = e
        }
      }
      target = bestMob
    }

    if (target) {
      const hit = await attackEntity(bot, target, { healthPercent: 35 })
      if (hit) hits++
      await bot.waitForTicks(2)
    } else {
      const dOwner = bot.entity.position.distanceTo(ownerEntity.position)
      if (dOwner > 3) {
        try { bot.pathfinder.setGoal(new GoalFollow(ownerEntity, 2), true) } catch {}
      } else {
        try { bot.pathfinder.setGoal(null) } catch {}
      }
      await bot.waitForTicks(5)
    }
  }

  if (opts.wasInterrupted()) return { interrupted: true }
  opts.stopMovement(bot)
  return `Protection ended (${Math.round((Date.now() - t0) / 1000)}s, attacks: ${hits}).`
}
// ================= GUARD AREA MODE =================
async function doGuard(bot, timeArg, radiusArg, opts, ownerName) {
  await autoEquipBestArmor(bot, { silent: true })
  await autoEquipTotem(bot, { silent: true })

  let timeSec = timeArg ? parseInt(timeArg, 10) : 30
  if (isNaN(timeSec)) timeSec = 30

  const safetyCap = 60
  const durationMs = (timeSec === -1 ? safetyCap : Math.min(timeSec, safetyCap)) * 1000

  let radius = radiusArg ? parseInt(radiusArg, 10) : 8
  if (isNaN(radius) || radius < 2) radius = 8

  const guardPos = bot.entity.position.clone()
  const t0 = Date.now()
  let hits = 0

  while (Date.now() - t0 < durationMs) {
    if (opts.wasInterrupted()) return { interrupted: true }
    await maintainCombatGear(bot, { healthPercent: 35 })

    if (isAutoEating || Date.now() < eatLockUntil) {
      await bot.waitForTicks(3)
      continue
    }

    // 1) لاعب غير مالك داخل نطاق الحماية حول مركز المنطقة
    let target = findNearestNonOwnerPlayer(bot, radius, ownerName, guardPos)

    // 2) إذا لا يوجد لاعب، نفحص الموبات المعادية القريبة من المركز
    if (!target) {
      let bestMob = null
      let bestD = Infinity
      for (const e of Object.values(bot.entities)) {
        if (!e || !e.position || !e.isValid) continue
        if (!HOSTILE_MOBS.has(e.name)) continue
        const d = e.position.distanceTo(guardPos)
        if (d <= radius && d < bestD) {
          bestD = d
          bestMob = e
        }
      }
      target = bestMob
    }

    if (target) {
      const hit = await attackEntity(bot, target, { healthPercent: 35 })
      if (hit) hits++
      await bot.waitForTicks(2)
    } else {
      const dPos = bot.entity.position.distanceTo(guardPos)
      if (dPos > 3) {
        try { bot.pathfinder.setGoal(new GoalNear(guardPos.x, guardPos.y, guardPos.z, 2)) } catch {}
      } else {
        try { bot.pathfinder.setGoal(null) } catch {}
      }
      await bot.waitForTicks(5)
    }
  }

  if (opts.wasInterrupted()) return { interrupted: true }
  opts.stopMovement(bot)
  return `Guard ended (${Math.round((Date.now() - t0) / 1000)}s, attacks: ${hits}).`
}

module.exports = {
  doKillMobs,
  doAttackPlayer,
  doFlee,
  doEscape,
  doDanger,
  doProtect,
  doGuard,
  eatBestFood,
  autoEatIfLow
}
