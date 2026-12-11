# Clips: review the edit plan before cutting

**Clips → "Review the edit plan before cutting"** (on by default in the page; off for API callers unless `reviewPlan: true`).

The project transcribes the video and finds its best moments as usual, then **stops** at `awaiting_approval` and shows an edit plan. Nothing is rendered until the user approves it.

## What the plan shows

Per proposed clip:
- opening frame, rank, editorial score and why it was picked
- the cut: start / end (±1 s buttons or typed seconds), length, and "Planned cut" to undo a trim
- the transcript of the cut with ~14 words either side; clicking a word moves the nearest edge of the cut to it
- opening text (the hook burned in at the start), title, post caption, framing (Auto / Follow face / Split speakers / Full frame)
- a "Cut this clip" switch to drop it

For the whole project: caption style, opening text on/off, progress bar, brand logo and colours.

**Approve and make N clips** renders only the kept clips with those edits. **Discard plan** deletes the project.

## API

- `POST /api/clips` and `POST /api/clips/from-url` accept `reviewPlan: true`.
- `GET /api/clips/:id` returns `status: 'awaiting_approval'` with `editPlan: { duration, maxLength, settings, items[] }`; `items[].context` is `[text, start, end]` words around each cut.
- `POST /api/clips/:id/approve` with `{ clips: [{ id, keep, start, end, title, hook, caption, layout }], settings: { captionStyle, layout, hookTitle, progressBar, brand } }` returns `202`, then the project renders like any other.
  - `400`: a clip that isn't in the plan, a cut shorter than 3 s or longer than the preset allows (1.5 × its maximum, at most 180 s), or nothing kept
  - `409`: not waiting for approval; approval is claimed in a transaction, so a plan renders once
  - `410 SOURCE_GONE`: the original video is no longer on the server

Every decision is checked against the stored plan (`services/clips/edit-plan.js`): cuts are clamped into the video, text is cleaned and length-capped, unknown layouts or caption styles fall back to the plan's. Any workspace member can approve; the source is read from the upload of the member who started the project.

## Code

- `server/src/services/clips/edit-plan.js`: `buildEditPlan`, `applyApproval`
- `server/src/services/clips/index.js`: `analyzeSource` (transcribe and find moments), `planFrames`, `renderClips`. `createClips` composes them unchanged for Autopilot and free clips.
- `server/src/routes/clips.ts`: planning branch in `runProject`, `POST /:id/approve`. YouTube imports now keep `sourceUploadId` so their plan can be rendered later.
- `client/src/components/clips/EditPlanReview.jsx`, wired into `client/src/pages/Clips/ClipsPage.jsx`

## Rollback

Untick the option, or send no `reviewPlan`: the pipeline runs straight through exactly as before.

## Tests

`server/tests/security/edit-plan.test.ts`:
- plan contents and the bounded transcript context
- approval rules (drops, trims, clamping, text cleaning, unknown ids, length limits, nothing kept)
- a real run: analysis renders nothing, and only the approved, trimmed clip is cut, at 1080×1920 and the edited length
