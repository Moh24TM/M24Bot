// totem.js — إدارة توتيم البقاء تلقائياً في اليد الثانية (Off-hand)

const TOTEM_NAME = 'totem_of_undying'
const OFFHAND_SLOT = 45

let equipping = false

function isTotem(item) {
  return !!item && item.name === TOTEM_NAME
}

function getOffhandItem(bot) {
  try {
    return bot.inventory?.slots?.[OFFHAND_SLOT] || null
  } catch {
    return null
  }
}

function findTotemInInventory(bot) {
  if (!bot || !bot.inventory) return null

  const items = bot.inventory.items()
  for (const item of items) {
    if (!isTotem(item)) continue
    if (item.slot === OFFHAND_SLOT) continue
    return item
  }
  return null
}

async function autoEquipTotem(bot, opts = {}) {
  const silent = !!opts.silent
  if (!bot || !bot.inventory || !bot.entity) {
    return silent ? null : 'Bot inventory not ready.'
  }

  if (equipping) return null

  const currentOffhand = getOffhandItem(bot)
  if (isTotem(currentOffhand)) {
    return silent ? null : 'Totem already equipped in off-hand.'
  }

  const totem = findTotemInInventory(bot)
  if (!totem) {
    return silent ? null : 'No totem_of_undying in inventory.'
  }

  equipping = true
  try {
    await bot.equip(totem, 'off-hand')
    await bot.waitForTicks(2)
    return silent ? null : 'Equipped totem_of_undying in off-hand.'
  } catch (err) {
    if (!silent) return `Could not equip totem: ${err.message}`
    return null
  } finally {
    equipping = false
  }
}

module.exports = { autoEquipTotem, isTotem, getOffhandItem, TOTEM_NAME, OFFHAND_SLOT }
