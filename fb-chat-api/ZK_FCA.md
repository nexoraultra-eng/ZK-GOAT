# ZK FCA — by ZK Zihad

ZK Bot v2 er jonno `fb-chat-api` te add kora custom layer.

## Messenger Send Effects

```js
api.sendMessage({ body: "Happy Birthday!", effect: "confetti" }, threadID);
api.sendMessage({ body: "I love you", textEffect: "love" }, threadID);
api.sendMessage({ body: "Custom", text_effect_id: 3 }, threadID);
```

| Effect name | ID | Animation |
|---|---|---|
| `love` / `heart` / `hearts` | 1 | ❤️ Hearts |
| `gift` / `present` | 2 | 🎁 Gift box |
| `fire` / `flame` | 3 | 🔥 Fire |
| `confetti` / `party` / `celebrate` | 4 | 🎉 Confetti |
| `magic` / `sparkles` / `star` | 5 | ✨ Sparkles |

Effect support kore emon Messenger client e animation cholbe; na korle message normal bhabei jabe (error hobe na).

Implementation: `src/zkTextEffects.js` + `src/sendMessage.js` (`handleEffect`).

## Stickers

```js
api.sendMessage({ sticker: "369239263222822" }, threadID);
```

## Helpers (scripts/cmds/assets/zkFca.js)

- `sendWithEffect({ api, message, event, body, effect })` — typing delay + effect + auto fallback
- `sendSticker({ api, message, event, stickerId })`
- `buildMusicCoverCard({ title, channel, duration, thumbnailBuffer })` — music cover sticker PNG
- `checkSessionLive(api)` / `backupAppState(api)` — session guard
- `typingDelay(api, threadID, textLength)` — human-like typing (anti-spam/suspend help)
