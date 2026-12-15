# AI Edit enhancements: rough cut, B-roll, sound effects

These are additions to AI Edit (`/api/ai-edit`, editor › AI Edit) and to edit templates. They came out of a review of the open-source editing repos shown in the videos `zFlbP6Joh2k` and `bceZ6c-nqQ8`.

## What an edit now does

| Step | Where | Option (default on) |
|---|---|---|
| **Remove retakes.** A line that is restarted, repeated or abandoned is cut, and the last take is kept. | `server/src/services/ai-edit/enhance.js` `findRetakes`, `subtractRanges`; applied in `planner.js` after the pause and filler cut | `removeRetakes` |
| **B-roll cutaways.** These are full-frame stock clips or photos at moments where something visual is mentioned, at the template's density. | `enhance.js` `brollCues` picks the moments. When AI is configured, the editorial AI pass suggests search words; otherwise the two longest content words of the sentence are used. `broll-assets.js` `resolveBroll` finds the media. | `broll` |
| **Sound effects.** An impact on the hook, pops on callouts, and whooshes into B-roll and punch-ins. Sounds are never closer than 1.4 s apart, at the template's density. | `enhance.js` `sfxCues`; the sounds are made by Earshot in the video service (`python-service/sfx_render.py`), with `client/src/editor/lib/sfx-synth.ts` as the fallback | `sfx` |

**Applying an edit** (`applyEditPlan`, now async):
- **B-roll** is downloaded through `/api/assets/file/:provider/:id`. This is the same ID-only proxy the Stock panel uses, so the server never fetches a client URL. Clips go on an **AI B-roll** track above the footage: muted, scaled to cover the frame, and starting slightly into the stock clip. Photos get a slow push-in.
- **Sound effects** go on an **AI sound effects** track as small WAV files at the template's volume.
- Re-applying replaces these tracks by name. Undo is one Ctrl+Z.
- Anything that failed to download is reported in the toast.

## Templates learn B-roll and sound effects

Each profile now carries two more settings:
- `broll {enabled, perMinute, clipSec, share}`
- `sfx {enabled, perMinute, volume, estimated}`

**How they are learned** (`profile.js` `profileFromMetrics`):
- **B-roll:** in a reference where a person is on camera at least 30% of the time, the shots without a face are taken to be cutaways. That share and the median shot length give the rate per minute.
- **Sound effects:** the reference's audio is not separated yet, so the density is *estimated* from the cutting pace:
  - 15 or more cuts per minute: 0.4 × cuts per minute;
  - 6 to 14 cuts per minute: 0.25 × cuts per minute;
  - fewer than 6: off.
  
  The style card shows "(estimated)".

**Multi-reference templates** merge these settings the same way as the rest: the median for numbers and the majority for on/off (`templates.js`).

**Templates and presets saved before this change** get defaults from their pacing when read (`sanitizeProfile`):

| Pacing | B-roll | Sound effects |
|---|---|---|
| fast | 4/min | 8/min |
| medium | 2/min | 3/min |
| slow | off | off |

The presets have their own values:

| Preset | B-roll | Sound effects |
|---|---|---|
| podcast | 1.5/min | 2/min |
| viral | 4/min | 10/min |
| vlog | 2/min | off |
| cinematic | off | off |

## Transitions and layouts

### What is measured in a reference (`python-service/style_analysis.py`)

**Transitions.** For up to 40 detected cuts, a one-second window around the cut is decoded at 24 fps. Each cut is classified as one of:
- a hard cut;
- a dissolve (the picture moves from shot A to shot B over several frames);
- a dip to black or to white;
- a flash;
- a whip (the move happens while frame detail collapses, so it reads as motion blur).

The median transition length is also recorded.

**Layout.** The analysis records two shares of frames:
- `stackedShare`: frames with two faces one above the other (a split screen);
- `fitShare`: frames where flat, blurred or black bands sit above and below a detailed middle (a wide shot over a blur).

### How the template learns them (`profile.js`)

