"use strict";

// zkPackAi.js — ZK Bot AI pack (by ZK Zihad)
// Original shared system for the AI style/text/video
// commands. Picture styles ride the Pollinations/Flux
// pipeline (zkAi.js) with a per-style prompt enhancement;
// text tasks ride the _gpt Gemini/Pollinations ladder;
// _aivideo is an AI image animated with ffmpeg motion
// (labelled honestly — no free AI-video route exists).
// Failure is a ❌ reaction only, never fake success.

const { runImageCommand, runTextTaskCommand, runAiVideoCommand } = require("./zkAi.js");

// name -> { label, suffix, width, height }
const STYLES = {
  aianime: {
    label: "Anime",
    suffix: "anime style, vibrant colors, detailed anime illustration, studio quality",
    width: 1024, height: 1024
  },
  aiphoto: {
    label: "Realistic photo",
    suffix: "photorealistic, ultra realistic photo, 85mm lens, natural lighting, sharp details",
    width: 1024, height: 1024
  },
  ailogo: {
    label: "Logo",
    suffix: "minimal logo design, clean vector style, centered on plain background, professional branding",
    width: 1024, height: 1024
  },
  aiwallpaper: {
    label: "Wallpaper",
    suffix: "stunning phone wallpaper, vertical composition, ultra detailed, vivid colors",
    width: 720, height: 1280
  },
  aiavatar: {
    label: "Avatar",
    suffix: "profile avatar portrait, centered face, clean background, digital art, high detail",
    width: 1024, height: 1024
  },
  aiposter: {
    label: "Poster",
    suffix: "movie poster style, dramatic composition, bold colors, cinematic lighting, vertical poster",
    width: 832, height: 1216
  },
  aicartoon: {
    label: "Cartoon",
    suffix: "cartoon style, fun animated look, bold outlines, bright colors",
    width: 1024, height: 1024
  },
  ai3d: {
    label: "3D render",
    suffix: "3D render, octane render, soft studio lighting, ultra detailed, Pixar style",
    width: 1024, height: 1024
  },
  aipixel: {
    label: "Pixel art",
    suffix: "pixel art, retro game style, 16-bit, crisp pixels",
    width: 1024, height: 1024
  },
  aisketch: {
    label: "Sketch",
    suffix: "pencil sketch, hand drawn, detailed line art, black and white shading",
    width: 1024, height: 1024
  },
  aiwatercolor: {
    label: "Watercolor",
    suffix: "watercolor painting, soft brush strokes, artistic, flowing colors on paper",
    width: 1024, height: 1024
  },
  aicyberpunk: {
    label: "Cyberpunk",
    suffix: "cyberpunk style, neon lights, futuristic city, rain, cinematic, ultra detailed",
    width: 1024, height: 1024
  },
  aifantasy: {
    label: "Fantasy",
    suffix: "epic fantasy art, magical atmosphere, detailed digital painting, dramatic lighting",
    width: 1024, height: 1024
  }
};

