const fs = require('fs')
const path = require('path')
const { Vec3 } = require('vec3')

const ALIASES_PATH = path.join(__dirname, 'aliases.json')
const RAW = JSON.parse(fs.readFileSync(ALIASES_PATH, 'utf8'))
const DEFAULTS = RAW.defaults || {}
const BLOCK_ALIASES = RAW.blockAliases || {}
const ITEM_ALIASES = RAW.itemAliases || {}

function normalizeQuery(q) {
  let s = String(q || '').toLowerCase().trim()
  if (ITEM_ALIASES[s] || BLOCK_ALIASES[s]) return s
  if (s.endsWith('es') && s.length > 3) {
    const singularEs = s.slice(0, -2)
    if (ITEM_ALIASES[singularEs] || BLOCK_ALIASES[singularEs]) return singularEs
  }
  if (s.endsWith('s') && s.length > 2) {
    const singular = s.slice(0, -1)
    if (ITEM_ALIASES[singular] || BLOCK_ALIASES[singular]) return singular
  }
  return s
}

function resolveBlockPatterns(alias) {
  const key = normalizeQuery(alias)
  if (BLOCK_ALIASES[key]) return BLOCK_ALIASES[key]
  if (ITEM_ALIASES[key]) return ITEM_ALIASES[key]
  return [key]
}

function matchesPattern(name, patterns) {
  const n = String(name || '').toLowerCase()
  for (const p of patterns) {
    const pat = String(p).toLowerCase()
    if (pat.startsWith('_')) {
      if (n.endsWith(pat) || n.includes(pat)) return true
    } else if (pat.includes('*')) {
      if (n.includes(pat.replace(/\*/g, ''))) return true
    } else {
      if (n === pat) return true
    }
  }
  return false
}

function resolveRegistryItem(bot, query) {
  const q = normalizeQuery(query)
  const items = Object.values(bot.registry.itemsByName)

  const aliasPatterns = ITEM_ALIASES[q] || null
  if (aliasPatterns) {
    for (const pat of aliasPatterns) {
      if (!pat.startsWith('_') && !pat.includes('*')) {
        const exact = bot.registry.itemsByName[pat]
        if (exact) return exact
      }
      const found = items.find(i => matchesPattern(i.name, [pat]))
      if (found) return found
    }
  }

  if (bot.registry.itemsByName[q]) return bot.registry.itemsByName[q]

  const starts = items.find(i => i.name.toLowerCase().startsWith(q))
  if (starts) return starts

  const ends = items.find(i => i.name.toLowerCase().endsWith(q))
  if (ends) return ends

  return items.find(i => i.name.toLowerCase().includes(q)) || null
}

function findInventoryItem(bot, query) {
  const q = normalizeQuery(query)
  if (!q) return null
  const items = bot.inventory.items()

  const exact = items.find(i => i.name.toLowerCase() === q)
  if (exact) return exact

  const patterns = ITEM_ALIASES[q] || BLOCK_ALIASES[q]
  if (patterns) {
    const matched = items.find(i => matchesPattern(i.name, patterns))
    if (matched) return matched
  }

  const endMatch = items.find(i => i.name.toLowerCase().endsWith(`_${q}`) || i.name.toLowerCase().endsWith(q))
  if (endMatch) return endMatch

  return items.find(i => i.name.toLowerCase().includes(q)) || null
}

function totalInventoryCount(bot) {
  return bot.inventory.items().reduce((s, i) => s + i.count, 0)
}

function findCandidateBlocks(bot, alias, maxDistance) {
  const patterns = resolveBlockPatterns(alias)
  const pos = bot.entity.position
  const radius = maxDistance || DEFAULTS.mineSearchRadius || 16
  const candidates = []
  const seen = new Set()

  try {
    const ids = []
    for (const b of Object.values(bot.registry.blocksByName)) {
      if (matchesPattern(b.name, patterns)) ids.push(b.id)
    }
    if (ids.length) {
      const found = bot.findBlocks({ matching: ids, maxDistance: radius, count: 25 })
      for (const p of found) {
        const block = bot.blockAt(p)
        if (!block) continue
        const key = `${block.position.x},${block.position.y},${block.position.z}`
        if (seen.has(key)) continue
        seen.add(key)
        candidates.push(block)
      }
    }
  } catch {}

  if (candidates.length === 0) {
    const R = Math.min(radius, 10)
    for (let dx = -R; dx <= R; dx++) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dz = -R; dz <= R; dz++) {
          const p = pos.offset(dx, dy, dz)
          const block = bot.blockAt(p)
          if (!block) continue
          if (!matchesPattern(block.name, patterns)) continue
          const key = `${p.x},${p.y},${p.z}`
          if (seen.has(key)) continue
          seen.add(key)
          candidates.push(block)
        }
      }
    }
  }

  candidates.sort((a, b) => a.position.distanceTo(pos) - b.position.distanceTo(pos))
  return candidates
}

