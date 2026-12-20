"use strict";

/**
 * zkCollage.js — ZK Bot numbered preview collages
 * Author : ZK Zihad
 *
 * Builds one grid image from a list of thumbnails so a
 * numbered search list (Pinterest, TikTok) can show the
 * actual pictures next to the titles. Every cell carries
 * a big number badge matching the list, so the user can
 * see which number to reply with. Video cells also get a
 * play badge. Failed thumbnails become placeholder cells;
 * if canvas is unavailable the caller falls back to
 * sending the thumbnails as separate attachments.
 */

const fs = require("fs-extra");
const { fetchBuffer, writeBufferToTemp, cleanupFiles } = require("./zkWeb.js");
const zkHeavy = require("../../../bot/handler/zkHeavy.js");

// v2.9.15 memory guard (Render 512MB OOM 2026-12-18):
// tighter thumbnail cap, batched fetches, buffers
// released right after each cell is drawn, and renders
// serialized through the shared heavy-job queue so a
// collage never stacks on an ffmpeg mux.
// v2.9.17 clarity restore: 256px cells + JPEG q0.75 read
// as blurry in Messenger previews. Back to 320px cells
// (1648x664 canvas) with q0.88 encoding — the heavy
// queue + 800KB thumb cap keep memory bounded.
const CELL_W = 320;
const CELL_H = 320;
const GAP = 8;
const PAD = 8;
const BADGE_R = 28;
const BADGE_INSET = 10;
const PLAY_R = 24;
const PLAY_INSET = 10;
const JPEG_QUALITY = 0.88;
const BADGE_FILL = "#c1121f";
const MAX_THUMB_BYTES = 800 * 1024;
const THUMB_BATCH_SIZE = 3;
const DEFAULT_THUMB_TIMEOUT_MS = 4000;

const yieldToLoop = () => new Promise((resolve) => setImmediate(resolve));

// Serialize renders through the shared heavy-job queue
// (zkHeavy) so parallel commands cannot stack canvas
// surfaces — or a canvas surface on an ffmpeg mux — on a
// small host.
function enqueueRender(fn) {
  return zkHeavy.runHeavy("collage", fn);
}

/** Fetch thumbnails in small batches (memory guard). */
async function fetchThumbsBatched(items, deps = {}) {
  const out = [];
  for (let i = 0; i < items.length; i += THUMB_BATCH_SIZE) {
    const batch = items.slice(i, i + THUMB_BATCH_SIZE);
    const fetched = await Promise.all(batch.map(async (item, j) => ({
      ...item,
      number: item?.number ?? i + j + 1,
      buffer: item?.buffer || (await fetchThumbBuffer(item?.url, deps))
    })));
    out.push(...fetched);
    if (i + THUMB_BATCH_SIZE < items.length) await yieldToLoop();
  }
  return out;
}

/**
 * Pure grid layout: LANDSCAPE grid so Messenger's image
 * preview does not crop the collage. 10 items = 5 cols x
 * 2 rows (1648x664 with 320px cells); 4+ items use
 * ceil(n/2) cols x 2 rows; 1-3 items stay a single row.
 * Number badges sit fully inside each cell (inset from
 * the top-left corner) and play badges fully inside the
 * bottom-right corner, so no badge is ever clipped by
 * the canvas edge or hidden by preview cropping.
 * Returns canvas size plus per-cell geometry and badge
 * centers, so tests can pin dimensions without rendering.
 */
function layoutCollage(count, options = {}) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const cellW = options.cellW || CELL_W;
  const cellH = options.cellH || CELL_H;
  const gap = options.gap ?? GAP;
  const pad = options.pad ?? PAD;
  const badgeR = options.badgeR ?? BADGE_R;
  const badgeInset = options.badgeInset ?? BADGE_INSET;
  const playR = options.playR ?? PLAY_R;
  const playInset = options.playInset ?? PLAY_INSET;
  const cols = options.cols || (n <= 1 ? 1 : n <= 3 ? n : Math.ceil(n / 2));
  const rows = n ? Math.ceil(n / cols) : 0;
  const width = pad * 2 + cols * cellW + Math.max(0, cols - 1) * gap;
  const height = rows ? pad * 2 + rows * cellH + Math.max(0, rows - 1) * gap : pad * 2;
  const cells = [];
  for (let i = 0; i < n; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = pad + col * (cellW + gap);
    const y = pad + row * (cellH + gap);
    cells.push({
      index: i,
      number: i + 1,
      x,
      y,
      w: cellW,
      h: cellH,
      badge: { x: x + badgeInset + badgeR, y: y + badgeInset + badgeR, r: badgeR, inset: badgeInset },
      play: { x: x + cellW - playInset - playR, y: y + cellH - playInset - playR, r: playR, inset: playInset }
    });
  }
  return { count: n, cols, rows, width, height, cellW, cellH, gap, pad, badgeR, badgeInset, playR, playInset, cells };
}

function extFromBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return ".jpg";
  if (buffer[0] === 0x89 && buffer[1] === 0x50) return ".png";
  if (buffer[0] === 0xff && buffer[1] === 0xd8) return ".jpg";
  if (buffer[0] === 0x47 && buffer[1] === 0x49) return ".gif";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return ".webp";
  return ".jpg";
}

async function fetchThumbBuffer(url, deps = {}) {
  if (!url) return null;
  try {
    const result = await fetchBuffer(url, {
      maxBytes: deps.thumbMaxBytes ?? MAX_THUMB_BYTES,
      timeoutMs: deps.thumbTimeoutMs ?? DEFAULT_THUMB_TIMEOUT_MS,
      fetchImpl: deps.fetchImpl,
      label: "Preview thumbnail",
      headers: deps.thumbHeaders || {}
    });
    return result.buffer?.length ? result.buffer : null;
  } catch (_) {
    return null;
  }
}

function loadCanvas(deps = {}) {
  if (deps.canvasImpl !== undefined) return deps.canvasImpl;
  try {
    return require("canvas");
  } catch (_) {
    return null;
  }
}

function drawCover(ctx, img, x, y, w, h) {
  const iw = img.width || w;
  const ih = img.height || h;
  const scale = Math.max(w / iw, h / ih);
  const sw = w / scale;
  const sh = h / scale;
  const sx = Math.max(0, (iw - sw) / 2);
  const sy = Math.max(0, (ih - sh) / 2);
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function drawPlaceholder(ctx, cell) {
  ctx.fillStyle = "#262a38";
  ctx.fillRect(cell.x, cell.y, cell.w, cell.h);
  ctx.fillStyle = "#8b93a7";
  ctx.font = `bold ${Math.round(cell.h * 0.3)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("?", cell.x + cell.w / 2, cell.y + cell.h / 2 - Math.round(cell.h * 0.08));
  ctx.font = `${Math.round(cell.h * 0.075)}px sans-serif`;
  ctx.fillText("No preview", cell.x + cell.w / 2, cell.y + cell.h / 2 + Math.round(cell.h * 0.15));
}

function drawNumberBadge(ctx, cell, number) {
  const { x, y, r } = cell.badge;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = BADGE_FILL;
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.font = `bold ${number >= 10 ? Math.round(r * 0.95) : Math.round(r * 1.15)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(number), x, y + 1);
}

function drawPlayBadge(ctx, cell) {
  const play = cell.play || { x: cell.x + cell.w - PLAY_INSET - PLAY_R, y: cell.y + cell.h - PLAY_INSET - PLAY_R, r: PLAY_R };
  const cx = play.x;
  const cy = play.y;
  const r = play.r;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(0,0,0,0.65)";
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.moveTo(cx - Math.round(r * 0.3), cy - Math.round(r * 0.43));
  ctx.lineTo(cx - Math.round(r * 0.3), cy + Math.round(r * 0.43));
  ctx.lineTo(cx + Math.round(r * 0.47), cy);
  ctx.closePath();
  ctx.fill();
}

/**
 * Build the collage JPEG for items = [{ url?, buffer?,
 * number?, video? }]. Thumbnails are fetched in parallel
 * (per-item failures become placeholder cells). Returns
 * { buffer, width, height, cols, rows, cells, drawn,
 * placeholders, fetched, reason } — buffer is null when
 * canvas is unavailable or encoding fails.
 */
async function buildNumberedCollage(items, deps = {}) {
  const list = Array.isArray(items) ? items : [];
  const layout = layoutCollage(list.length, deps);
  const withBuffers = await fetchThumbsBatched(list, deps);
  const fetched = withBuffers.filter((item) => item.buffer).length;
  const base = { ...layout, fetched, buffers: withBuffers.map((item) => item.buffer || null) };

  const Canvas = loadCanvas(deps);
  if (!Canvas) {
    return { ...base, buffer: null, drawn: 0, placeholders: list.length, reason: "canvas-unavailable" };
  }

  return enqueueRender(async () => {
    let canvas = null;
    try {
      await yieldToLoop();
      canvas = Canvas.createCanvas(layout.width, layout.height);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#11131a";
      ctx.fillRect(0, 0, layout.width, layout.height);

      let drawn = 0;
      let placeholders = 0;
      for (let i = 0; i < withBuffers.length; i++) {
        const item = withBuffers[i];
        const cell = layout.cells[i];
        let ok = false;
        if (item.buffer) {
          try {
            const img = await Canvas.loadImage(item.buffer);
            drawCover(ctx, img, cell.x, cell.y, cell.w, cell.h);
            ok = true;
          } catch (_) {
            ok = false;
          }
        }
        if (ok) drawn++;
        else {
          drawPlaceholder(ctx, cell);
          placeholders++;
        }
        if (item.video) drawPlayBadge(ctx, cell);
        drawNumberBadge(ctx, cell, item.number);
        // Memory guard: release the thumbnail buffer as
        // soon as its cell is drawn (kept only when the
        // encode later fails, so the thumbs fallback in
        // buildPreviewFiles still has them — see below).
        item.drawnOk = ok;
        if (i % 4 === 3) await yieldToLoop();
      }

      await yieldToLoop();
      const buffer = await new Promise((resolve, reject) => {
        canvas.toBuffer((err, buf) => (err ? reject(err) : resolve(buf)), "image/jpeg", { quality: JPEG_QUALITY });
      });
      // Encode succeeded: thumbnail buffers are no longer
      // needed — release them before returning.
      for (const item of withBuffers) item.buffer = null;
      base.buffers = withBuffers.map(() => null);
      return {
        ...base,
        buffer,
        drawn,
        placeholders,
        reason: drawn > 0 ? "ok" : "no-images"
      };
    } catch (_) {
      return { ...base, buffer: null, drawn: 0, placeholders: list.length, reason: "encode-failed" };
    } finally {
      canvas = null;
    }
  });
}

/**
 * Resolve preview files for a list: the collage when it
 * renders with at least one real thumbnail; otherwise the
 * raw thumbnails as separate attachments when canvas is
 * the only problem; otherwise no files (plain text list).
 * deps.buildCollage can inject a builder (tests).
 */
async function buildPreviewFiles(items, deps = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { files: [], kind: "none", fetched: 0, drawn: 0 };
  const withBuffers = await fetchThumbsBatched(list, deps);
  const fetched = withBuffers.filter((item) => item.buffer).length;
  if (!fetched) return { files: [], kind: "none", fetched: 0, drawn: 0 };

  const collage = deps.buildCollage
    ? await deps.buildCollage(withBuffers, deps)
    : await buildNumberedCollage(withBuffers, deps);

  if (collage?.buffer && collage.drawn > 0) {
    const file = await writeBufferToTemp(collage.buffer, {
      prefix: deps.prefix || "zkpreview",
      ext: ".jpg"
    });
    return { files: [file], kind: "collage", fetched, drawn: collage.drawn, collage };
  }

  if (collage?.reason === "canvas-unavailable" || collage?.reason === "encode-failed") {
    const files = [];
    for (const item of withBuffers) {
      if (!item.buffer) continue;
      files.push(await writeBufferToTemp(item.buffer, {
        prefix: deps.prefix || "zkpreview",
        ext: extFromBuffer(item.buffer)
      }));
    }
    if (files.length) return { files, kind: "thumbs", fetched, drawn: 0, collage };
  }

  return { files: [], kind: "none", fetched, drawn: collage?.drawn || 0, collage };
}

function streamFor(files) {
  return files.length === 1 ? fs.createReadStream(files[0]) : files.map((f) => fs.createReadStream(f));
}

/**
 * Send list body + preview files as one message when
 * possible. If the combined send fails, send the BODY
 * first and the preview immediately after (v2.9.75:
 * Ohio screenshot showed only the collage — titles
 * must never trail or vanish behind the picture; both
 * message IDs are returned so the caller can register
 * the reply session on each). Files are cleaned up
 * after all attempts.
 */
async function sendBodyWithPreview(message, body, files, deps = {}) {
  const list = (Array.isArray(files) ? files : [files]).filter(Boolean);
  const messageIDs = [];
  try {
    if (!list.length) {
      const sent = await message.reply(body);
      if (sent?.messageID) messageIDs.push(sent.messageID);
      return { sent, messageIDs, mode: "text" };
    }
    try {
      const sent = await message.reply({ body, attachment: streamFor(list) });
      if (sent?.messageID) messageIDs.push(sent.messageID);
      return { sent, messageIDs, mode: "combined" };
    } catch (_) {
      // Split fallback: titles FIRST, collage right
      // after — order guaranteed, no extra text.
      let sent = null;
      let bodyErr = null;
      try {
        sent = await message.reply(body);
        if (sent?.messageID) messageIDs.push(sent.messageID);
      } catch (err) {
        bodyErr = err;
      }
      let attSent = null;
      try {
        attSent = await message.reply({ attachment: streamFor(list) });
        if (attSent?.messageID) messageIDs.push(attSent.messageID);
      } catch (_) {}
      if (sent?.messageID) {
        return { sent, messageIDs, mode: attSent ? "split" : "text-fallback" };
      }
      // Body failed but preview landed: keep the session
      // alive on the preview message (its number badges
      // still identify every result) instead of throwing
      // into a duplicate legacy send.
      if (attSent?.messageID) return { sent: attSent, messageIDs, mode: "split-body-failed" };
      throw bodyErr || new Error("List send failed");
    }
  } finally {
    if (list.length) await cleanupFiles(list, deps.cleanupDelayMs ?? 2000);
  }
}

module.exports = {
  CELL_W,
  CELL_H,
  JPEG_QUALITY,
  BADGE_R,
  BADGE_INSET,
  PLAY_R,
  PLAY_INSET,
  BADGE_FILL,
  layoutCollage,
  extFromBuffer,
  fetchThumbBuffer,
  buildNumberedCollage,
  buildPreviewFiles,
  sendBodyWithPreview,
  _test: { drawNumberBadge, drawPlayBadge, drawPlaceholder, drawCover, loadCanvas }
};
