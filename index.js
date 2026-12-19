const path = require('path')
require('dotenv').config({ path: path.join(__dirname, '.env') })

const mineflayer = require('mineflayer')
const { pathfinder } = require('mineflayer-pathfinder')

const { askChatLLM } = require('./chatLLM')
const { isOwner, matchCommand } = require('./commandEngine')
const {
  setupActions,
  executeAction,
  stopMovement,
  startAction,
  requestStop,
  wasInterrupted,
  onBotDeath,
  resumeAfterDeath
} = require('./actions')
const { autoEquipBestArmor } = require('./armor')
const { autoEquipTotem, isTotem, getOffhandItem, OFFHAND_SLOT } = require('./totem')
const { doBotFight, doProtect } = require('./combat')
const { clearState } = require('./stateStore')
const registry = require('./botRegistry')

const BASE_CONFIG = {
  host: process.env.MC_HOST,
  port: Number(process.env.MC_PORT || 25565),
  version: process.env.MC_VERSION || '1.20.1',
  username: process.env.MC_USERNAME || 'Ember',
  auth: process.env.MC_AUTH || 'offline'
}

const CMD_PREFIX = process.env.CMD_PREFIX || '!'
const CHAT_PREFIX = process.env.CHAT_PREFIX || '@'
const IGNORE_UNKNOWN_CMD = process.env.IGNORE_UNKNOWN_CMD === 'true'
const AUTO_ARMOR = process.env.AUTO_ARMOR !== 'false'
const AUTO_ARMOR_ON_PICKUP = process.env.AUTO_ARMOR_ON_PICKUP !== 'false'
const AUTO_TOTEM = process.env.AUTO_TOTEM !== 'false'
const MAX_BOTS = Number(process.env.MAX_BOTS || 5)

const pendingReconnects = new Set()
let swarmProtectGeneration = 0

function attachGearEvents(bot) {
  let totemDebounce = null
  const scheduleTotemRecovery = (delay = 200) => {
    if (!AUTO_TOTEM) return
    if (isTotem(getOffhandItem(bot))) return
    clearTimeout(totemDebounce)
    totemDebounce = setTimeout(() => {
      if (isTotem(getOffhandItem(bot))) return
      autoEquipTotem(bot, { silent: true }).catch(() => {})
    }, delay)
  }

  let gearDebounce = null
  bot.on('playerCollect', (collector) => {
    if (!collector || collector.username !== bot.username) return
    clearTimeout(gearDebounce)
    gearDebounce = setTimeout(() => {
      if (AUTO_ARMOR && AUTO_ARMOR_ON_PICKUP) {
        autoEquipBestArmor(bot, { silent: true }).catch(() => {})
      }
      if (AUTO_TOTEM) {
        autoEquipTotem(bot, { silent: true }).catch(() => {})
      }
    }, 500)
  })

  bot.on('entityStatus', (entity, status) => {
    if (entity && entity === bot.entity && status === 35) {
      scheduleTotemRecovery(100)
    }
  })

  bot.on('health', () => scheduleTotemRecovery(400))
  bot.on('entityHurt', (entity) => {
    if (entity && entity === bot.entity) scheduleTotemRecovery(300)
  })

  let invAttached = false
  bot.on('spawn', () => {
    if (!invAttached && bot.inventory) {
      invAttached = true
      bot.inventory.on('updateSlot', (slot, oldItem, newItem) => {
        if (slot !== OFFHAND_SLOT) return
        if (isTotem(oldItem) && !isTotem(newItem)) scheduleTotemRecovery(100)
        else if (!isTotem(newItem)) scheduleTotemRecovery(200)
      })
    }
  })
}

function buildBotsSummary() {
  const bots = registry.getAllActiveBots()
  if (!bots.length) return 'No active bots.'
  const mainName = registry.getMainBotName()
  const parts = bots.slice(0, 6).map(b => {
    const role = b.username.toLowerCase() === mainName ? 'main' : 'sub'
    const p = b.entity?.position
    const pos = p ? `${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}` : '?'
    const hp = typeof b.health === 'number' ? Math.round(b.health) : '?'
    const duel = registry.getDuelFor(b.username)
    const state = duel ? `duel:${duel.opponent}` : (b._isBusy ? 'busy' : 'idle')
    return `${b.username}(${role},hp:${hp},${state},${pos})`
  })
  const suffix = bots.length > 6 ? ` +${bots.length - 6} more` : ''
  return `Bots (${bots.length}): ${parts.join(' | ')}${suffix}`
}

