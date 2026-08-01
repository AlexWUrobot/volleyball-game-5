# 🐣 Chick Volley

A retro volleyball web game — an original homage to the classic 90s "1v1 volleyball" arcade games, now with **2v2 team play and stackable chicks**. First to 15 points wins.

**Modes**
- 🐣 1v1 vs Computer
- 👥 1v1 Local (one keyboard)
- 🐥 2v2 — you + a CPU ally vs two CPUs
- 🐥 2v2 Local co-op — two humans vs two CPUs
- 🌐 Online 1v1 (2-player room) and Online 2v2 (4-player room) — share a 4-letter code

**Controls**
| Action | P1 / Online | Local P2 |
|---|---|---|
| Move | ← → | A / D |
| Jump | ↑ | W |
| Power hit | Space | F |

**ATTACK WITH YOUR VOICE 🎤** — there is no attack button. Shout into your mic: when your live volume bar crosses the **80% line**, your chick smashes. Hold **↑** while shouting for a rising loft; shout in midair for a downward spike. Every player gets a vertical volume meter under the court (four bars in 2v2 — CPU chicks "shout" on their bars too). When the match ends, a **⬇ AUDIO** button appears under each bar so everyone can download and relive the match's battle cries — in online games recordings are shared to all players automatically. (If the mic is blocked, Space still works as a silent backup.)

**Chicks are solid bodies.** Teammates bump into each other, and you can land on your teammate's head:
- 🏰 **Tower spike** — jump off your teammate's head to attack from a full chick-height higher
- 🚌 **Piggyback** — the bottom chick can carry the top one around the court
- 🧱 **Wall defense** — stack up near the net to block incoming smashes

Hit tips: press **Space** on contact for a smash · **Space in midair** spikes downward · **↑+Space** lofts the ball high.

---

## Run locally

```bash
npm install
npm start
# open http://localhost:3000
```

## Deploy to Render (free)

1. Push this folder to a GitHub repository (see below).
2. Go to [render.com](https://render.com) → **New → Web Service** → connect your repo.
3. Settings: Runtime **Node** · Build `npm install` · Start `npm start` · Instance type **Free**.
4. Create the service — you'll get a public URL like `https://chick-volley.onrender.com`. Anyone who opens it can play instantly.

> Free Render services sleep after ~15 min idle; the first visit after that takes ~30–60 s to wake up.

## Push to GitHub

```bash
git init
git add .
git commit -m "Chick Volley"
git branch -M main
git remote add origin https://github.com/<your-username>/chick-volley.git
git push -u origin main
```

## How online play works

One player creates a room (1v1 or 2v2) and shares the 4-letter code; the game starts automatically when the room is full. In 2v2 the first two players to arrive are placed on opposite teams. The host's browser runs the physics and streams game state over WebSocket; everyone else streams inputs back (the server tags each input with its player slot, so inputs can't be spoofed). Rooms live in memory only — nothing is stored.
