# ZK Bot v2.1.1 — Railway Deploy Guide (ফোন দিয়ে, by ZK Zihad)

এই ভার্সনে (v2.1) কুকি আর UID ফাইলে বসাতে হয় না — Railway-র **Variables**-এ বসালেই হবে।
তাই GitHub repo-তে কোনো গোপন জিনিস থাকে না, repo **fork/template হিসেবে শেয়ার করা নিরাপদ**।

## ধাপ ১: GitHub repo তৈরি
- নিজের repo হলে: GitHub → New repository → নাম `zk-bot` → zip-এর ফাইলগুলো আপলোড করো।
- অথবা Muse-কে GitHub কানেক্ট করে দিলে Muse নিজেই private repo বানিয়ে সব ফাইল তুলে দেবে।

## ধাপ ২: Railway-তে deploy
1. [railway.app](https://railway.app) → **Login with GitHub**
2. **New Project → Deploy from GitHub repo** → `zk-bot` repo সিলেক্ট করো
3. Railway নিজেই `Dockerfile` + `railway.json` পেয়ে build শুরু করবে

## ধাপ ৩: Variables বসাও (সবচেয়ে জরুরি ধাপ)
Railway service → **Variables** ট্যাব → একে একে যোগ করো:

| Variable | Value |
|---|---|
| `FB_COOKIE` | বটের alt অ্যাকাউন্টের কুকি (Cookie-Editor → Export → Header String) |
| `ADMIN_UID` | তোমার নিজের Facebook UID |
| `GEMINI_API_KEY` | (ঐচ্ছিক) ফ্রি কী — aistudio.google.com থেকে, `/gpt` চ্যাটের জন্য |
| `BOT_PREFIX` | (ঐচ্ছিক) ডিফল্ট `/` |
| `BOT_NAME` | (ঐচ্ছিক) ডিফল্ট `ZK Bot` |
| `BOT_TIMEZONE` | (ঐচ্ছিক) ডিফল্ট `Asia/Dhaka` |
| `FB_EMAIL` + `FB_PASSWORD` | (ঐচ্ছিক, v2.3.2) Credential-login fallback: কুকি session messaging-এ refuse হলে বট host থেকেই email/password দিয়ে fresh login করে। দুটোই বসাও বা একটাও না |

⚠️ কুকি শুধু Railway Variables-এ বসাও — GitHub ফাইলে বা কারো সাথে শেয়ার করো না।
⚠️ `FB_EMAIL`/`FB_PASSWORD`-ও শুধু Variables-এই বসাও — কখনো GitHub-এ commit করো না, chat-এ পাঠিও না। Alt অ্যাকাউন্ট ব্যবহার করো; checkpoint/2FA আসলে Facebook app-এ approve করতে হতে পারে।

## ধাপ ৪: চালু ও টেস্ট
1. Variables সেভ হলে Railway নিজে redeploy করবে
2. **Deployments → View Logs**-এ login success-এর লেখা এলে বট অনলাইন ✅
3. Messenger গ্রুপে টেস্ট: `/ping`, `/help`, `/sing Tumi Robe Nirobe`, `/effect confetti Hello`, `/guard`
4. (ঐচ্ছিক) Dashboard দেখতে চাইলে: service → **Settings → Networking → Generate Domain** → ওই URL ব্রাউজারে খুললেই বটের dashboard/uptime page আসবে। Dashboard না খুললেও বট Messenger-এ ঠিকমতোই চলবে।

## কুকি বদলাতে হলে
শুধু Railway Variables-এ `FB_COOKIE` আপডেট করো — GitHub-এ কিছু ছোঁয়ার দরকার নেই, Railway নিজে restart নেবে।

## সমস্যা হলে
- **Checkpoint/login fail** → ব্রাউজারে বট অ্যাকাউন্ট লগইন করে verify করো, নতুন কুকি `FB_COOKIE`-তে বসাও
- **Bot reply দিচ্ছে না** → `ADMIN_UID` ঠিক আছে কিনা দেখো; বট গ্রুপে আছে কিনা দেখো
- **Build fail** → Logs-এর শেষ লাইনগুলোর স্ক্রিনশট Muse-কে পাঠাও

## জরুরি নোট (v2.1.1)
- **Gmail/Google credentials লাগবে না।** Log-এ `CREDENTIALS: Gmail/Google Drive credentials are not set` warning দেখলে ভয় পেয়ো না — ওটা স্বাভাবিক, বট ঠিকমতোই চলবে (শুধু mail/Drive attachment feature বন্ধ থাকবে)।
- Railway-তে **Login with GitHub** করার সময় `ventronai` account (ventronai67@gmail.com) ব্যবহার করো — অন্য GitHub account দিয়ে login করলে সঠিক `zk-bot` repo দেখতে পাবে না।
- Variables বসানোর আগে প্রথম deploy-এর log-এ login prompt/error দেখতে পারো — `FB_COOKIE` + `ADMIN_UID` সেভ করলেই Railway redeploy করে বট login করে নেবে।