function spawnSecondaryBot(name) {
  const clean = String(name || '').trim()
  const main = registry.getMainBot()
  if (!/^[A-Za-z0-9_]{3,16}$/.test(clean)) {
    if (main) main.chat('Invalid bot name (3-16 letters/numbers/_).')
    return
  }

  const lower = clean.toLowerCase()
  if (['all', 'bots'].includes(lower)) {
    if (main) main.chat(`Name '${clean}' is reserved.`)
    return
  }

  const key = lower
  if (registry.getActiveBot(clean)) {
    if (main) main.chat(`Bot '${clean}' is already active.`)
    return
  }

  const total = registry.getAllActiveBots().length + pendingReconnects.size
  if (total >= MAX_BOTS) {
    if (main) main.chat(`Max bots limit (${MAX_BOTS}) reached.`)
    return
  }

  console.log(`[MANAGER] Spawning secondary bot: ${clean}`)
  registry.registerBot({ username: clean }, false)
  registry.unregisterActive(clean)
  pendingReconnects.add(key)
  startBotInstance(clean, false)
}

function despawnBot(name, requesterBot) {
  const clean = String(name || '').trim()
  const key = clean.toLowerCase()
  const mainName = registry.getMainBotName()

  if (key === mainName) {
    requesterBot.chat('Cannot despawn main bot.')
    return
  }

  const target = registry.getActiveBot(clean)
  if (!target) {
    requesterBot.chat(`Bot '${clean}' is not active.`)
    return
  }

  const duel = registry.getDuelFor(clean)
  if (duel) registry.endDuel(clean, duel.opponent)

  target._despawned = true
  pendingReconnects.delete(key)
  registry.unregisterActive(target)
  try {
    stopMovement(target)
    target.quit('despawned')
  } catch {}
  requesterBot.chat(`Despawned '${clean}'.`)
}

async function runDuelist(bot, opponentName) {
  const gen = startAction(bot)
  bot._isBusy = true
  bot._busyGen = gen

  const opts = {
    wasInterrupted: () => wasInterrupted(bot, gen) || !registry.areInDuel(bot.username, opponentName),
    stopMovement
  }

  try {
    await doBotFight(bot, opponentName, opts)
  } catch (err) {
    console.error(`[DUEL ERROR:${bot.username}]`, err.message)
  } finally {
    stopMovement(bot)
    if (bot._busyGen === gen) bot._isBusy = false
  }
}

