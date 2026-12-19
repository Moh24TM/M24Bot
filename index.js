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
  requestStop,
  resetInterrupt,
  onBotDeath,
  resumeAfterDeath
} = require('./actions')
const { autoEquipBestArmor } = require('./armor')
const { autoEquipTotem, isTotem, OFFHAND_SLOT } = require('./totem')

const CONFIG = {
  host: process.env.MC_HOST,
  port: Number(process.env.MC_PORT || 25565),
  version: process.env.MC_VERSION || '1.20.1',
  username: process.env.MC_USERNAME || 'Ember',
  auth: process.env.MC_AUTH || 'offline',
}

const CMD_PREFIX = process.env.CMD_PREFIX || '!'
const CHAT_PREFIX = process.env.CHAT_PREFIX || '@'
const IGNORE_UNKNOWN_CMD = process.env.IGNORE_UNKNOWN_CMD === 'true'
const AUTO_ARMOR = process.env.AUTO_ARMOR !== 'false'
const AUTO_ARMOR_ON_PICKUP = process.env.AUTO_ARMOR_ON_PICKUP !== 'false'
const AUTO_TOTEM = process.env.AUTO_TOTEM !== 'false'

let isBusy = false

function startBot() {
  if (!CONFIG.host) {
    console.error('[ERROR] MC_HOST missing in .env')
    process.exit(1)
  }

  console.log(`[BOT] Connecting to ${CONFIG.host}:${CONFIG.port} (${CONFIG.version})...`)
  const bot = mineflayer.createBot(CONFIG)
  bot.loadPlugin(pathfinder)

  let hasSpawnedOnce = false
  let inventoryListenerAttached = false

  const equipGearSilently = () => {
    if (AUTO_ARMOR) {
      autoEquipBestArmor(bot, { silent: true }).catch(() => {})
    }
    if (AUTO_TOTEM) {
      autoEquipTotem(bot, { silent: true }).catch(() => {})
    }
  }

  // استدعاء استعادة التوتيم مسموح حتى أثناء القتال/الحماية (isBusy)
  let totemDebounce = null
  const scheduleTotemRecovery = (delay = 120) => {
    if (!AUTO_TOTEM) return
    clearTimeout(totemDebounce)
    totemDebounce = setTimeout(() => {
      autoEquipTotem(bot, { silent: true }).catch(() => {})
    }, delay)
  }

  // عند التقاط درع أو توتيم جديد من الأرض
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
    }, 400)
  })

  // استهلاك التوتيم في ماين كرافت يرسل entityStatus = 35
  bot.on('entityStatus', (entity, status) => {
    if (entity && entity === bot.entity && status === 35) {
      scheduleTotemRecovery(100)
    }
  })

  bot.on('health', () => {
    scheduleTotemRecovery(150)
  })

  bot.on('entityHurt', (entity) => {
    if (entity && entity === bot.entity) {
      scheduleTotemRecovery(150)
    }
  })

  bot.on('spawn', async () => {
    if (!hasSpawnedOnce) {
      hasSpawnedOnce = true
      setupActions(bot)
      console.log(`[BOT] ${bot.username} joined the server.`)
      equipGearSilently()
    } else {
      console.log(`[BOT] Respawned.`)
      equipGearSilently()
      resumeAfterDeath(bot).catch(err => console.error('[RESPAWN ERROR]', err.message))
    }

    // ربط مراقبة تغير خانة اليد الثانية مرة واحدة فقط
    if (!inventoryListenerAttached && bot.inventory) {
      inventoryListenerAttached = true
      bot.inventory.on('updateSlot', (slot, oldItem, newItem) => {
        if (slot !== OFFHAND_SLOT) return
        if (isTotem(oldItem) && !isTotem(newItem)) {
          scheduleTotemRecovery(100)
        } else if (!isTotem(newItem)) {
          scheduleTotemRecovery(150)
        }
      })
    }
  })

  bot.on('death', () => {
    console.log(`[BOT] Died.`)
    onBotDeath(bot)
  })

  bot.on('chat', async (username, message) => {
    if (username === bot.username) return

    const text = String(message || '').trim()
    if (!text) return

    // ================= مسار الأوامر ! (Owner فقط) =================
    if (text.startsWith(CMD_PREFIX)) {
      if (!isOwner(username)) return

      const rawCmd = text.slice(CMD_PREFIX.length).trim()
      if (!rawCmd) return

      const res = matchCommand(rawCmd, username)
      if (!res.matched) {
        if (!IGNORE_UNKNOWN_CMD && !isBusy) {
          bot.chat('Unknown command.')
        }
        return
      }

      // أولوية المقاطعة الفورية لأمر stop حتى لو كان البوت مشغولاً
      if (isBusy) {
        if (res.id === 'stop') {
          requestStop(bot)
          bot.chat('Stopped.')
          console.log('[INTERRUPT] Owner forced stop.')
        } else {
          console.log(`[BUSY-CMD] Ignored from ${username}: ${text}`)
        }
        return
      }

      resetInterrupt()
      isBusy = true
      try {
        console.log(
          `[CMD] ${username} -> ${res.id} | action=${res.action} | target=${res.target || '-'} | arg=${res.arg || '-'} | arg2=${res.arg2 || '-'} | arg3=${res.arg3 || '-'}`
        )

        if (res.status === 'planned') {
          bot.chat(`[${res.id}] not implemented yet.`)
        } else {
          const reply = await executeAction(bot, res, username)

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
        console.error('[CMD ERROR]', err.message)
      } finally {
        isBusy = false
        // بعد انتهاء أي أمر نتأكد أن التوتيم في مكانه
        if (AUTO_TOTEM) scheduleTotemRecovery(100)
      }
      return
    }

    // ================= مسار الشات @ (للجميع مع AI) =================
    if (text.startsWith(CHAT_PREFIX)) {
      if (isBusy) {
        console.log(`[BUSY-CHAT] Ignored from ${username}: ${text}`)
        return
      }

      const userMessage = text.slice(CHAT_PREFIX.length).trim()
      if (!userMessage) return

      isBusy = true
      const t0 = Date.now()
      try {
        console.log(`[ASK] ${username}: ${userMessage}`)
        const reply = await askChatLLM(username, userMessage)
        const ms = Date.now() - t0

        if (reply) {
          bot.chat(String(reply).slice(0, 250))
          console.log(`[REPLY] (${ms}ms) ${reply}`)
        } else {
          console.log(`[REPLY] (${ms}ms) empty reply`)
        }
      } catch (err) {
        console.error(`[LLM ERROR] (${Date.now() - t0}ms) ${err.message}`)
      } finally {
        isBusy = false
      }
      return
    }
  })

  bot.on('kicked', (reason) => {
    console.log('[KICKED]', reason)
  })

  bot.on('error', (err) => {
    console.error('[ERROR]', err.message)
  })

  bot.on('end', () => {
    stopMovement(bot)
    console.log('[END] Disconnected. Reconnecting in 15s...')
    setTimeout(startBot, 15000)
  })
}

startBot()