async function equipBestTool(bot, block) {
  try {
    const best = bot.pathfinder?.bestHarvestTool?.(block)
    if (best) {
      await bot.equip(best, 'hand')
      return
    }
  } catch {}

  const n = String(block.name || '').toLowerCase()
  let want = null
  if (n.endsWith('_log') || n.endsWith('_planks') || n.includes('wood')) want = 'axe'
  else if (n.includes('ore') || n.includes('stone') || n.includes('deepslate') || n.includes('cobble')) want = 'pickaxe'
  else if (n.includes('dirt') || n.includes('grass') || n.includes('sand') || n.includes('gravel')) want = 'shovel'

  if (!want) return
  const tool = bot.inventory
    .items()
    .filter(i => i.name.includes(want))
    .sort((a, b) => b.name.length - a.name.length)[0]
  if (tool) {
    try { await bot.equip(tool, 'hand') } catch {}
  }
}

function isNonSolidPlant(block) {
  const n = String(block.name || '').toLowerCase()
  return (
    block.boundingBox === 'empty' ||
    n === 'grass' ||
    n === 'short_grass' ||
    n === 'tall_grass' ||
    n === 'fern' ||
    n === 'large_fern' ||
    n.endsWith('_flower') ||
    n === 'dandelion' ||
    n === 'poppy'
  )
}

function isSafeToDig(bot, block) {
  if (!block) return { ok: false, reason: 'No block' }
  const n = block.name.toLowerCase()
  const forbidden = ['bedrock', 'lava', 'water', 'flowing_lava', 'flowing_water', 'barrier', 'end_portal_frame']
  if (forbidden.some(f => n.includes(f))) return { ok: false, reason: 'Protected block' }

  try {
    if (!bot.canDigBlock(block)) return { ok: false, reason: 'Cannot dig this block' }
  } catch {}

  if (isNonSolidPlant(block)) return { ok: true }

  const feet = bot.entity.position.floored()
  if (block.position.equals(feet.offset(0, -1, 0))) {
    const belowTarget = bot.blockAt(block.position.offset(0, -1, 0))
    const unsafeBelow = !belowTarget || ['air', 'cave_air', 'void_air', 'water', 'flowing_water', 'lava', 'flowing_lava'].some(w =>
      belowTarget.name.toLowerCase().includes(w)
    )
    if (unsafeBelow) return { ok: false, reason: 'Unsafe drop below' }
    return { ok: true, underFeet: true }
  }

  const below = bot.blockAt(block.position.offset(0, -1, 0))
  if (below && below.name.toLowerCase().includes('lava')) {
    return { ok: false, reason: 'Lava underneath' }
  }

  return { ok: true }
}