async function handleDuelCommand(res, requesterBot) {
  if (String(res.arg || '').toLowerCase() === 'stop') {
    const list = registry.endAllDuels()
    for (const d of list) {
      const b1 = registry.getActiveBot(d.a)
      const b2 = registry.getActiveBot(d.b)
      if (b1) { requestStop(b1); b1._isBusy = false }
      if (b2) { requestStop(b2); b2._isBusy = false }
    }
    requesterBot.chat('All duels stopped.')
    return
  }

  const name1 = res.arg
  const name2 = res.arg2
  if (!name1 || !name2) {
    requesterBot.chat('Usage: !botfight <bot1> <bot2> [time]  |  !botfight stop')
    return
  }

  if (name1.toLowerCase() === name2.toLowerCase()) {
    requesterBot.chat('Cannot fight itself.')
    return
  }

  const bot1 = registry.getActiveBot(name1)
  const bot2 = registry.getActiveBot(name2)

  if (!bot1 || !bot2) {
    requesterBot.chat('Both bots must be active. Use !bots to see active bots.')
    return
  }

  const existing1 = registry.getDuelFor(bot1.username)
  if (existing1) registry.endDuel(bot1.username, existing1.opponent)
  const existing2 = registry.getDuelFor(bot2.username)
  if (existing2) registry.endDuel(bot2.username, existing2.opponent)

  let timeSec = res.arg3 !== undefined && res.arg3 !== null && res.arg3 !== ''
    ? parseInt(res.arg3, 10)
    : 30
  if (isNaN(timeSec) || timeSec < 5) timeSec = 30
  if (timeSec > 60) timeSec = 60

  const durationMs = timeSec * 1000

  requestStop(bot1)
  requestStop(bot2)
  bot1._isBusy = false
  bot2._isBusy = false

  registry.registerDuel(bot1.username, bot2.username, durationMs)
  requesterBot.chat(`Duel started: ${bot1.username} vs ${bot2.username} (${timeSec}s).`)

  runDuelist(bot1, bot2.username)
  runDuelist(bot2, bot1.username)

  setTimeout(() => {
    if (registry.areInDuel(bot1.username, bot2.username)) {
      registry.endDuel(bot1.username, bot2.username)
    }
    try { requestStop(bot1) } catch {}
    try { requestStop(bot2) } catch {}
    bot1._isBusy = false
    bot2._isBusy = false
    if (requesterBot && requesterBot.entity) {
      requesterBot.chat(`Duel ended: ${bot1.username} vs ${bot2.username}.`)
    }
  }, durationMs)
}

async function runProtector(bot, ownerName, timeSec, radius, genGlobal) {
  const gen = startAction(bot)
  bot._isBusy = true
  bot._busyGen = gen

  const opts = {
    wasInterrupted: () => wasInterrupted(bot, gen) || genGlobal !== swarmProtectGeneration,
    stopMovement
  }

  try {
    await doProtect(bot, timeSec, radius, opts, ownerName)
  } catch (err) {
    console.error(`[PROTECTALL ERROR:${bot.username}]`, err.message)
  } finally {
    stopMovement(bot)
    if (bot._busyGen === gen) bot._isBusy = false
  }
}

async function handleProtectAllCommand(res, requesterBot, ownerName) {
  if (String(res.arg || '').toLowerCase() === 'stop') {
    swarmProtectGeneration++
    registry.endAllDuels()
    for (const b of registry.getAllActiveBots()) {
      requestStop(b)
      b._isBusy = false
    }
    requesterBot.chat('All-bot protection stopped.')
    return
  }

  let timeSec = res.arg !== undefined && res.arg !== null && res.arg !== ''
    ? parseInt(res.arg, 10)
    : 30
  if (isNaN(timeSec)) timeSec = 30
  if (timeSec === -1) timeSec = 60
  if (timeSec < 5) timeSec = 5
  if (timeSec > 60) timeSec = 60

  let radius = res.arg2 !== undefined && res.arg2 !== null && res.arg2 !== ''
    ? parseInt(res.arg2, 10)
    : 8
  if (isNaN(radius) || radius < 2) radius = 8
  if (radius > 32) radius = 32

  const bots = registry.getAllActiveBots().filter(b => b && b.entity)
  if (!bots.length) {
    requesterBot.chat('No active bots to protect owner.')
    return
  }

  swarmProtectGeneration++
  const gen = swarmProtectGeneration
  registry.endAllDuels()
  for (const b of bots) {
    requestStop(b)
    b._isBusy = false
  }

  requesterBot.chat(`All bots protecting ${ownerName} for ${timeSec}s (radius ${radius}).`)

  bots.forEach((b, i) => {
    setTimeout(() => {
      if (!b || !b.entity) return
      runProtector(b, ownerName, timeSec, radius, gen)
    }, i * 400)
  })

  setTimeout(() => {
    if (gen !== swarmProtectGeneration) return
    for (const b of registry.getAllActiveBots()) {
      if (b._isBusy) {
        requestStop(b)
        b._isBusy = false
      }
    }
    if (requesterBot && requesterBot.entity) {
      requesterBot.chat(`All-bot protection ended.`)
    }
  }, timeSec * 1000 + 400 * bots.length + 250)
}

