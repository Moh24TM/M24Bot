// armor.js — اختيار وارتداء أفضل الدروع من المخزون تلقائياً

const SLOT_INDEX = { head: 5, torso: 6, legs: 7, feet: 8 }

const TIER_SCORES = [
  { prefix: 'netherite_', score: 60 },
  { prefix: 'diamond_', score: 50 },
  { prefix: 'iron_', score: 40 },
  { prefix: 'chainmail_', score: 35 },
  { prefix: 'golden_', score: 25 },
  { prefix: 'leather_', score: 15 }
]

function detectArmorSlot(name) {
  const n = String(name || '').toLowerCase()
  if (n === 'turtle_helmet' || /(_helmet|_cap|_hat|_hood|_helm|_crown)$/.test(n)) return 'head'
  if (n === 'elytra' || /(_chestplate|_tunic|_robe|_jacket|_chest)$/.test(n)) return 'torso'
  if (/(_leggings|_pants|_trousers|_legs)$/.test(n)) return 'legs'
  if (/(_boots|_shoes)$/.test(n)) return 'feet'
  return null
}

function scoreArmorItem(bot, item) {
  const name = String(item?.name || '').toLowerCase()
  let score = 0

  for (const t of TIER_SCORES) {
    if (name.startsWith(t.prefix)) {
      score = t.score
      break
    }
  }

  if (name === 'turtle_helmet') score = 42
  if (name === 'elytra') score = 20

  // تعزيز بسيط حسب خصائص التسجيل إن توفرت
  try {
    const reg = bot.registry?.itemsByName?.[name]
    if (reg) {
      if (typeof reg.armorPoints === 'number') score += reg.armorPoints * 2
      if (typeof reg.maxDurability === 'number') score += reg.maxDurability / 1000
    }
  } catch {}

  // تعزيز طفيف حسب المتانة المتبقية إن توفرت
  try {
    const maxDur = item?.maxDurability || bot.registry?.itemsByName?.[name]?.maxDurability
    if (maxDur && item?.durabilityUsed !== undefined) {
      const ratio = Math.max(0, 1 - item.durabilityUsed / maxDur)
      score += ratio * 2
    }
  } catch {}

  return score
}

async function autoEquipBestArmor(bot, opts = {}) {
  const silent = !!opts.silent
  if (!bot || !bot.inventory) return silent ? null : 'Inventory not ready.'

  const items = bot.inventory.items()
  const bySlot = { head: [], torso: [], legs: [], feet: [] }

  for (const item of items) {
    // استبعاد الدروع المرتدية حالياً إذا ظهرت ضمن القائمة
    if (item.slot !== undefined && item.slot >= 5 && item.slot <= 8) continue

    const slot = detectArmorSlot(item.name)
    if (!slot) continue

    bySlot[slot].push({ item, score: scoreArmorItem(bot, item) })
  }

  const equippedList = []

  for (const [dest, list] of Object.entries(bySlot)) {
    if (!list.length) continue

    list.sort((a, b) => b.score - a.score)
    const best = list[0]

    const slotIdx = SLOT_INDEX[dest]
    const current = bot.inventory.slots[slotIdx]

    if (current && current.type === best.item.type) continue

    const currentScore = current ? scoreArmorItem(bot, current) : -1
    if (current && currentScore >= best.score) continue

    try {
      await bot.equip(best.item, dest)
      equippedList.push(best.item.name)
      await bot.waitForTicks(2)
    } catch (err) {
      console.error(`[ARMOR] Could not equip ${best.item.name}: ${err.message}`)
    }
  }

  if (equippedList.length > 0) {
    return `Equipped armor: ${equippedList.join(', ')}.`
  }

  return silent ? null : 'Armor already optimal or none found.'
}

module.exports = { autoEquipBestArmor, detectArmorSlot, scoreArmorItem }