async function moveNear(bot, pos, timeoutMs, opts, range = 2) {
  const { GoalNear: GN } = require('mineflayer-pathfinder').goals
  const goal = new GN(pos.x, pos.y, pos.z, range)

  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { opts.stopMovement?.(bot) } catch {}
      reject(new Error('MOVE_TIMEOUT'))
    }, timeoutMs)
  })

  try {
    await Promise.race([bot.pathfinder.goto(goal), timeout])
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

// ================= PICKUP HELPERS =================
function isItemEntity(e) {
  return e && e.position && (e.name === 'item' || e.displayName === 'Item' || e.objectType === 'Item')
}

async function pickupNear(bot, centerPos, radius, opts, timeoutMs = 4000) {
  const t0 = Date.now()
  const badIds = new Map()
  let picked = 0

  await bot.waitForTicks(4)

  while (Date.now() - t0 < timeoutMs) {
    if (opts.wasInterrupted()) return picked

    const pos = bot.entity.position
    const now = Date.now()
    let nearest = null
    let nearestDist = Infinity

    for (const e of Object.values(bot.entities)) {
      if (!isItemEntity(e)) continue
      if ((badIds.get(e.id) || 0) > now) continue

      const dCenter = e.position.distanceTo(centerPos)
      const dBot = e.position.distanceTo(pos)
      if (dCenter > radius && dBot > radius) continue

      if (dBot < nearestDist) {
        nearestDist = dBot
        nearest = e
      }
    }

    if (!nearest) break

    const invBefore = totalInventoryCount(bot)

    if (nearestDist > 1.2) {
      const remaining = timeoutMs - (Date.now() - t0)
      if (remaining <= 300) break

      const ok = await moveNear(bot, nearest.position, Math.min(2500, remaining), opts, 1)
      if (opts.wasInterrupted()) return picked

      if (!ok) {
        // محاولة حركة يدوية قصيرة إذا فشل المسار (مثلاً العنصر سقط في حفرة)
        try {
          await bot.lookAt(nearest.position.offset(0, 0.2, 0), true)
          bot.setControlState('forward', true)
          await bot.waitForTicks(6)
          bot.setControlState('forward', false)
        } catch {
          try { bot.clearControlStates() } catch {}
        }
      }
    } else {
      try {
        await bot.lookAt(nearest.position.offset(0, 0.2, 0), true)
      } catch {}
      await bot.waitForTicks(4)
    }

    await bot.waitForTicks(4)
    const stillExists = bot.entities[nearest.id]
    const delta = totalInventoryCount(bot) - invBefore

    if (!stillExists || delta > 0) {
      picked += delta > 0 ? delta : 1
    } else {
      badIds.set(nearest.id, Date.now() + 1800)
    }
  }

  return picked
}

// ================= COLLECT =================
async function doCollect(bot, countArg, timeArg, opts) {
  const defaultCount = Number(DEFAULTS.collectCount || 10)
  const defaultTime = Number(DEFAULTS.collectTimeSec || 15)
  const safetyMaxSec = Number(DEFAULTS.collectSafetyMaxSec || 120)
  const radius = Number(DEFAULTS.collectSearchRadius || 12)

  let count = countArg !== undefined && countArg !== null && countArg !== ''
    ? parseInt(countArg, 10)
    : defaultCount
  if (isNaN(count)) count = defaultCount

  let timeSec = timeArg !== undefined && timeArg !== null && timeArg !== ''
    ? parseInt(timeArg, 10)
    : defaultTime
  if (isNaN(timeSec)) timeSec = defaultTime

  const hardCapMs = safetyMaxSec * 1000
  const timeLimitMs = timeSec === -1 ? hardCapMs : Math.min(timeSec * 1000, hardCapMs)

  const t0 = Date.now()
  let picked = 0
  const badIds = new Map()

  while (true) {
    if (opts.wasInterrupted()) return { interrupted: true }
    if (count > 0 && picked >= count) break
    if (Date.now() - t0 >= timeLimitMs) break

    const pos = bot.entity.position
    const now = Date.now()
    let nearest = null
    let nearestDist = Infinity

    for (const e of Object.values(bot.entities)) {
      if (!isItemEntity(e)) continue
      if ((badIds.get(e.id) || 0) > now) continue
      const d = e.position.distanceTo(pos)
      if (d <= radius && d < nearestDist) {
        nearestDist = d
        nearest = e
      }
    }

    if (!nearest) break

    const remaining = timeLimitMs - (Date.now() - t0)
    if (remaining <= 400) break

    const invBefore = totalInventoryCount(bot)
    const okMove = await moveNear(bot, nearest.position, Math.min(5000, remaining), opts, 0.5)
    if (opts.wasInterrupted()) return { interrupted: true }
    if (!okMove) {
      badIds.set(nearest.id, Date.now() + 4000)
      continue
    }

    await bot.waitForTicks(5)
    const stillExists = bot.entities[nearest.id]
    const delta = totalInventoryCount(bot) - invBefore

    if (!stillExists || delta > 0) {
      picked += delta > 0 ? delta : 1
    } else {
      badIds.set(nearest.id, Date.now() + 3000)
    }
  }

  if (opts.wasInterrupted()) return { interrupted: true }
  return picked > 0 ? `Collected ${picked} item(s).` : 'No items collected.'
}

// ================= MINE =================
async function doMine(bot, blockArg, countArg, timeArg, opts) {
  if (!blockArg) return 'Usage: !mine <block> [count] [time]'

  const defaultCount = Number(DEFAULTS.mineCount || 1)
  const maxCount = Number(DEFAULTS.mineMaxCount || 64)
  const perBlockMs = Number(DEFAULTS.mineTimePerBlockSec || 8) * 1000
  const safetyMaxSec = Number(DEFAULTS.mineSafetyMaxSec || 120)
  const radius = Number(DEFAULTS.mineSearchRadius || 16)

  let count = countArg !== undefined && countArg !== null && countArg !== ''
    ? parseInt(countArg, 10)
    : defaultCount
  if (isNaN(count)) count = defaultCount
  if (count > maxCount) count = maxCount

  let timeSec = timeArg !== undefined && timeArg !== null && timeArg !== ''
    ? parseInt(timeArg, 10)
    : null
  if (timeSec !== null && isNaN(timeSec)) timeSec = null

  const hardCapMs = safetyMaxSec * 1000
  const totalTimeLimitMs =
    timeSec === -1
      ? hardCapMs
      : timeSec !== null
        ? Math.min(timeSec * 1000, hardCapMs)
        : (count > 0 ? Math.min(count * perBlockMs + 5000, hardCapMs) : hardCapMs)

  const t0 = Date.now()
  let mined = 0
  let totalPicked = 0
  const skippedPositions = new Set()
  let lastSkipReason = ''

  while (true) {
    if (opts.wasInterrupted()) return { interrupted: true }
    if (count > 0 && mined >= count) break
    if (Date.now() - t0 >= totalTimeLimitMs) break

    const candidates = findCandidateBlocks(bot, blockArg, radius)
      .filter(b => !skippedPositions.has(`${b.position.x},${b.position.y},${b.position.z}`))

    if (!candidates.length) {
      if (mined > 0) break
      return lastSkipReason ? `Cannot mine ${blockArg}: ${lastSkipReason}` : `No ${blockArg} found nearby.`
    }

    let targetBlock = null
    for (const cand of candidates) {
      const safe = isSafeToDig(bot, cand)
      if (safe.ok) {
        targetBlock = cand
        break
      }
      skippedPositions.add(`${cand.position.x},${cand.position.y},${cand.position.z}`)
      lastSkipReason = safe.reason
    }

    if (!targetBlock) {
      if (mined > 0) break
      return `Cannot mine ${blockArg}: ${lastSkipReason || 'unsafe blocks'}.`
    }

    const remaining = totalTimeLimitMs - (Date.now() - t0)
    if (remaining <= 800) break

    const dist = targetBlock.position.distanceTo(bot.entity.position)

    if (dist > 4.0) {
      const reached = await moveNear(bot, targetBlock.position, Math.min(perBlockMs, remaining), opts, 2.5)
      if (opts.wasInterrupted()) return { interrupted: true }
      if (!reached) {
        skippedPositions.add(`${targetBlock.position.x},${targetBlock.position.y},${targetBlock.position.z}`)
        continue
      }
    }

    const finalCheck = isSafeToDig(bot, targetBlock)
    if (!finalCheck.ok) {
      skippedPositions.add(`${targetBlock.position.x},${targetBlock.position.y},${targetBlock.position.z}`)
      lastSkipReason = finalCheck.reason
      continue
    }

    if (!isNonSolidPlant(targetBlock)) {
      await equipBestTool(bot, targetBlock)
    }
    if (opts.wasInterrupted()) return { interrupted: true }

    const centerPos = targetBlock.position.clone()

    try {
      const digPromise = bot.dig(targetBlock, true)
      let timer
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          try { bot.stopDigging() } catch {}
          reject(new Error('DIG_TIMEOUT'))
        }, Math.min(6000, Math.max(1500, remaining - 500)))
      })
      await Promise.race([digPromise, timeout])
      clearTimeout(timer)
      mined++
    } catch {
      if (opts.wasInterrupted()) return { interrupted: true }
      skippedPositions.add(`${targetBlock.position.x},${targetBlock.position.y},${targetBlock.position.z}`)
      continue
    }

    // التقاط العناصر التي سقطت من البلوك المحفور
    await bot.waitForTicks(3)
    if (opts.wasInterrupted()) return { interrupted: true }

    const got = await pickupNear(bot, centerPos, 4.0, opts, 3500)
    totalPicked += got
  }

  if (opts.wasInterrupted()) return { interrupted: true }
  if (mined <= 0) return `Could not mine ${blockArg}.`
  return totalPicked > 0
    ? `Mined ${mined} ${blockArg}, collected ${totalPicked}.`
    : `Mined ${mined} ${blockArg}.`
}