function stopAllBots(requesterBot) {
  swarmProtectGeneration++
  registry.endAllDuels()
  for (const b of registry.getAllActiveBots()) {
    requestStop(b)
    b._isBusy = false
  }
  requesterBot.chat('All bots stopped.')
}

async function handleBroadcastCommand(requesterBot, ownerName, subCmd) {
  const res = matchCommand(subCmd, ownerName)
  if (!res.matched) {
    requesterBot.chat(`Unknown command for !all: "${subCmd}"`)
    return
  }

  const forbidden = new Set(['spawn_bot', 'despawn_bot', 'list_bots', 'bot_fight', 'protect_all', 'stop_all'])
  if (forbidden.has(res.action)) {
    requesterBot.chat(`"${subCmd}" cannot be used with !all.`)
    return
  }

  const bots = registry.getAllActiveBots()
  if (!bots.length) {
    requesterBot.chat('No active bots.')
    return
  }

  swarmProtectGeneration++
  registry.endAllDuels()

  if (res.action === 'stop') {
    for (const b of bots) {
      requestStop(b)
      b._isBusy = false
    }
    requesterBot.chat(`Stopped all bots (${bots.length}).`)
    return
  }

  requesterBot.chat(`All bots (${bots.length}) -> ${subCmd}`)

  bots.forEach((b, i) => {
    setTimeout(async () => {
      if (!b || !b.entity) return

      requestStop(b)
      const gen = startAction(b)
      b._isBusy = true
      b._busyGen = gen

      try {
        const reply = await executeAction(b, res, ownerName, gen)
        const text = Array.isArray(reply) ? reply.join(' | ') : reply
        if (text) console.log(`[ALL:${b.username}] ${text}`)
      } catch (err) {
        console.error(`[ALL ERROR:${b.username}]`, err.message)
      } finally {
        if (b._busyGen === gen) b._isBusy = false
        if (AUTO_TOTEM) autoEquipTotem(b, { silent: true }).catch(() => {})
      }
    }, i * 400)
  })
}

async function handleCommandForBot(bot, username, rawCmd) {
  const trimmed = String(rawCmd || '').trim()

  const allMatch = /^all\s+(.+)$/i.exec(trimmed)
  if (allMatch) {
    await handleBroadcastCommand(bot, username, allMatch[1].trim())
    return
  }

  if (/^all$/i.test(trimmed)) {
    bot.chat('Usage: !all <command> (e.g. !all stop, !all follow, !all mine wood 3)')
    return
  }

  const res = matchCommand(trimmed, username)
  if (!res.matched) {
    if (!IGNORE_UNKNOWN_CMD && !bot._isBusy) bot.chat('Unknown command.')
    return
  }

  if (res.id === 'stop') {
    requestStop(bot)
    bot.chat('Stopped.')
    console.log(`[INTERRUPT:${bot.username}] Owner forced stop.`)
    return
  }

  if (bot._isBusy) {
    if (res.id === 'stop_all') {
      stopAllBots(bot)
      return
    }
    if (res.id === 'protect_all') {
      await handleProtectAllCommand(res, bot, username)
      return
    }
    if (res.id === 'botfight') {
      await handleDuelCommand(res, bot)
      return
    }
    if (res.id === 'spawn_bot' || res.id === 'despawn_bot' || res.id === 'list_bots') {
      // allowed
    } else {
      console.log(`[BUSY-CMD:${bot.username}] Ignored: ${trimmed}`)
      return
    }
  }

  if (res.action === 'spawn_bot') {
    spawnSecondaryBot(res.arg)
    return
  }

  if (res.action === 'despawn_bot') {
    despawnBot(res.arg, bot)
    return
  }

  if (res.action === 'list_bots') {
    bot.chat(buildBotsSummary())
    return
  }

  if (res.action === 'bot_fight') {
    await handleDuelCommand(res, bot)
    return
  }

  if (res.action === 'protect_all') {
    await handleProtectAllCommand(res, bot, username)
    return
  }

  if (res.action === 'stop_all') {
    stopAllBots(bot)
    return
  }

  const gen = startAction(bot)
  bot._isBusy = true
  bot._busyGen = gen

  try {
    console.log(
      `[CMD:${bot.username}] ${username} -> ${res.id} | action=${res.action} | arg=${res.arg || '-'} | arg2=${res.arg2 || '-'}`
    )

    if (res.status === 'planned') {
      bot.chat(`[${res.id}] not implemented yet.`)
    } else {
      const reply = await executeAction(bot, res, username, gen)
      if (Array.isArray(reply)) {
        for (const line of reply) {
          if (!line) continue
          bot.chat(String(line).slice(0, 250))
          await bot.waitForTicks(4)
        }
      } else if (reply) {
        bot.chat(String(reply).slice(0, 250))
      }
    }
  } catch (err) {
    console.error(`[CMD ERROR:${bot.username}]`, err.message)
  } finally {
    if (bot._busyGen === gen) bot._isBusy = false
    if (AUTO_TOTEM) {
      autoEquipTotem(bot, { silent: true }).catch(() => {})
    }
  }
}

