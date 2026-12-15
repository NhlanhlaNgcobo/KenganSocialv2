# KenganSocial design system

This is how KenganSocial's public pages and app should look. It also lists the checks to run before shipping a screen.

The rules came out of two talks on AI-built interfaces:
- why generated sites all look alike, and how a design-system file plus typography fixes it;
- scroll-driven product storytelling.

Both talks lean on paid generators. KenganSocial uses only free tools: native CSS, `IntersectionObserver`, our own rendered footage, and OFL fonts.

## Tokens

All colours, fonts, radii and shadows come from `client/src/index.css`. The theme is dark by default, and `[data-theme="light"]` switches it to light. Don't hard-code colours in page CSS. The exception is art that shows a fixed artefact, such as a dark phone screen or a brand-kit swatch.

| Role | Token | Value |
| --- | --- | --- |
| Body and UI | `--font-sans` | Geist (OFL) |
| Code, timestamps, file names | `--font-mono` | Geist Mono (OFL) |
| Editorial accent | `--font-serif` | Instrument Serif italic (OFL) |
| Page | `--bg-primary` | `#07070a` dark / `#f4f4f5` light |
| Accent | `--accent-primary` | near-white in dark, near-black in light |

The video editor is always dark. It has its own `--ke-*` tokens in `client/src/editor/editor.css`, and its accent is pinned to `#e4e4e7`. Editor UI must never use `--accent-primary`: in the light theme that turns near-black on the editor's dark surfaces.

## Typography

- Headlines: Geist 700, tight tracking (`-0.035em`), line-height 1.1.
- One serif italic `<em>` per headline at most, on the word that carries the promise. Examples: "a week of *content*", "*already recorded.*" Leave a heading plain if no word earns the serif.
- Body text is 1rem or larger at line-height 1.55 to 1.65, in `--text-secondary`.
- Use mono only for things that are literally data: file names, durations, times, hashtags.

## Layout

- Don't centre-stack every section. Mix them:
  - a centred hero;
  - split heads (`.lp-section__head--split`: headline left, short paragraph right);
  - two-column stories;
  - lists set in rows.
- Show the product, not icons. Every feature card shows real output: rendered clips, a carousel, writer text, the inbox. There are no icon toppers on cards.
- Lists of services (connected accounts) are rows with the platform's own logo, not a grid of identical tiles.
- Leave out stat strips unless the numbers are real and sourced.

## Motion

- Scroll stories (`client/src/pages/Landing/ScrollStory.jsx`):
  - a sticky stage beside steps that scroll;
  - the active step is chosen by `IntersectionObserver` on a reading band (middle of the screen on desktop, just under the stage on mobile);
  - section progress is written to `--p` in one `requestAnimationFrame` per scroll;
  - no animation library.
- Loops play only while on screen (`LoopVideo`, `useVisibleAnimation`).
- Content should never fade away and come back on a loop. Animate in once, then hold.
- Every animation has a `prefers-reduced-motion` fallback that shows the end state.

## Before you ship a screen: the "looks generated" checklist

- [ ] No purple, indigo or blue "tech" gradient, and no gradient text.
- [ ] No grid of identical cards each topped by an icon in a rounded square.
- [ ] No big made-up stat numbers ("10x", "99%").
- [ ] Not every section centred. At least one split or offset layout.
- [ ] Type has character: the serif accent is used once and on purpose, and the default font is not left on its own.
- [ ] Glass and blur only where something sits over moving media.
- [ ] Glows fade out inside their box, with no visible seam.
- [ ] Product imagery is real KenganSocial output, not mock UI or stock "dashboard" art.
- [ ] Copy says what happens ("Captions are burned in, then the shorts go on your calendar"), not adjectives ("powerful", "seamless").
- [ ] Checked in both themes and at 390 px wide.

## Free sources

- Fonts:
  - [Google Fonts](https://fonts.google.com) (Geist, Instrument Serif; SIL Open Font License);
  - [Fontshare](https://www.fontshare.com) (free for commercial use).
- Reference galleries for layout ideas (browse only, never copy):
  - [Refero](https://refero.design);
  - [Fonts In Use](https://fontsinuse.com).
- Motion reference: GreenSock's open-source `gsap-skills` notes (MIT). We use their ideas but not the library. Native CSS and `IntersectionObserver` cover what the landing page needs.
- Footage: `client/public/landing/*` is real renderer output from Pexels sample video (Pexels licence).

## Checking a change

The screenshot scripts use the `puppeteer-core` already in `server/node_modules` and the Edge that ships with Windows, so no extra installs are needed. Capture these, then compare them with the "before" shots:
- `/` in both themes;
- `/` at 1440 px and 390 px wide;
- a scroll pass through the story section.