**Transitions:** `transitions {enabled, perMinute, durationSec, mix}`.
- `perMinute` is cuts per minute × the share of cuts that aren't hard cuts.
- `mix` maps the measured kinds to editor transitions:

| Measured | Editor transition |
|---|---|
| dissolve | `fade` |
| black | `fadeblack` |
| white | `fadewhite` |
| flash | `flash` |
| whip | `ks-whip-carry` |

- Transitions are only switched on when at least 2 of the checked cuts, and at least 10% of them, are not hard cuts.
- Templates with several references average their mixes.

**Layout:** `layout {mode}`.

| Mode | When it's learned |
|---|---|
| `split` | `stackedShare` is 0.25 or more |
| `fit` | `fitShare` is 0.35 or more |
| `track` | otherwise (follow the face) |

Templates with several references take the majority mode.

**Older references** were learned before this measurement existed. A template made only from those falls back to defaults by pacing:
- fast: whips and flashes;
- medium: hard cuts;
- slow: dissolves.

Re-adding a reference measures it properly.

### Where an edit places them

**Transitions** (`enhance.js` `planTransitions`):
- They only go on cuts where the footage jumps.
- Never inside one continuous take (punch-ins, re-framing).
- Never at a split or fit piece.
- Never under B-roll.
- Dissolves and dips need at least 1 s of removed footage. Whips and flashes also go on ordinary jump cuts and are kept to 0.35 s or less.
- Types follow the template's mix.
- Each transition is at most 40% of the shorter neighbouring piece.
- Whip and flash transitions get a whoosh when sound effects are on.

**Layouts** (`planner.js` `pieceLayout`, `frameInBox`):
- **split:** applies in vertical edits of wide footage when two people are on screen for a piece. The left-hand person fills the top half (main track) and the right-hand person fills the lower half: a copy of the piece on an **AI layout** track with a frame mask.
- **fit:** the main piece is the same shot covering the frame and blurred, and the layout track holds the whole shot.
- **auto:** split when two people are on screen, otherwise follow-face.

