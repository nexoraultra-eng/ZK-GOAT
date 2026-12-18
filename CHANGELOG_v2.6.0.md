# ZK Bot v2.6.0 — Simple Design Update

**Author:** ZK Zihad
**Date:** 2026-12-18

## Ki bodleche

### 1. Notun simple box design (`scripts/cmds/assets/zkBox.js`)
Shob ZK custom command er reply ekhon ekta clean framed box e ashe — ZK Bot er nijer design (title, section, footer `ZK Bot • by ZK Zihad`). Lomba line auto word-wrap hoy; URL/Arabic er moto lomba token majhkhane kata hoy na. Instruction phrase gulo (jemon pending er reply-approve hint) `raw` line hishebe exact thake.

Box design apply hoise ei command gulote:
- `uptime` — Runtime / System (CPU model + cores, RAM used/total %, bot memory, platform, Node, load) / Bot (commands, users, threads count jekhane pawa jay)
- `ping`, `botinfo`, `guard` (status, tips, backup)
- `namaz`, `quran`, `lyrics`, `songinfo`
- `pending` — list, confirmation, error, usage, expiry
- `effect`, `sticker` — list, usage, cover card caption, error
- `sing`/`video` — download status, search result list, final file caption, error (via `zkMedia.js`)
- `help` — full list, command details, search

### 2. Help ekdom simple (`scripts/cmds/help.js`)
- `_help` (aliases: `menu`, `commands`, `cmds`) ekhon **ekbare shob command er list** dey — category onujayi sajano, prottek command er naam + chhoto description, ekta simple box e.
- Reply diye number deya, category open, page page ghora — shob jhamela baad.
- `_help <command>` — oi command er details (description, category, permission, cooldown, aliases, author, usage) same box style e.
- `_help search <word>` — filtered list.
- List onek lomba hole (6000 character er beshi) plain vabe 2 ta message e vag hoy — page number nai.

### 3. Author credit
- Shob original ZK command file e author **ZK Zihad**: help, sing, video, ping, botinfo, effect, sticker, guard, namaz, quran, lyrics, songinfo, uptime, pending. ZK asset header guloteo (zkBox, zkFca, zkMedia) ZK Zihad credit ache.
- Upstream NTKhang command file gulor author **NTKhang ei rakha hoise** (license credit) — ogulo bodlano hoy nai.

## Scope note
Ei design shudhu ZK custom command gulor jonno. Upstream NTKhang command gulor decorative reply jemon chilo temon e ache — ogulo te box design apply kora hoy nai.

## Test
- Notun `tests/zk-box.test.js` (14 test): box frame/wrap/sections/footer, lomba token safety, help full list e shob command naam, details/search box, original file gulote author ZK Zihad, upstream file e NTKhang credit, uptime/pending box output.
- Full suite: 172/172 pass. `node --check`: 248 file, 0 failure.
- Live Messenger e box er visual look deploy er por confirm korte hobe (proportional font e border alignment ektu edik-odik hote pare).
