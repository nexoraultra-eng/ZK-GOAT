# ZK Bot anti-checkpoint deploy guard

Prepared with v3.4.7. This is an operating rule, not a guarantee:
Facebook can still checkpoint or suspend a young account logging in
from a datacenter IP.

## Rules

1. Bundle fixes into ONE bot deploy. At most 1-2 bot deploys per day.
2. Do not deploy to test one small fix while the session is healthy.
3. Recovery order: clear checkpoint in the Facebook app, export a
   fresh complete cookie, then ONE restart/deploy.
4. After recovery, leave the bot running. No restart/login attempts
   while it answers.
5. One cookie, one running service, one host/IP. Never run the same
   cookie on two services.
6. Checkpoint = silence. The bot waits 72 hours on that cookie;
   only a fresh cookie ends the quiet window early.
7. Cold-login budget is 1 per 24 hours. Warm-session continuation
   and a genuinely fresh cookie are the only bypasses.

## v3.4.7 idle defaults

- Presence and typing events: OFF
- Automatic read/delivery receipts: OFF
- Credential cookie refresh: OFF
- Pending auto-scan: none (manual admin `_pending` only)
- Scheduled MQTT restart: no more often than every 72 hours
- Send pacing: at least 3s/thread, at most 6 sends/minute