// ================= PLACE =================
async function doPlace(bot, blockArg) {
  if (!blockArg) return 'Usage: !place <block>'
  const item = findInventoryItem(bot, blockArg)
  if (!item) return `I don't have '${blockArg}' in inventory.`

  try {
    await bot.equip(item, 'hand')
  } catch {
    return `Could not equip ${item.name}.`
  }

  const isReplaceable = (b) => !b || b.name === 'air' || b.name === 'cave_air' || b.name === 'water' || b.name === 'grass'

  const pos = bot.entity.position.floored()
  const yaw = bot.entity.yaw
  const fx = Math.round(-Math.sin(yaw))
  const fz = Math.round(-Math.cos(yaw))

  const attempts = [
    { target: pos.offset(fx, 0, fz), ref: pos.offset(fx, -1, fz), face: new Vec3(0, 1, 0) },
    { target: pos.offset(fx, 0, fz), ref: pos.offset(0, -1, 0), face: new Vec3(0, 1, 0) },
    { target: pos.offset(0, 0, 0), ref: pos.offset(0, -1, 0), face: new Vec3(0, 1, 0) },
    { target: pos.offset(fx, 1, fz), ref: pos.offset(fx, 0, fz), face: new Vec3(0, 1, 0) }
  ]

  for (const att of attempts) {
    const refBlock = bot.blockAt(att.ref)
    const targetBlock = bot.blockAt(att.target)
    if (!refBlock || refBlock.name === 'air') continue
    if (!isReplaceable(targetBlock)) continue
    try {
      await bot.lookAt(refBlock.position.offset(0.5, 0.5, 0.5), true)
      await bot.placeBlock(refBlock, att.face)
      return `Placed ${item.name}.`
    } catch {}
  }

  return `Could not place ${item.name}.`
}

