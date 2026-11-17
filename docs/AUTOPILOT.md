# Autopilot — approved sources to YouTube Shorts

Autopilot runs the clipping workflow on a schedule:

1. **Discover**: recent uploads from the channels/playlists you approved (YouTube Data API), ranked by *momentum* (views per hour since publishing, boosted by engagement and your niche keywords). Videos already clipped, older than 14 days, shorter than 2 minutes or longer than your limit are skipped.
2. **Clip**: the fastest-growing new video is downloaded (yt-dlp, through the video service) and cut by the normal Clips pipeline — Faster-Whisper transcript, AI moment scoring (hook / flow / value / trend), face-aware 9:16 reframe, burned-in captions and hook title.
3. **Write**: each clip at or above your minimum score gets a Shorts title, description and hashtags from the configured text AI (self-hosted Qwen with `AI_PROVIDER=ollama`), plus a credit line to the source video. If the AI fails, the clip finder's own title and caption are used.
4. **Post**: clips wait in the **Autopilot inbox** for you to edit and approve (default), or — with "Ask me before posting" off — go straight onto the YouTube posting queue at your next free posting times.

Page: **Make → Autopilot** (`/dashboard/autopilot`). Code: `server/src/services/autopilot/`, `server/src/routes/autopilot.ts`, `client/src/pages/AutopilotPage.jsx`.

## Rights

Only **approved sources** are ever downloaded and clipped, and each one needs a "I own it or have the creator's permission" confirmation (recorded with who and when). The niche search only *suggests* trending channels. Re-posting other people's videos without permission is copyright infringement and YouTube treats it as "reused content"; clipping programs where creators pay or allow clippers are the legitimate version of this. Every description credits the source video.

## Running it on your own machine

`server/.env` (in addition to the usual Firebase, Redis and video-service settings):

```
AUTOPILOT=on
YOUTUBE_API_KEY=            # Google Cloud → YouTube Data API v3 → API key
YOUTUBE_LINK_IMPORT=on      # lets the video service download approved source videos
YOUTUBE_CLIENT_ID=          # OAuth client (Web) for posting to your channel
YOUTUBE_CLIENT_SECRET=
AI_PROVIDER=ollama          # optional: local Qwen for the copy (ollama pull qwen3:1.7b)
```

Start Redis (Memurai on Windows), the video service (`python-service`, Faster-Whisper), the API (`cd server && npm run dev`) and the app (`cd client && npm run dev`). Connect YouTube in **Connections**, then on **Autopilot**: approve a source, set clips per day / posting times / timezone, switch it **On**, and press **Run now** for a first run.

The scheduler checks every 15 minutes and runs each enabled workspace when its next run is due (every 24 h by default). A Redis lock keeps one run per workspace at a time; Autopilot and the Clips page share one render queue.

## Limits and costs

| What | Limit |
|---|---|
| Clips per day | 1–6 (YouTube's default 10,000-unit quota ≈ 6 uploads/day) |
| Discovery quota | ~3 units per approved source per run; niche search 100 units (max 10/hour) |
| Your plan | each run charges 1 clip analysis + the source's transcription minutes; each clip 1 AI credit; each scheduled post 1 post |
| Unverified Google project | YouTube keeps API uploads **private** until Google verifies the app |
| Thumbnails | YouTube doesn't let the API set a custom thumbnail on a Short; pick a frame in the YouTube app |
| Downloads | YouTube may block automated downloads ("confirm you're not a bot"); the run then fails with that message and the video is not retried |

## Tests

`server/tests/security/autopilot.test.ts` — discovery against a fake YouTube API (quota units, ranking, filters, dedupe, quota/missing-key errors), niche search, posting slots across timezones and DST, Shorts copy limits and AI fallback, settings validation. A full run against real YouTube/Firestore has not been automated.