async function handleChatLLM(bot, username, userMessage) {
  if (bot._isBusy) {
    console.log(`[BUSY-CHAT:${bot.username}] Ignored from ${username}: ${userMessage}`)
    return
  }

  bot._isBusy = true
  const t0 = Date.now()
  try {
    console.log(`[ASK:${bot.username}] ${username}: ${userMessage}`)
    const reply = await askChatLLM(username, userMessage, bot.username)
    const ms = Date.now() - t0

    if (reply) {
      bot.chat(String(reply).slice(0, 250))
      console.log(`[REPLY:${bot.username}] (${ms}ms) ${reply}`)
    } else {
      console.log(`[REPLY:${bot.username}] (${ms}ms) empty reply`)
    }
  } catch (err) {
    console.error(`[LLM ERROR:${bot.username}] (${Date.now() - t0}ms) ${err.message}`)
  } finally {
    bot._isBusy = false
  }
}

function startBotInstance(username, isMain = false) {
  if (!BASE_CONFIG.host) {
    console.error('[ERROR] MC_HOST missing in .env')
    process.exit(1)
  }

  const cfg = { ...BASE_CONFIG, username }
  const key = username.toLowerCase()

  console.log(`[BOT:${username}] Connecting to ${cfg.host}:${cfg.port} (${cfg.version})...`)
  const bot = mineflayer.createBot(cfg)
  bot._isMain = isMain
  bot._isBusy = false
  bot._interrupted = false
  bot._despawned = false
  bot._actionGen = 0
  bot._busyGen = undefined
  bot.loadPlugin(pathfinder)

  if (isMain) {
    registry.registerBot(bot, true)
  } else if (!registry.getActiveBot(username)) {
    registry.registerBot({ username }, false)
    registry.unregisterActive(username)
  }

  let hasSpawnedOnce = false
  attachGearEvents(bot)

  const equipGearSilently = () => {
    if (AUTO_ARMOR) autoEquipBestArmor(bot, { silent: true }).catch(() => {})
    if (AUTO_TOTEM) autoEquipTotem(bot, { silent: true }).catch(() => {})
  }

  bot.once('spawn', () => {
    pendingReconnects.delete(key)
    registry.registerBot(bot, isMain)
  })

  bot.on('spawn', async () => {
    if (!hasSpawnedOnce) {
      hasSpawnedOnce = true
      setupActions(bot)
      console.log(`[BOT:${bot.username}] joined the server.`)
      equipGearSilently()
    } else {
      console.log(`[BOT:${bot.username}] Respawned.`)
      equipGearSilently()
      const duel = registry.getDuelFor(bot.username)
      if (!duel) {
        resumeAfterDeath(bot).catch(err => console.error(`[RESPAWN ERROR:${bot.username}]`, err.message))
      }
    }
  })

  bot.on('death', () => {
    console.log(`[BOT:${bot.username}] Died.`)
    bot._actionGen = (bot._actionGen || 0) + 1
    bot._interrupted = true
    bot._isBusy = false
    stopMovement(bot)

    const duel = registry.getDuelFor(bot.username)
    if (duel) {
      registry.endDuel(bot.username, duel.opponent)
      const other = registry.getActiveBot(duel.opponent)
      if (other) {
        requestStop(other)
        other._isBusy = false
      }
      clearState(bot.username)
    } else {
      onBotDeath(bot)
    }
  })

  bot.on('chat', async (username, message) => {
    if (username === bot.username) return

    const text = String(message || '').trim()
    if (!text) return

    if (text.startsWith(CMD_PREFIX)) {
      if (!isOwner(username)) return

      const rawCmd = text.slice(CMD_PREFIX.length).trim()
      if (!rawCmd) return

      if (/^all(\s|$)/i.test(rawCmd)) {
        const mainBot = registry.getMainBot()
        const isExecutor = mainBot ? (bot === mainBot) : (registry.getAllActiveBots()[0] === bot)
        if (!isExecutor) return
        await handleCommandForBot(bot, username, rawCmd)
        return
      }

      const firstSpace = rawCmd.indexOf(' ')
      const firstWord = (firstSpace === -1 ? rawCmd : rawCmd.slice(0, firstSpace)).toLowerCase()
      const rest = firstSpace === -1 ? '' : rawCmd.slice(firstSpace + 1).trim()

      if (rest && registry.isManagedBot(firstWord)) {
        if (bot.username.toLowerCase() === firstWord) {
          await handleCommandForBot(bot, username, rest)
        }
        return
      }

      const mainBot = registry.getMainBot()
      const isExecutor = mainBot ? (bot === mainBot) : (registry.getAllActiveBots()[0] === bot)
      if (!isExecutor) return

      await handleCommandForBot(bot, username, rawCmd)
      return
    }

    if (text.startsWith(CHAT_PREFIX)) {
      const afterPrefix = text.slice(CHAT_PREFIX.length).trim()
      if (!afterPrefix) return

      const firstSpace = afterPrefix.indexOf(' ')
      const firstWord = (firstSpace === -1 ? afterPrefix : afterPrefix.slice(0, firstSpace)).toLowerCase()
      const rest = firstSpace === -1 ? '' : afterPrefix.slice(firstSpace + 1).trim()

      if (firstSpace !== -1 && registry.isManagedBot(firstWord)) {
        if (bot.username.toLowerCase() !== firstWord) return
        if (!rest) return
        await handleChatLLM(bot, username, rest)
        return
      }

      const mainBot = registry.getMainBot()
      const isExecutor = mainBot ? (bot === mainBot) : (registry.getAllActiveBots()[0] === bot)
      if (!isExecutor) return

      await handleChatLLM(bot, username, afterPrefix)
      return
    }
  })

  bot.on('whisper', async (username, message) => {
    if (username === bot.username) return
    if (!isOwner(username)) return

    const text = String(message || '').trim()
    if (!text) return

    if (text.startsWith(CMD_PREFIX)) {
      const rawCmd = text.slice(CMD_PREFIX.length).trim()
      if (!rawCmd) return
      await handleCommandForBot(bot, username, rawCmd)
      return
    }

    if (text.startsWith(CHAT_PREFIX)) {
      const msg = text.slice(CHAT_PREFIX.length).trim()
      if (msg) await handleChatLLM(bot, username, msg)
    }
  })

  bot.on('kicked', (reason) => console.log(`[KICKED:${bot.username}]`, reason))
  bot.on('error', (err) => console.error(`[ERROR:${bot.username}]`, err.message))

  bot.on('end', () => {
    stopMovement(bot)
    registry.unregisterActive(bot)

    const duel = registry.getDuelFor(bot.username)
    if (duel) {
      registry.endDuel(bot.username, duel.opponent)
      const other = registry.getActiveBot(duel.opponent)
      if (other) {
        requestStop(other)
        other._isBusy = false
      }
    }

    if (bot._despawned) {
      console.log(`[END:${bot.username}] Despawned.`)
      return
    }

    console.log(`[END:${bot.username}] Disconnected. Reconnecting in 15s...`)
    pendingReconnects.add(key)
    setTimeout(() => {
      pendingReconnects.delete(key)
      startBotInstance(username, isMain)
    }, 15000)
  })

  return bot
}

startBotInstance(BASE_CONFIG.username, true)