// ================= CRAFT =================
async function doCraft(bot, itemArg, countArg) {
  if (!itemArg) return 'Usage: !craft <item> [count]'

  const regItem = resolveRegistryItem(bot, itemArg)
  if (!regItem) return `Unknown item '${itemArg}'.`

  let count = countArg ? parseInt(countArg, 10) : 1
  if (isNaN(count) || count < 1) count = 1
  if (count > 64) count = 64

  const tableId = bot.registry.blocksByName.crafting_table?.id
  let tableBlock = tableId ? bot.findBlock({ matching: tableId, maxDistance: 5 }) : null

  let recipes = bot.recipesFor(regItem.id, null, 1, tableBlock)

  if ((!recipes || !recipes.length) && !tableBlock) {
    const tableItem = findInventoryItem(bot, 'crafting_table')
    if (tableItem) {
      const placed = await doPlace(bot, 'crafting_table')
      if (placed.startsWith('Placed')) {
        await bot.waitForTicks(5)
        tableBlock = tableId ? bot.findBlock({ matching: tableId, maxDistance: 5 }) : null
        recipes = bot.recipesFor(regItem.id, null, 1, tableBlock)
      }
    }
  }

  if (recipes && recipes.length) {
    try {
      await bot.craft(recipes[0], count, tableBlock)
      return `Crafted ${count}x ${regItem.name}.`
    } catch (err) {
      return `Could not craft ${regItem.name}: ${err.message}`
    }
  }

  const allRecipes = bot.recipesAll ? bot.recipesAll(regItem.id, null, true) : []
  if (!allRecipes || !allRecipes.length) {
    return `No recipe exists for ${regItem.name} (or table needed).`
  }

  const recipe = allRecipes[0]
  const invMap = {}
  for (const it of bot.inventory.items()) invMap[it.name] = (invMap[it.name] || 0) + it.count

  const missing = []
  if (Array.isArray(recipe.delta)) {
    for (const d of recipe.delta) {
      if (d.count > 0) {
        const it = Object.values(bot.registry.items)[d.id]
        const name = it ? it.name : String(d.id)
        const have = invMap[name] || 0
        if (have < d.count) missing.push(`${name} x${d.count - have}`)
      }
    }
  }

  if (missing.length) {
    const tableHint = !tableBlock ? ' (and need crafting_table nearby)' : ''
    return `Missing materials for ${regItem.name}: ${missing.join(', ')}${tableHint}.`
  }

  return `No recipe for ${regItem.name}${tableBlock ? '' : ' (needs crafting_table)'}.`
}

module.exports = {
  doCollect,
  doMine,
  doPlace,
  doCraft,
  findCandidateBlocks,
  resolveBlockPatterns,
  resolveRegistryItem,
  findInventoryItem
}
