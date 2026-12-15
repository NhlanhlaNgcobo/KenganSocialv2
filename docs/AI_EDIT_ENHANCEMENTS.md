# AI Edit enhancements: rough cut, B-roll, sound effects

These are additions to AI Edit (`/api/ai-edit`, editor › AI Edit) and to edit templates. They came out of a review of the open-source editing repos shown in the videos `zFlbP6Joh2k` and `bceZ6c-nqQ8`.

## What an edit now does

| Step | Where | Option (default on) |
|---|---|---|
| **Remove retakes.** A line that is restarted, repeated or abandoned is cut, and the last take is kept. | `server/src/services/ai-edit/enhance.js` `findRetakes`, `subtractRanges`; applied in `planner.js` after the pause and filler cut | `removeRetakes` |
| **B-roll cutaways.** These are full-frame stock clips or photos at moments where something visual is mentioned, at the template's density. | `enhance.js` `brollCues` picks the moments. When AI is configured, the editorial AI pass suggests search words; otherwise the two longest content words of the sentence are used. `broll-assets.js` `resolveBroll` finds the media. | `broll` |
| **Sound effects.** An impact on the hook, pops on callouts, and whooshes into B-roll and punch-ins. Sounds are never closer than 1.4 s apart, at the template's density. | `enhance.js` `sfxCues`; the sounds are generated in the browser by `client/src/editor/lib/sfx-synth.ts` | `sfx` |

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

## Configuration and rollback

- **B-roll video** needs `PEXELS_API_KEY`, a free key from pexels.com/api, which the Stock panel already uses.
  - Without the key, B-roll falls back to Openverse photos with commercial-use licences.
  - If nothing is found, the edit is made without cutaways and says so.
  - Searches are cached for 10 minutes (`services/stock-search.js`, shared with the Stock panel).
- **Sound effects** need no service, key or download.
- **Rollback:** each feature can be switched off per edit with its toggle. Turning all three off produces the same plan as before. The new fields are optional in the client, so plans saved earlier still apply.

## Limits

- **Restarts:** a restart with no pause and no punctuation between the takes (one run-on Whisper sentence) is not detected. Sentences split on punctuation or pauses of 0.75 s or more.
- **B-roll** is placed by rule: spacing, never in the first 3.5 s, and never over the hook or a callout. It does not look at what is on screen.
- **Sound effects** use four built-in sounds: impact, whoosh, pop and riser. The riser is available to the editor, but the planner doesn't place it yet.

## Repos reviewed and licence decisions

| Repo | Licence | Decision |
|---|---|---|
| matt-j-penny `rough-cut`, `free-b-roll`, `storyboard`, `motion-graphics` | none published | Ideas only. The retake rules and the B-roll flow were reimplemented from scratch; no code or text was copied. |
| Leonxlnx/earshot (text-to-SFX, CPU) | MIT | Not installed: installing it needs approval. The built-in synth stands in for it, and Earshot can be added later as a higher-quality sound source. |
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

`server/tests/security/edit-enhance.test.ts`: retakes, range subtraction, B-roll spacing and avoidance, the sound-effect budget, profile learning and defaults, template merging, B-roll lookup fallbacks, and a planner run with AI off.
