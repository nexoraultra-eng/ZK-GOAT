const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");
const https = require("https");

// ====== এই দুটো নিজের মতো বদলান ======
const VERCEL_URL = "https://YOUR-APP.vercel.app"; // আপনার Vercel ডোমেইন
const API_KEY = "YOUR_API_KEY";                   // Vercel এ দেওয়া API_KEY
// ===================================

const agent = new https.Agent({ keepAlive: true });

const HEADERS = {
  "User-Agent": "curl/8.5.0",
  Accept: "*/*"
};

const BASE = {
  httpsAgent: agent,
  timeout: 10000,
  maxBodyLength: Infinity,
  transformResponse: [d => d]
};

const FORM = { ...HEADERS, "Content-Type": "application/x-www-form-urlencoded" };

function vercelReady() {
  return VERCEL_URL.startsWith("http") && !VERCEL_URL.includes("YOUR-APP");
}

// ১) নিজের Vercel সার্ভিস
async function viaVercel(content) {
  const res = await axios.post(
    VERCEL_URL.replace(/\/+$/, "") + "/api/new",
    Buffer.from(content, "utf-8"),
    {
      ...BASE,
      headers: {
        ...HEADERS,
        "Content-Type": "text/plain; charset=utf-8",
        "x-api-key": API_KEY
      }
    }
  );
  const data = JSON.parse(String(res.data));
  if (data && data.url) return data.url;
  throw new Error("invalid response");
}

// ২) bpa.st
async function viaBpa(content) {
  const form = new URLSearchParams({ raw: content, expiry: "1month" });
  const res = await axios.post("https://bpa.st/curl", form.toString(), {
    ...BASE,
    headers: FORM
  });
  const text = String(res.data);
  const raw = text.match(/Raw URL:\s*(https?:\/\/\S+)/i);
  if (raw) return raw[1];
  const paste = text.match(/Paste URL:\s*(https?:\/\/bpa\.st\/(\S+))/i);
  if (paste) return "https://bpa.st/raw/" + paste[2];
  throw new Error("invalid response");
}

// ৩) dpaste
async function viaDpaste(content) {
  const form = new URLSearchParams({
    content,
    syntax: "js",
    expiry_days: "365"
  });
  const res = await axios.post("https://dpaste.org/api/v2/", form.toString(), {
    ...BASE,
    headers: FORM
  });
  const link = String(res.data).trim().replace(/"/g, "");
  if (/^https?:\/\//.test(link)) return link + "/raw";
  throw new Error("invalid response");
}

// ৪) paste.rs
async function viaPasteRs(content) {
  const res = await axios.post("https://paste.rs/", Buffer.from(content, "utf-8"), {
    ...BASE,
    headers: { ...HEADERS, "Content-Type": "text/plain" }
  });
  const link = String(res.data).trim().split(/\s+/)[0];
  if (/^https?:\/\//.test(link)) return link;
  throw new Error("invalid response");
}

// প্রথম সার্ভিস সঙ্গে সঙ্গে চলে, ব্যাকআপগুলো ৩ সেকেন্ডে না এলে চালু হয়
function uploadRaw(content) {
  return new Promise((resolve, reject) => {
    let done = false;
    let failed = 0;
    const errors = [];
    const hasVercel = vercelReady();

    const jobs = [];
    if (hasVercel) jobs.push(["vercel", viaVercel, 0]);
    jobs.push(["bpa.st", viaBpa, hasVercel ? 3000 : 0]);
    jobs.push(["dpaste", viaDpaste, 3000]);
    jobs.push(["paste.rs", viaPasteRs, 3000]);

    const finish = link => {
      if (done) return;
      done = true;
      resolve(link);
    };
    const fail = (name, e) => {
      errors.push(name + ": " + (e.response ? e.response.status : e.message));
      if (++failed === jobs.length && !done) reject(new Error(errors.join(" | ")));
    };

    for (const [name, fn, delay] of jobs) {
      const run = () => {
        if (done) return;
        fn(content).then(finish).catch(e => fail(name, e));
      };
      delay ? setTimeout(run, delay) : run();
    }
  });
}

module.exports = {
  config: {
    name: "raw",
    aliases: ["rw", "rawlink"],
    version: "4.0",
    author: "Zihad",
    countDown: 3,
    role: 2,
    description: "কমান্ড ফাইল, কোড বা টেক্সটের raw লিংক বানায়",
    category: "owner",
    guide:
      "{pn} <কমান্ডের নাম> → বটের কমান্ড ফাইলের লিংক\n" +
      "{pn} (কোডে রিপ্লাই দিয়ে) → ওই কোডের লিংক\n" +
      "{pn} (.js ফাইলে রিপ্লাই দিয়ে) → ওই ফাইলের লিংক\n" +
      "{pn} <কোড লিখে> → সরাসরি কোডের লিংক"
  },

  onStart: async function ({ args, message, event }) {
    try {
      let code = null;
      let title = "Code";

      // ১) কমান্ড ফাইলের নাম দিলে
      if (args[0]) {
        const fileName = path.basename(args[0]).replace(/\.js$/i, "") + ".js";
        const filePath = path.join(__dirname, fileName);
        if (await fs.pathExists(filePath)) {
          code = await fs.readFile(filePath, "utf-8");
          title = fileName;
        }
      }

      // ২) কোনো মেসেজ/ফাইলে রিপ্লাই দিলে
      if (code === null && event.messageReply) {
        const reply = event.messageReply;
        const file = (reply.attachments || []).find(
          a => a.type === "file" && a.url
        );
        if (file) {
          const res = await axios.get(file.url, {
            ...BASE,
            responseType: "text"
          });
          code = String(res.data);
          title = file.filename || file.name || "File";
        } else if (reply.body) {
          code = reply.body;
          title = "Reply Code";
        }
      }

      // ৩) সরাসরি কোড লিখে দিলে
      if (code === null && args.length) {
        const text = args.join(" ");
        const looksLikeName = args.length === 1 && /^[\w.-]+$/.test(text);
        if (looksLikeName)
          return message.reply(`❌ ${text}.js নামে কোনো ফাইল পাওয়া যায়নি।`);
        code = text;
        title = "Text Code";
      }

      if (code === null || !code.trim())
        return message.reply(
          "ব্যবহার:\n" +
          "• raw <কমান্ডের নাম>\n" +
          "• কোডে রিপ্লাই দিয়ে raw\n" +
          "• raw <কোড লিখে>"
        );

      const link = await uploadRaw(code);
      return message.reply(
        `╭─「 Raw 」\n` +
        `│ 📄 File: ${title}\n` +
        `╰─ ${link}`
      );
    } catch (err) {
      return message.reply("❌ আপলোড ফেল হয়েছে। আবার চেষ্টা করো।");
    }
  }
};
