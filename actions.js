const { Movements, goals } = require('mineflayer-pathfinder')
const { autoEquipBestArmor } = require('./armor')
const { GoalFollow, GoalNear } = goals
const { setState, clearState, loadState } = require('./stateStore')
const { autoEquipTotem } = require('./totem')
const { setHome, getHome, deleteHome, listHomes, normalizeName } = require('./homesStore')
const { doCollect, doMine, doPlace, doCraft, findInventoryItem } = require('./mining')
const {
  doKillMobs,
  doAttackPlayer,
  doFlee,
  doEscape,
  doDanger,
  doProtect,
  doGuard,
  eatBestFood
} = require('./combat')

const ACTION_TIMEOUT_MS = 12000

let interrupted = false

function stopMovement(bot) {
  try {
    if (bot.targetDigBlock) bot.stopDigging()
  } catch {}
  try {
    bot.pathfinder.setGoal(null)
    bot.clearControlStates()
  } catch {}
}

function requestStop(bot) {
  interrupted = true
  stopMovement(bot)
  clearState()
}

function resetInterrupt() {
  interrupted = false
}

function wasInterrupted() {
  return interrupted
}

function setupActions(bot) {
  const move = new Movements(bot)
  move.canDig = false
  move.allow1by1towers = false
  bot.pathfinder.setMovements(move)
}

function getPlayerEntity(bot, name) {
  if (!name) return null
  const p = bot.players[name]
  return p && p.entity ? p.entity : null
}

function withTimeout(promise, ms, onTimeout) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (onTimeout) onTimeout()
      reject(new Error('TIMEOUT'))
    }, ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function sayInventory(bot) {
  const items = bot.inventory.items()
  if (!items.length) return 'Inventory is empty.'
  const summary = items.slice(0, 8).map(i => `${i.name}x${i.count}`).join(', ')
  return `Inventory: ${summary}`
}

function formatHomesList() {
  const homes = listHomes()
  if (!homes.length) return 'No homes saved.'
  const parts = homes.slice(0, 6).map(h =>
    `${h.name}(${Math.round(h.pos.x)},${Math.round(h.pos.y)},${Math.round(h.pos.z)})`
  )
  const suffix = homes.length > 6 ? ` +${homes.length - 6} more` : ''
  return `Homes: ${parts.join(', ')}${suffix}`
}

