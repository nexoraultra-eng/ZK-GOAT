# ZK Bot v2.8.5 — tree-box design for all ZK commands

By ZK Zihad.

## Why

ZK Zihad supplied a new `help.js` with a simple tree-box
design and asked for every command design to match it:

```
┌───── TITLE ⬤
│ content line
├───── SECTION ⬡
│ Label: value
├─────────⬡
│ » ZK Bot • by ZK Zihad
└──────────⬤
```

## What changed

- `scripts/cmds/assets/zkBox.js` rewritten as the shared
  builder for this design (same `zkBox` / `simpleBox` /
  `errorBox` API, so callers change minimally):
  - First section opens with `┌───── TITLE ⬤`; later
    sections use `├───── SECTION ⬡` (short label headings
    are uppercased like help.js NAME / INFO / USAGE).
  - Every content line starts with `│ `; `{ label, value }`
    pairs render as `Label: value`; multi-line entries are
    split per line; `{ text, raw: true }` lines stay exact.
  - Footer renders as `├─────────⬡` + `│ » ZK Bot • by
    ZK Zihad`, closing with `└──────────⬤`.
  - Status icons (❌ ✅ ⚠️ 🚫 ⏳ ⭕) prefix the first content
    line inside the box; decorative icons no longer clutter
    the header. `errorBox` keeps its ❌ inside the box.
  - No wrapping or padding: long lines (URLs, lyrics,
    Arabic text) stay whole and Messenger wraps them.
    `wrapLine` / `displayWidth` remain exported for
    compatibility.
- All ZK-original commands now reply in this design:
  ping, botinfo, uptime, pending, effect, sticker, guard,
  namaz, quran, lyrics, songinfo, sing, video (via
  zkMedia), music, bump, noprefix, tiktok, anisearch,
  pinterest, fact, joke, quote, define, currency, calc,
  qr, wallpaper, meme, aniwallpaper. Most already routed
  through zkBox; the remaining plain replies were boxed:
  - `ping` "Pinging..." placeholder and `sticker` cover
    wait message now use `simpleBox`.
  - `music` cover+preview fallback body is boxed.
  - Attachment-failure notes in `tiktok`, `anisearch`,
    `pinterest`, `fact`, `meme`, and `aniwallpaper` are
    now extra sections inside the caption box instead of
    text appended after the frame.
- `help.js` is unchanged (it is the design reference).
  Upstream NTKhang commands are untouched; `prefix.js`
  keeps its effect behavior and text.
- Presentation only: command logic, APIs, cooldowns, and
  reply-approve flows are unchanged. Effect sends still
  carry the user's own text (that is the effect payload,
  not a bot-designed reply).

## Tests

- `tests/zk-box.test.js` rewritten for the tree frame:
  frame/section/footer lines, first-heading opening,
  no-wrap long lines, multi-line + raw entries, status
  icons, custom/removed footer; help list/details tested
  through the real `onStart` (category grouping, role
  filtering, alias resolution, unknown command, and full
  real-command coverage); uptime/pending frame checks.
- `tests/zk-commands-v270.test.js`: help no-prefix test
  updated to the new help (tree-box list, bare names in
  usage); harness now sets `global.utils` before loading
  help.js, matching the bot runtime.

## Honest limits

- Box alignment in Messenger's proportional font is
  unverified live; the tree frame does not depend on
  monospace alignment, so it should degrade gracefully.
- Live rendering of every command still needs a Messenger
  pass once the bot is back online.
