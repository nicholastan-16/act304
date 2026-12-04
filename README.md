# ACT 304 — web edition

A psychological strategy board game for 4 players. Each player is the director of a nuclear-medicine hospital. Three directors are honest and one is a Traitor. Together they must keep **Global Trust** at 65% or higher while building safely and finding the Traitor.
Universiti Malaya group · Nuclear Youth Competition 2026.

一款 4 人心理策略桌游：每位玩家是一家核医学医院的院长，三好一内鬼。大家要守住全局信任度（≥65%），同时完成建设并找出内鬼。

## Modes 模式

- **Online multiplayer 联网多人**: each player uses their own phone or computer. One person creates a room and shares the 5-letter code or invite link. The host can fill empty seats with computer players. The server owns the game, so nobody can see another player's identity, task or hand in the browser.
- **vs computer 单机对战**: one player against 3 computer players (easy / normal / hard). This mode runs entirely in the browser with no time limits, and the game is saved automatically, so you can resume it later.
- UI language switches between 中文 and English. Card and question text stays in English, as on the printed cards.

## Run locally 本地运行

Requires Node.js 20 or later.

```bash
npm install
npm start          # http://localhost:3000
npm test           # rules engine + room tests
```

To play with others on the same Wi-Fi, they open `http://<your-computer-IP>:3000`.

## Deploy 部署 (free options)

The app is one small Node process (no database), so any Node host works. On **Render** (free):

1. Sign in at render.com with GitHub and allow it to see this repository.
2. Choose **New → Blueprint**, pick this repository, and click **Apply**. `render.yaml` sets everything up.
   (Or **New → Web Service**: build `npm install`, start `npm start`, plan Free.)
3. Wait for the deploy to finish, then share the `https://….onrender.com` address.

Each push to `main` redeploys automatically.

Notes: rooms live in memory, so a restart ends any running games. Free hosts also sleep when idle, so the first visit after a while can take about 30 seconds to wake the server.

## Project layout 结构

| Path | What |
|---|---|
| `shared/rules.js` | Numbers from the rulebook (trust values, limits, timers) and the 44-tile board |
| `shared/content.js` | Cards, facts and the 60 questions (generated from the PDFs by `tools/build_data.py`) |
| `shared/engine.js` | The complete game rules: one engine used by both the server and the browser |
| `shared/bots.js` | Computer players |
| `server/` | HTTP + Socket.IO server and rooms |
| `public/` | The web client (no build step) |
| `test/` | `node:test` tests, including 1000 simulated games |

To tune balance, change values in `shared/rules.js` (for example `trustFloor`, `maxRounds`, `incident`) and run `npm test`.

## Changes for the printed version 实体版需同步修改

- Identity card AP line → “Implement matching cards for free on your turn”.
- “Social credit” → “Global Trust”; add a trust track to the board.
- The web version uses neutral icons in place of agency logos.