The edit option **Layout** chooses Style (the template's layout), Auto, Follow face, Split speakers or Full frame. **Transitions** is a toggle.

### Frame mask (new editor capability)

Overlay clips can have `mask {x, y, w, h}`, in canvas fractions.
- **Preview:** CSS `clip-path: inset(...)` on the layer.
- **Export** (`timeline-render.service.js`): the overlay is placed on a transparent canvas, cropped to the mask rectangle in even pixels, and composited there. This also works with keyframed positions.
- **Test:** `export-limits.test.ts` renders a red/blue split and checks both halves.

### Editor templates (Templates › Auto-cut)

- **Transitions:**
  - A template's transition no longer goes on every cut (`lib/cut-transitions.ts`).
  - Dissolves and dips stay on cuts that skip a second or more. Zoom, flash, glitch and whip-style transitions also work on jump cuts.
  - A transition is never longer than 80% of the shorter piece.
  - Before, "tidy" templates faded on every removed pause.
- **Wide footage:** vertical templates now offer **Crop to fill** or **Whole shot** (over a blurred copy). Podcast clip and Customer testimonial default to Whole shot, so both speakers stay visible. The card thumbnail previews the chosen layout.
- **Category menu:** a broken separator character ("Gym ? 10 recipes") is fixed.

## Configuration and rollback

- **B-roll video** needs `PEXELS_API_KEY`, a free key from pexels.com/api, which the Stock panel already uses.
  - Without the key, B-roll falls back to Openverse photos with commercial-use licences.
  - If nothing is found, the edit is made without cutaways and says so.
  - Searches are cached for 10 minutes (`services/stock-search.js`, shared with the Stock panel).
- **Sound effects** need no key and no network at runtime.
  - **Source:** [Earshot](https://github.com/Leonxlnx/earshot) (MIT) renders them in the video service. It rebuilds recorded sounds in code: no model and no audio files.
  - **Pinning:** Earshot is pinned to commit `7a7f7c5` in `python-service/requirements.txt`, installed as a GitHub archive because the image has no git and the PyPI name `earshot` is a different project.
  - **Sound per kind:** each kind is one catalogue design and seed:
    - impact: `slam/title`
    - whoosh: `whoosh/airy`
    - pop: `pop/soft`
    - riser: `rise/air`, cut to 1.6 s
  - **Timing:** each sound is shifted so its peak lands where the planner's cue timing expects it, the same place as the built-in synth.
  - **Caching:**
    - the video service caches renders on disk (`SFX_CACHE_DIR`);
    - the API keeps the four files in memory;
    - the Docker build pre-renders them, so the first edit doesn't wait for Earshot's one-time compile (about 30 s).
  - **Flow:**
    - the editor asks `GET /api/ai-edit/sfx/:kind`;
    - the API checks the kind and the workspace's plan, then asks the video service `GET /sfx/:kind`;
    - it passes on only WAV files.
  - **Rollback:**
    - set `AI_EDIT_SFX_ENGINE=builtin` on the API, or `SFX_ENGINE=builtin` on the video service;
    - the editor then uses its built-in synth, and it does the same whenever the engine is unreachable.
- **Rollback:** each feature can be switched off per edit with its toggle. Turning all of them off (retakes, B-roll, sound effects, transitions) and choosing Layout › Follow face produces the same plan as before. The new fields are optional in the client, so plans saved earlier still apply.

## Limits

- **Restarts:** a restart with no pause and no punctuation between the takes (one run-on Whisper sentence) is not detected. Sentences split on punctuation or pauses of 0.75 s or more.
- **B-roll** is placed by rule: spacing, never in the first 3.5 s, and never over the hook or a callout. It does not look at what is on screen.
- **Sound effects** use four sounds: impact, whoosh, pop and riser. The riser is available to the editor, but the planner doesn't place it yet.

## Repos reviewed and licence decisions

| Repo | Licence | Decision |
|---|---|---|
| matt-j-penny `rough-cut`, `free-b-roll`, `storyboard`, `motion-graphics` | none published | Ideas only. The retake rules and the B-roll flow were reimplemented from scratch; no code or text was copied. |
| Leonxlnx/earshot (text-to-SFX, CPU) | MIT | Installed (approved 2026-12-15), pinned to commit `7a7f7c5`. It is the sound-effect source; the built-in synth is the fallback. |
| HyperFrames | Apache-2.0 (reverse-any-video is a paid Pro feature) | Candidate for animated titles. Not built. |
| ACE-Step 1.5 (music generation) | MIT | Candidate for background music. Needs a GPU host. Not built. |
| pixelfx, three.js, Huashu Design | MIT | Candidates for overlays and motion graphics. Not built. |
| OpenScreen | MIT | Desktop screen recorder; not relevant to the server. |
| gaze-correction-cam | BSD-3 | Candidate. Not built. |
| Robust Video Matting | GPL-3.0 | Not used: copyleft. |
| MMAudio | weights CC-BY-NC, GPU | Not used: non-commercial. |
| lemo-opuscar style docs | CC BY-NC | Not used: non-commercial. |
| video-shotcraft | Apache-2.0, but depends on Remotion's commercial licence | Not used. |
| Blender MCP | GPL | Not used. |

## Tests

- **Layouts and transitions:** `server/tests/security/edit-layout-transitions.test.ts`.
- **Overlay mask render:** `server/tests/security/export-limits.test.ts`.
- **Sound effects:**
  - `python-service/tests/test_sfx_render.py`: peak alignment, renders and cache;
  - `server/tests/security/ai-edit-sfx.test.ts`: kind checks, workspace access, cache, rollback flag, non-WAV answers.
- **Transition classifier:** `python-service/tests/test_style_transitions.py` (cut, dissolve, dip to black or white, whip, fit frames).
- **Other enhancements:** the file below.


`server/tests/security/edit-enhance.test.ts`: retakes, range subtraction, B-roll spacing and avoidance, the sound-effect budget, profile learning and defaults, template merging, B-roll lookup fallbacks, and a planner run with AI off.