function buildScanReport(bot) {
  const pos = bot.entity.position
  const PLAYER_RADIUS = 32
  const MOB_RADIUS = 16
  const BLOCK_RADIUS_XZ = 4
  const BLOCK_RADIUS_Y_DOWN = 3
  const BLOCK_RADIUS_Y_UP = 4

  const players = []
  for (const [name, p] of Object.entries(bot.players)) {
    if (name === bot.username || !p.entity) continue
    const d = Math.round(p.entity.position.distanceTo(pos))
    if (d <= PLAYER_RADIUS) players.push({ name, d })
  }
  players.sort((a, b) => a.d - b.d)
  const playersLine = players.length
    ? `Players: ${players.slice(0, 6).map(p => `${p.name}(${p.d}m)`).join(', ')}${players.length > 6 ? ` +${players.length - 6}` : ''}`
    : 'Players: none'

  const mobCounts = {}
  for (const e of Object.values(bot.entities)) {
    if (!e || !e.position) continue
    if (e.name === 'player' || e.name === 'item' || e.name === 'experience_orb') continue
    const isMob = e.type === 'mob' || (e.kind && String(e.kind).toLowerCase().includes('mob'))
    if (!isMob) continue
    const d = e.position.distanceTo(pos)
    if (d > MOB_RADIUS) continue
    mobCounts[e.name] = (mobCounts[e.name] || 0) + 1
  }
  const mobEntries = Object.entries(mobCounts).sort((a, b) => b[1] - a[1])
  const mobsLine = mobEntries.length
    ? `Mobs: ${mobEntries.slice(0, 6).map(([n, c]) => `${n} x${c}`).join(', ')}`
    : 'Mobs: none'

  const usefulRegex = /(_log|_ore|crafting_table|chest|furnace|bed|torch|obsidian|lava|water|enchanting_table|anvil|smithing_table|blast_furnace|smoker|barrel|bookshelf|_planks)/i
  const allCounts = {}
  const usefulCounts = {}

  for (let dx = -BLOCK_RADIUS_XZ; dx <= BLOCK_RADIUS_XZ; dx++) {
    for (let dy = -BLOCK_RADIUS_Y_DOWN; dy <= BLOCK_RADIUS_Y_UP; dy++) {
      for (let dz = -BLOCK_RADIUS_XZ; dz <= BLOCK_RADIUS_XZ; dz++) {
        const b = bot.blockAt(pos.offset(dx, dy, dz))
        if (!b) continue
        if (b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air') continue

        allCounts[b.name] = (allCounts[b.name] || 0) + 1
        if (usefulRegex.test(b.name)) {
          usefulCounts[b.name] = (usefulCounts[b.name] || 0) + 1
        }
      }
    }
  }

  let blocksLine
  const usefulEntries = Object.entries(usefulCounts).sort((a, b) => b[1] - a[1])
  if (usefulEntries.length) {
    blocksLine = `Blocks: ${usefulEntries.slice(0, 6).map(([n, c]) => `${n} x${c}`).join(', ')}`
  } else {
    const generalEntries = Object.entries(allCounts).sort((a, b) => b[1] - a[1])
    blocksLine = generalEntries.length
      ? `Blocks(near): ${generalEntries.slice(0, 4).map(([n, c]) => `${n} x${c}`).join(', ')}`
      : 'Blocks: none (chunk unloaded?)'
  }

  return [
    '--- SCAN ---',
    playersLine,
    mobsLine,
    blocksLine
  ]
}

async function executeAction(bot, res, senderName) {
  const { action, target, arg, arg2, arg3 } = res
  const ctrl = { wasInterrupted, stopMovement }

  if (action === 'stop') {
    stopMovement(bot)
    clearState()
    return res.reply || 'Stopped.'
  }
    if (action === 'guard_area') {
    return await doGuard(bot, arg, arg2, ctrl, senderName)
  }
    if (action === 'auto_totem') {
    return await autoEquipTotem(bot)
  }
  if (action === 'auto_armor') {
    return await autoEquipBestArmor(bot)
  }
  if (action === 'follow') {
    const name = target || senderName
    const entity = getPlayerEntity(bot, name)
    if (!entity) return `I can't see ${name} right now.`

    const p = entity.position
    setState({
      mode: 'follow',
      targetPlayer: name,
      lastPos: { x: p.x, y: p.y, z: p.z }
    })

    bot.pathfinder.setGoal(new GoalFollow(entity, 2), true)
    return `Following ${name}.`
  }

  if (action === 'come_to' || action === 'goto_player') {
    const name = target || senderName
    const entity = getPlayerEntity(bot, name)
    if (!entity) return `I can't see ${name}.`

    const pos = entity.position
    setState({
      mode: 'goto',
      targetPlayer: name,
      lastPos: { x: pos.x, y: pos.y, z: pos.z }
    })

    try {
      await withTimeout(
        bot.pathfinder.goto(new GoalNear(pos.x, pos.y, pos.z, 2)),
        ACTION_TIMEOUT_MS,
        () => stopMovement(bot)
      )
      if (wasInterrupted()) return null
      clearState()
      return `Reached ${name}.`
    } catch {
      if (wasInterrupted()) return null
      stopMovement(bot)
      clearState()
      return `Could not reach ${name}.`
    }
  }

  // ================= 4B: الجمع والتعدين والصناعة =================

  if (action === 'collect_items') {
    return await doCollect(bot, arg, arg2, ctrl)
  }

  if (action === 'mine_block') {
    const blockAlias = arg || target
    const countArg = arg2
    const timeArg = arg3
    return await doMine(bot, blockAlias, countArg, timeArg, ctrl)
  }

  if (action === 'place_block') {
    return await doPlace(bot, arg || target)
  }

  if (action === 'craft_item') {
    return await doCraft(bot, arg || target, arg2)
  }

  // ================= 4C: الدفاع والبقاء =================

  if (action === 'attack_mobs') {
    return await doKillMobs(bot, arg, arg2, ctrl)
  }

  if (action === 'attack_target') {
    return await doAttackPlayer(bot, target || arg, arg2, ctrl, senderName)
  }

  if (action === 'flee') {
    return await doFlee(bot, arg, ctrl)
  }

  if (action === 'escape') {
    return await doEscape(bot, ctrl)
  }

  if (action === 'danger_mode') {
    return await doDanger(bot, arg, arg2, ctrl, senderName)
  }

  if (action === 'protect_owner') {
    return await doProtect(bot, arg, arg2, ctrl, senderName)
  }

  if (action === 'eat_food') {
    return await eatBestFood(bot)
  }

  // ================= المنازل =================

  if (action === 'set_home') {
    const name = normalizeName(arg || 'home')
    const saved = setHome(name, bot.entity.position)
    const { x, y, z } = saved.pos
    return `Home '${saved.name}' saved at (${Math.round(x)}, ${Math.round(y)}, ${Math.round(z)}).`
  }

  if (action === 'go_home') {
    const name = normalizeName(arg || 'home')
    const home = getHome(name)
    if (!home) return `Home '${name}' not found. Use !homes to see saved homes.`

    const { x, y, z } = home.pos
    setState({
      mode: 'goto',
      targetPlayer: null,
      lastPos: { x, y, z }
    })

    try {
      await withTimeout(
        bot.pathfinder.goto(new GoalNear(x, y, z, 2)),
        ACTION_TIMEOUT_MS,
        () => stopMovement(bot)
      )
      if (wasInterrupted()) return null
      clearState()
      return `Reached home '${name}'.`
    } catch {
      if (wasInterrupted()) return null
      stopMovement(bot)
      return `Could not reach home '${name}'.`
    }
  }

  if (action === 'list_homes') return formatHomesList()

  if (action === 'del_home') {
    const name = normalizeName(arg || 'home')
    const ok = deleteHome(name)
    return ok ? `Deleted home '${name}'.` : `Home '${name}' not found.`
  }

  // ================= المخزون والمسح =================

  if (action === 'drop_item') {
    const item = findInventoryItem(bot, arg)
    if (!item) return `I don't have '${arg}'.`

    const requested = arg2 ? parseInt(arg2, 10) : 1
    const count = Math.max(1, Math.min(item.count, isNaN(requested) ? 1 : requested))

    try {
      await bot.toss(item.type, null, count)
      return `Dropped ${item.name} x${count}.`
    } catch {
      return `Could not drop ${item.name}.`
    }
  }

  if (action === 'equip_item') {
    const item = findInventoryItem(bot, arg)
    if (!item) return `I don't have '${arg}'.`
    try {
      await bot.equip(item, 'hand')
      return `Equipped ${item.name}.`
    } catch {
      return `Could not equip ${item.name}.`
    }
  }

  if (action === 'scan') return buildScanReport(bot)

  if (action === 'say_pos') {
    const p = bot.entity.position
    return `I am at (${Math.round(p.x)}, ${Math.round(p.y)}, ${Math.round(p.z)}).`
  }

  if (action === 'say_hp') return `HP: ${Math.round(bot.health)}/20.`
  if (action === 'say_food') return `Food: ${Math.round(bot.food)}/20.`
  if (action === 'say_inv') return sayInventory(bot)

  if (action === 'jump') {
    bot.setControlState('jump', true)
    setTimeout(() => bot.setControlState('jump', false), 300)
    return res.reply || 'Jumping!'
  }

  if (action === 'look_at_sender') {
    const name = target || senderName
    const entity = getPlayerEntity(bot, name)
    if (!entity) return `I can't see ${name}.`
    try {
      await withTimeout(bot.lookAt(entity.position.offset(0, 1.6, 0)), 3000)
      return `Looking at ${name}.`
    } catch {
      return 'Could not look.'
    }
  }

  if (action === 'dance') {
    try {
      for (let i = 0; i < 3; i++) {
        bot.setControlState('jump', true)
        await bot.waitForTicks(5)
        bot.setControlState('jump', false)
        await bot.look(bot.entity.yaw + Math.PI / 2, 0, true)
        await bot.waitForTicks(5)
      }
    } catch {}
    return res.reply || 'Danced!'
  }

  if (action === 'spin') {
    try {
      const startYaw = bot.entity.yaw
      for (let i = 1; i <= 8; i++) {
        await bot.look(startYaw + (Math.PI * 2 * i) / 8, 0, true)
        await bot.waitForTicks(2)
      }
    } catch {}
    return res.reply || 'Spun!'
  }

  if (action === 'say') return res.reply || ''

  return `[${action}] not implemented yet.`
}

function onBotDeath(bot) {
  stopMovement(bot)
  const state = loadState()
  if (state.mode === 'idle') return

  if (state.mode === 'follow' && state.targetPlayer) {
    const entity = getPlayerEntity(bot, state.targetPlayer)
    if (entity) {
      const p = entity.position
      state.lastPos = { x: p.x, y: p.y, z: p.z }
    }
  } else if (bot.entity?.position) {
    const p = bot.entity.position
    state.lastPos = { x: p.x, y: p.y, z: p.z }
  }

  setState(state)
  console.log(`[DEATH] Saved state: mode=${state.mode} target=${state.targetPlayer || '-'} lastPos=${state.lastPos ? `${Math.round(state.lastPos.x)},${Math.round(state.lastPos.y)},${Math.round(state.lastPos.z)}` : '-'}`)
}

async function resumeAfterDeath(bot) {
  const state = loadState()
  if (!state || state.mode === 'idle') return

  await bot.waitForTicks(30)

  const fresh = loadState()
  if (fresh.mode === 'idle') return

  if (fresh.mode === 'follow' && fresh.targetPlayer) {
    const entity = getPlayerEntity(bot, fresh.targetPlayer)
    if (entity) {
      bot.pathfinder.setGoal(new GoalFollow(entity, 2), true)
      console.log(`[RESPAWN] Resumed following ${fresh.targetPlayer}`)
      return
    }

    if (fresh.lastPos) {
      const { x, y, z } = fresh.lastPos
      try {
        await withTimeout(
          bot.pathfinder.goto(new GoalNear(x, y, z, 2)),
          15000,
          () => stopMovement(bot)
        )
        console.log(`[RESPAWN] Returned to last known position (${Math.round(x)},${Math.round(y)},${Math.round(z)})`)

        const entity2 = getPlayerEntity(bot, fresh.targetPlayer)
        if (entity2 && loadState().mode === 'follow') {
          bot.pathfinder.setGoal(new GoalFollow(entity2, 2), true)
          console.log(`[RESPAWN] Re-attached follow to ${fresh.targetPlayer}`)
        }
      } catch {
        stopMovement(bot)
        console.log('[RESPAWN] Return path timed out or blocked.')
      }
    }
  } else if (fresh.mode === 'goto' && fresh.lastPos) {
    const { x, y, z } = fresh.lastPos
    try {
      await withTimeout(
        bot.pathfinder.goto(new GoalNear(x, y, z, 2)),
        15000,
        () => stopMovement(bot)
      )
      console.log(`[RESPAWN] Returned to goto target (${Math.round(x)},${Math.round(y)},${Math.round(z)})`)
      clearState()
    } catch {
      stopMovement(bot)
      console.log('[RESPAWN] Could not return to goto target.')
    }
  }
}

module.exports = {
  setupActions,
  executeAction,
  stopMovement,
  requestStop,
  resetInterrupt,
  onBotDeath,
  resumeAfterDeath
}