// name -> { desc, usage, emoji, system, maxInput }
const TEXT_TASKS = {
  story: {
    desc: "AI short story",
    usage: "📖 Usage: _story <topic>",
    emoji: "📖",
    system: "You are ZK Bot, a storyteller by ZK Zihad. Write a short, engaging story on the user's topic, in the user's language. Keep it under 300 words with a clear ending."
  },
  poem: {
    desc: "AI poem",
    usage: "🌸 Usage: _poem <topic>",
    emoji: "🌸",
    system: "You are ZK Bot, a poet by ZK Zihad. Write a beautiful short poem on the user's topic, in the user's language. 8-16 lines."
  },
  essay: {
    desc: "AI essay",
    usage: "📝 Usage: _essay <topic>",
    emoji: "📝",
    system: "You are ZK Bot, a writing assistant by ZK Zihad. Write a clear structured essay on the user's topic, in the user's language, with introduction, body and conclusion. Keep it under 400 words."
  },
  codeai: {
    desc: "AI code helper",
    usage: "💻 Usage: _codeai <what code you need>",
    emoji: "💻",
    system: "You are ZK Bot, a coding assistant by ZK Zihad. Give clean working code for the user's request with a short explanation. Keep it concise."
  },
  translateai: {
    desc: "AI translate",
    usage: "🌐 Usage: _translateai <text> (or: _translateai to <language>: <text>)",
    emoji: "🌐",
    system: "You are ZK Bot, a translator by ZK Zihad. Translate the user's text. If they name a target language, translate to it; otherwise translate Bengali to English or English to Bengali. Reply with only the translation."
  },
  summarize: {
    desc: "AI summarize text",
    usage: "📌 Usage: _summarize <long text>",
    emoji: "📌",
    system: "You are ZK Bot, a summarizer by ZK Zihad. Summarize the user's text in a few short bullet points, in the same language as the text.",
    maxInput: 4000
  },
  rewrite: {
    desc: "AI rewrite text",
    usage: "✍️ Usage: _rewrite <text>",
    emoji: "✍️",
    system: "You are ZK Bot, a writing assistant by ZK Zihad. Rewrite the user's text more clearly and nicely, same language, same meaning. Reply with only the rewritten text."
  },
  captionai: {
    desc: "AI caption ideas",
    usage: "📸 Usage: _captionai <photo/topic>",
    emoji: "📸",
    system: "You are ZK Bot, a caption writer by ZK Zihad. Give 5 short stylish social media captions for the user's topic, in the user's language, numbered."
  },
  nameai: {
    desc: "AI name ideas",
    usage: "💡 Usage: _nameai <what kind of name>",
    emoji: "💡",
    system: "You are ZK Bot, a naming assistant by ZK Zihad. Give 10 creative name ideas for the user's request, numbered, each with a very short meaning or vibe."
  },
  explainai: {
    desc: "AI explain simply",
    usage: "🧠 Usage: _explainai <topic>",
    emoji: "🧠",
    system: "You are ZK Bot, a teacher by ZK Zihad. Explain the user's topic simply, like to a beginner, in the user's language, with one short example."
  }
};

const registry = {};

for (const [name, style] of Object.entries(STYLES)) {
  registry[name] = {
    desc: `AI ${style.label.toLowerCase()} image`,
    guide: `{pn} <prompt> — AI ${style.label.toLowerCase()} image`,
    countDown: 10,
    run: (ctx, deps) => runImageCommand(ctx, {
      model: "flux",
      usage: `🎨 Usage: _${name} <prompt>`,
      promptSuffix: style.suffix,
      width: style.width,
      height: style.height,
      label: style.label
    }, deps)
  };
}

for (const [name, task] of Object.entries(TEXT_TASKS)) {
  registry[name] = {
    desc: task.desc,
    guide: `{pn} <text> — ${task.desc}`,
    countDown: 5,
    run: (ctx, deps) => runTextTaskCommand(ctx, {
      system: task.system,
      usage: task.usage,
      emoji: task.emoji,
      maxInput: task.maxInput
    }, deps)
  };
}

registry.aivideo = {
  desc: "AI animated video (image + motion)",
  guide: "{pn} <prompt> — animated video from an AI image (zoom/pan motion MP4)",
  countDown: 15,
  run: (ctx, deps) => runAiVideoCommand(ctx, deps)
};

function command(name) {
  const entry = registry[name];
  if (!entry) throw new Error(`zkPackAi: unknown command ${name}`);
  return {
    config: {
      name,
      version: "1.0",
      author: "ZK Zihad",
      countDown: entry.countDown,
      role: 0,
      description: { en: entry.desc },
      shortDescription: entry.desc,
      category: "ai",
      guide: { en: entry.guide }
    },
    onStart: async (ctx) => entry.run(ctx, {}),
    _test: {
      run: (ctx, deps) => entry.run(ctx, deps || {})
    }
  };
}

module.exports = {
  command,
  _test: { registry, names: Object.keys(registry), STYLES, TEXT_TASKS }
};
