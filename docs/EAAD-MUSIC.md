# EAAD Token Music — Safe Setup Guide

ZK Bot's native music route (v3.0.2) can use a Facebook user access token — the EAAD/EAA token family — to search Meta's licensed music catalog and get real audio asset ids for native Messenger music stickers.

## What the bot needs (Render env, never chat)

| Env var | Value |
| --- | --- |
| `ZK_FB_ACCESS_TOKEN` | Your Facebook user access token (EAAD… / EAA…) for the **bot account** |
| `ZK_IG_USER_ID` | (Optional) Instagram user id linked to the bot account. If unset, the bot resolves it from `/me/accounts` |
| `ZK_FB_GRAPH_VERSION` | (Optional) Graph version, default `v22.0` |

Set them in Render → zk-bot → Environment. **Never paste the token in chat, GitHub, or screenshots.** A token is full account access — treat it like a password.

## Safe way to get a token (official route)

1. Log in to the **bot Facebook account**.
2. Make sure an Instagram account is linked: Instagram app → convert to a professional (Creator/Business) account → link it to a Facebook Page owned by the bot account.
3. Go to developers.facebook.com → My Apps → Create App (your own app, any name).
4. Open the **Graph API Explorer** (Tools menu), select your app, choose **Get User Access Token**, add permissions `instagram_basic` and `pages_show_list`, generate the token.
5. Click the ⓘ next to the token → **Open in Access Token Tool** → **Extend Access Token** (makes it ~60 days).
6. Copy the extended token straight into Render env `ZK_FB_ACCESS_TOKEN`. Do not send it anywhere else.

An EAAD token from your own Facebook Android login works in the same env var.

## Safety rules

- **Never** use third-party "get token" websites that ask for your Facebook password or 2FA code — that is how accounts get stolen.
- Use a token for the **bot account only**, never your personal account.
- Tokens expire (~60 days). If `_music` logs show `eaad-search … reason=token-expired`, repeat steps 4–6.
- If the token leaks anywhere, change the bot account password immediately — that invalidates it.

## How to judge it works

After deploy, run `_music mood off`. Render logs should show:

```
[ZK Music] eaad-search endpoint=ig_audio tracks=5 token=eaad
```

Then the real proof: the music sticker renders **and plays** in Messenger. If logs show `eaad-search ig-user=none`, link the Instagram account to a Page (step 2) or set `ZK_IG_USER_ID`.
