# How Terra Tempora fits together

One page to read before the code. The file-by-file list is in
[development.md](development.md#layout).

```
borders/ (written by hand)            the sources: who held what, and when
   │  npm run data  (scripts/build-borders.mjs, build-civilizations.mjs, …)
   ▼
public/data/ (built, committed)       border windows, lists, events, translations
   │  npm run build  (Vite)
   ▼
dist/ (static files)  ──────────────► Cloudflare serves them, with no code run
                                      worker/index.js answers only /api/*
```

## The data

- **A change of border is written in `borders/families/`**, walking back from
  2026, with its date and source. Nothing in `public/data/borders-*` is ever
  edited by hand: change `borders/`, run `npm run data`, commit both.
- **The build** groups Natural Earth's provinces by owner, year by year, and
  writes the shapes in 20-year windows, each coarse and in full detail. File
  names carry a hash of the content, so browsers keep them for good.

## The page

1. `index.html` shows the loading screen (`src/loadingScreen.js`), a small plain
   script that works before anything else has arrived. The globe shows through it,
   but nothing can be used until it lifts.
2. `src/main.ts` asks for the border index and the window of the opening year
   first, then sets up the globe (CesiumJS).
3. `BorderData` (`src/data.ts`) downloads windows when a year needs them, and
   hands each new shape to `PolityLayer` (the globe) and `MapView` (the flat map).
4. The globe opens with the camera in place, and only the shapes it shows are
   built (`PolityLayer.viewOnly`, `src/inView.ts`). Once they are drawn, the
   loading screen lifts (`liftLoading`): the rest of the world is built, and what
   the first picture didn't need is downloaded, such as events and stars.

`src/main.ts` holds the state of the page (the year, the realms shown, what is
open) and connects the parts. Each part is in a file of its own that doesn't
know about `main.ts`: it is given what it needs, and calls back. Keep new code
that way, so it can be read and tested alone.

The address says what is shown (`src/links.ts`), so any view can be shared, and
a reload comes back to it.

## The Worker

`worker/index.js` files visitors' reports as GitHub issues, emails kind words,
and records the anonymous usage counts. Every request it answers counts towards
Cloudflare's daily limit, so the page calls it only when a visitor sends
something, and once as they leave. Limits on size and number are at the top of
the file and in `wrangler.jsonc`.

## When something fails

- A download is tried again for about 12 seconds (`src/siteFile.ts`). If the
  borders still don't come, the page says so and offers to try again.
- Lists that are a bonus (countries, documentaries, events) are left out.
- After a release, a page left open reloads itself (`src/newRelease.ts`).
- Errors in visitors' browsers are counted on the private `/stats` page.

## Before you open a pull request

`npm run check`, `npm test`, `npm run build`, `npm run smoke`. The same four run
on GitHub.
