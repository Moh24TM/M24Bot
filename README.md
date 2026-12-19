- Developed collaboratively with AI coding assistance"DeepSeek".
# Minecraft AI Bot (Mineflayer + LLM)

A lightweight, modular Minecraft bot built from scratch using **Node.js**, **Mineflayer**, and an **LLM layer** (local Ollama or cloud Groq). Designed to run efficiently on low-end hardware (e.g., 4GB RAM + CPU-only inference) with a strict **no-loops**, timeout-protected architecture.

---

## ✨ Features

### 💬 AI Chat (`@`) — For Everyone
- Triggered only when a message starts with `@`.
- Replies in the **same language** as the player (Arabic/English).
- **Stateless / Zero-memory** per message for maximum speed and minimal RAM usage.
- Short plain-text replies (sanitized, no markdown/emojis).
- Strict timeout (`10–15s`) and busy-lock (ignores new requests while processing).

### 🔒 Owner Commands (`!`) — Owner Only
- Instant local regex/keyword matching (**zero LLM usage**).
- Unauthorized players using `!` are **silently ignored**.
- `!stop` has **highest interrupt priority** and immediately cancels any ongoing action or digging.
- Supports numeric arguments, `-1` for unlimited/default caps, and multi-line formatted output (e.g., `!scan`).

### 🧭 Movement & Multi-Home System
- Follow, come to, or go to a specific player.
- Named homes stored in `homes.json` (`set`, `go`, `list`, `delete`).
- Auto-resume after death: saves mode/target/last position in `bot_state.json` and returns after respawn.

### ⛏️ Gathering, Mining & Crafting
- `!collect [count] [time]` with auto-pickup of nearby dropped items.
- `!mine <block> [count] [time]` with alias resolution (`wood`, `iron`, `coal`, `grass`, etc.), best-tool auto-equip, dig-safety checks (no lava/drop-off digging), and automatic pickup of drops.
- `!place <block>` with multi-face placement fallback.
- `!craft <item> [count]` with exact item matching, singular/plural support, auto-placing a crafting table if needed, and detailed missing-material diagnostics.

### ⚔️ Combat, Survival & Automation
- Weapon cooldowns per weapon type (sword, axe, trident, pickaxe) and automatic best-weapon selection.
- Hostile mob defense, player targeting, retreat (`flee`), and unstuck/escape (`escape`).
- **Danger Mode (`!danger`)**: attacks nearby players only, excluding the owner.
- **Protect Mode (`!protect`)**: follows and protects the owner, attacking any non-owner player or hostile mob within a radius.
- **Guard Mode (`!guard`)**: guards the current fixed area around the bot.
- **Auto Armor (`!armor`)**: automatically equips the best armor pieces from inventory (tier + durability).
- **Auto Totem (`!totem`)**: keeps `totem_of_undying` in the off-hand and auto-replaces it during combat/protection immediately upon consumption.
- **Auto Eat in Combat**: automatically eats the best available food when health drops to `35%` or below, pausing movement/weapon swapping to avoid interrupting consumption.

---

## 📂 Project Structure

```text
mc-ai-bot/
├── index.js            # Entry point, event handlers, chat/command router
├── chatLLM.js          # Stateless LLM wrapper (Ollama / Groq)
├── commandEngine.js    # Local regex command matcher & owner check
├── commands.json       # Command definitions & patterns
├── actions.js          # Action dispatcher, scan report, homes, death/respawn
├── mining.js           # Collect, mine, place, craft, safety & pickup logic
├── aliases.json        # Defaults, block aliases, item aliases
├── combat.js           # Combat, flee, escape, danger, protect, guard, auto-eat
├── armor.js            # Best armor detection & auto-equip
├── totem.js            # Off-hand totem auto-management
├── homesStore.js       # Multi-home persistence (homes.json)
├── stateStore.js       # Death/respawn state persistence (bot_state.json)
├── .env.example        # Environment variable template
├── .gitignore          # Ignores node_modules, .env, runtime state
└── package.json
## Acknowledgements
- Developed collaboratively with AI coding assistance"DeepSeek".
