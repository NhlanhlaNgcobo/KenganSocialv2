# Story Studio — short dramas and video ads (≤ 60 s)

**Make → Story Studio** (`/dashboard/story`). Two modes share one pipeline:

| | Short drama | Video ad |
|---|---|---|
| Input | premise, genre, episode number, "previously", optional cast (name, look, voice) | product, what it does (facts), audience, offer, CTA, ad style, length 15/30/45/60 s |
| Script rules | hook in the first 3 s, mostly dialogue, one twist, ends on a cliffhanger | 3 alternative hooks, on-screen text per scene, CTA last, **no invented stats, prices, guarantees or medical claims** |
| Ad styles | — | Problem→Agitate→Solve, AIDA, UGC testimonial, Before/after, Problem→solution demo, 3 reasons |

## Pipeline

1. **Write** — the configured text AI drafts a storyboard (`server/src/services/story/writer.ts`). With `AI_PROVIDER=ollama` this is local Qwen; otherwise the existing provider order.
2. **Editor review** — a second AI pass scores the script (hook, clarity, pacing, emotion, cliffhanger/CTA). Under 80/100 it rewrites the weak scenes once. Locked scenes are never touched.
3. **Edit** — scene cards: what we see, shot, on-screen text, lines per speaker; lock a scene, rewrite one scene with an instruction ("more suspense, end on a slap"), use an alternative hook, change a character's look or voice. The page shows the running length against 60 s.
4. **Make the video** — `server/src/services/story/render.ts`, FFmpeg only (no Remotion, no Chrome):
   - one AI still per scene (`generateImage`, free Pollinations tier), the speaking characters' looks in every prompt so they stay recognisable; a designed gradient if a picture fails
   - each line in its character's voice (`createSpeech`: local Kokoro with `TTS_BASE_URL`, or ElevenLabs); captions-only if no voice provider
   - slow push-in / pull-out per scene, burned captions with the speaker's name, big on-screen text for ads
   - loudness measured (EBU R128) and set to −14 LUFS with a limiter; hard cap 60 s; 1080×1920 H.264/AAC
   - stored with the existing storage driver; preview and download in the page

## Your own media

**Your media** (top of the page) is the workspace's library of its own images (JPG/PNG/WebP, 15 MB) and clips (MP4/MOV/WebM, 3 min, 300 MB), up to 60 files, each with a name and a short note ("product front, white background", "our gym, warm-up"). Files go through the normal storage driver into `workspaces/<ws>/story/assets/`; metadata in Firestore `story_assets`.

- **Writing**: tick which media to use; the writer is told what each file shows and places it on the scenes it fits (`"asset": {"id", "start", "end"}`), preferring it over generated pictures. References to anything outside the workspace's library are dropped.
- **Editing**: each scene card has a **Picture** picker (AI picture, or one of your files); clips get **From / To** seconds and a **Clip sound** switch.
- **Rendering**: an image is used instead of an AI picture (same slow push-in); a clip is trimmed to its in/out points (at most 15 s), cropped to 9:16, and holds its last frame if the scene's lines run longer. With **Clip sound** on, its audio plays under the voices (or at full level if nobody speaks). A file that can't be read falls back to a generated picture, with a warning.

Code: `services/story/assets.ts` (upload checks, posters, storage, workspace-checked reads), routes in `routes/story.ts` (`/api/story/assets`).

Every input and AI reply goes through `normalizeBoard` (`schema.ts`): ≤ 4 characters, ≤ 10 scenes, ≤ 6 lines per scene, scenes that would pass 60 s are dropped, unknown speakers become the narrator, unknown voices are replaced.

## Credits

Draft + review: 2 AI credits · rewrite one scene or re-review: 1 · make the video: 1 render (refunded on failure). Renders share the CPU queue with Clips and Autopilot.

## Ideas taken from AI Content Studio

[naqashafzal/AI-Content-Studio](https://github.com/naqashafzal/AI-Content-Studio) was studied for its approach only — its README claims MIT but the repo has **no licence file**, so no code was copied. Re-implemented ideas: scene cards with locking and single-scene regeneration, a QA/editor pass that rewrites weak scenes before media is generated, per-character voice presets, and broadcast loudness mastering.

## Not yet

Music bed, AI video clips (image-to-video), lip-sync, and series memory across episodes (today "previously" is typed in).

## Tests

`server/tests/security/story.test.ts` and `story-assets.test.ts` — board limits and cleaning; writer draft, editor review (weak unlocked scenes only) and single-scene rewrite with a fake AI; a real FFmpeg render (size, length, voices, picture fallback, −14 ± 2 LUFS, captions-only mode).
