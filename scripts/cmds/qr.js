"use strict";

/**
 * QR — ZK Bot (by ZK Zihad)
 * QR code image generator (free QRServer API, no key).
 *
 * Source: https://api.qrserver.com/v1/create-qr-code/
 *
 * Usage: _qr <text or link>
 */

const { zkBox, simpleBox } = require("./assets/zkBox.js");
const { fireReaction } = require("./assets/zkFca.js");
const {
  fetchBuffer,
  writeBufferToTemp,
  sendWithAttachments,
  cleanupFiles,
  truncate,
  LIMITS
} = require("./assets/zkWeb.js");

const MAX_TEXT_LENGTH = 1000;

function qrUrl(text, size = 512) {
  const params = new URLSearchParams({
    size: `${size}x${size}`,
    margin: "12",
    data: text
  });
  return `https://api.qrserver.com/v1/create-qr-code/?${params.toString()}`;
}

function formatCaption(text) {
  return zkBox({
    title: "QR Code",
    icon: "🔳",
    sections: [
      {
        lines: [
          { label: "Text", value: truncate(text, 180) },
          "Scan to get the text/link."
        ]
      }
    ]
  });
}

async function run(ctx, deps = {}) {
  const { args = [], message, event, api } = ctx;
  const text = args.join(" ").trim();
  if (!text) {
    return message.reply(simpleBox("QR Code", ["Usage:", "_qr https://example.com", "_qr Hello ZK Bot"], "🔳"));
  }
  if (text.length > MAX_TEXT_LENGTH) {
    return message.reply(simpleBox("QR Code", [`Text is too long. Max ${MAX_TEXT_LENGTH} characters.`], "❌"));
  }

  let filePath = null;
  try {
    const result = await fetchBuffer(qrUrl(text), {
      maxBytes: LIMITS.image,
      timeoutMs: deps.timeoutMs ?? 8000,
      label: "QR API",
      fetchImpl: deps.fetchImpl
    });
    if (!String(result.contentType || "").toLowerCase().includes("image")) {
      throw new Error("QR API did not return an image");
    }
    filePath = await writeBufferToTemp(result.buffer, { prefix: "qr", ext: ".png" });
    return await sendWithAttachments(message, formatCaption(text), filePath, {
      cleanupDelayMs: deps.cleanupDelayMs ?? 2000
    });
  } catch (err) {
    if (filePath) await cleanupFiles(filePath, 0);
    // Media failure = ❌ reaction only, no error text.
    return fireReaction(message, api, event, "❌");
  }
}

module.exports = {
  config: {
    name: "qr",
    aliases: ["qrcode", "qrgen"],
    version: "1.0",
    author: "ZK Zihad",
    countDown: 5,
    role: 0,
    description: {
      en: "Generate a QR code image from text or a link"
    },
    shortDescription: "QR code generator",
    longDescription:
      "Turn any text or link into a QR code image using the free QRServer API.",
    category: "utility",
    guide: {
      en: "{pn} <text/link>\nExample: {pn} https://example.com"
    }
  },

  onStart: async function (ctx) {
    return run(ctx);
  },

  _test: { qrUrl, formatCaption, run, MAX_TEXT_LENGTH }
};
