# Edit templates (AI Edit)

**Editor → AI Edit → 1. Choose a template.** A template is a named editing style ("Podcast v2") learned from your own edited videos and links, then used to edit raw footage.

## Making one

1. Give it a name (optional; otherwise it's named after the first reference).
2. Add references: upload edited videos (several at once) and/or paste links (YouTube, TikTok, Instagram, Facebook), up to 10.
3. **Learn template**: each reference is measured in turn:
   - cuts per minute and shot length
   - the pauses it keeps
   - punch-in and slow zooms
   - colour
   - caption position, size, words per caption, colours and box
   - hook text
   - speech pace

The template combines the references: numbers by **median**, so one odd video doesn't skew it, and choices (ratio, font, uppercase and so on) by **majority**. A reference that fails (for example, a link the platform blocks) is reported and kept in the list to retry or upload instead; the others still go in.

A link to a video longer than 10 minutes (`MAX_REFERENCE_SECONDS`) is no longer refused: only its first 10 minutes (hook, intro and the start of the body) are downloaded and measured.

References are measured, then the video file is deleted; only the measurements and one small frame are kept.

## Changing one

- **Add references**: more examples into the same template, which is recalculated.
- **Remove a reference**: recalculated without it. A template keeps at least one.
- **Rename**, and **adjust**: caption font, zoom rate and so on via the API. Adjustments are stored as overrides on top of the references, so adding or removing references never undoes them.
- **Save as new version**: copies the references and adjustments to "Podcast v3" (name editable), so you can change it without losing the original. `version` and `parentId` record the lineage.

## Using one

Pick the template, choose the footage, then **Edit**. The edit job uses the template's combined style exactly like a built-in preset: cuts, silence removal, zooms, grade, captions and hook. The result goes onto the timeline to fine-tune.

## Server

- `services/ai-edit/templates.js`: `mergeReferences`, `newTemplate`, `withReference`, `withoutReference`, `withChanges`, `newVersion`, `asTemplate` (styles saved before templates become one-reference templates when changed)
- `services/ai-edit/jobs.js` `runStyleJob`: measures, then adds the reference to the new or existing template in a transaction (a retried job is not added twice), then deletes the reference file (only inside the import folder)
- `routes/ai-edit.ts`:
  - `POST /styles/analyze` takes `{ name }` or `{ templateId }`
  - `PATCH /styles/:id`
  - `POST /styles/:id/versions`
  - `DELETE /styles/:id/references/:refId`
  - Limits: 10 references per template, 50 templates per workspace.

## Switches and cost

- Learning used to need the `styleLearning` AI feature, which is off by default, so it answered "coming soon". Measuring needs no paid AI, so templates now work with it off. With `styleLearning` on, the AI also names the style and reads caption case and hook type (5 AI credits per reference); with it off, learning costs no credits.
- **Rollback**: `STYLE_TEMPLATES=off` restores the old behaviour.
- AI Edit itself is still for paid plans (`nano`, `creator`, `agency`), and needs the video service and the AI Edit worker (Redis).

## Tests

`server/tests/security/edit-templates.test.ts`:
- median and majority merge, with an outlier
- overrides surviving reference changes
- versions and version names
- the reference limit
- styles saved before templates
- reference files deleted only inside the import folder

## B-roll and sound effects

Templates also learn how often a reference cuts away to B-roll and (estimated) how often it uses sound effects. See [AI_EDIT_ENHANCEMENTS.md](AI_EDIT_ENHANCEMENTS.md).
