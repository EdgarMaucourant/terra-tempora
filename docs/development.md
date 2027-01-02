# Development

How to build Terra Tempora, rebuild its data, translate it, and find your way around the code. For deploying it, see [deployment.md](deployment.md).

## Run it

```sh
npm install
npm run dev       # http://localhost:5173
npm run build     # static site in dist/
npm run check     # checks the data files and translations
npm test          # unit tests
npm run smoke     # opens the built site in Chrome (after npm run build)
```

All of these run on every pull request (`.github/workflows/check.yml`).
`npm run types`, part of the build, checks the types of the page, the Worker,
the scripts and the tests. New here? Start with [architecture.md](architecture.md).

The border data in `public/data/` is already committed, so the app runs without
rebuilding it. `npm run data` rebuilds it from the rebuilt borders in
`borders/` (see [borders/README.md](../borders/README.md)): the first run
downloads Natural Earth's 1:10m provinces (about 40 MB) into `data-raw/`.
`npm run lakes` rebuilds the lakes (`lakes.json`) from Natural Earth and
`borders/lakes.json`.
`npm run civs` rebuilds only the civilization list from the border files.

## Data files

The borders are rebuilt by hand in `borders/` (see
[borders/README.md](../borders/README.md)); `npm run data` turns them into the
window files in `public/data/`. `npm run geojson` exports those as GeoJSON
(see the README).

Each window covers 20 years from 1815 on (`WINDOW_YEARS` in
`scripts/build-borders.mjs`), with one before 1815 and one for the last year
alone, the one the home page opens on. A shape that stands across several
windows is in each of them, under the same id, so a year needs only its own
window. Shorter windows make each visit lighter and the site bigger; keep
every file well under Cloudflare's 25 MB limit. A window has three files:

| File | What it holds | When the page asks for it |
| --- | --- | --- |
| `borders-A-B.coarse.<hash>.json` | Its shapes with simpler outlines | The timeline reaches its years |
| `borders-A-B.<hash>.json` | The same shapes in full detail | The reader has zoomed in |
| `borders-A-B.sources.<hash>.json` | Where each border comes from | A tooltip or panel shows a source |

`index.json` lists the windows; `names.fr.json` and `names.es.json` hold the
realm names, each downloaded only in its language. The page fetches the
windows beside the year shown once the reader reaches for the timeline.

The list (`civilizations.json`) carries no outlines: the Civilizations popup's card
outlines are in `civilization-shapes.json`, downloaded only once the landing
page shows, so a link straight to the globe skips them.

`npm run check` checks the data files and the translations (ids unique and
known, years and places in range, event kinds known, links https, translations
matching the English, and markup only in the messages shown as markup, limited
to simple tags and https links), and that the map still draws the checked
realm at each truth point (`borders/truth-points.json`).

`npm run audit` looks over the whole map for likely mistakes and writes them to
`docs/audit/report.md`; [data-review.md](data-review.md) explains how the
review of the borders, names and lineages uses it.

Pictures, key figures and the links between realms are read from Wikidata and
Wikimedia Commons in the browser as cards scroll into view, and cached in
`localStorage`. Where Wikimedia cannot be reached, cards show their era colour and initial instead of a picture, and
a civilization is highlighted with its hand-picked family alone.


## Languages

The interface is in English, French and Spanish. The language is, in order: `?lang=fr`
in the address, the page (`/fr`, `/es`), the reader's earlier choice from the language menu (top right),
the browser's languages, then English.

- Interface text is in `src/locales/<code>.json`, grouped in sections that
  follow the parts of the page (see `src/locales/README.md`); the code names a
  message by its path, e.g. `home.panel.welcome`. English
  (`en.json`) is bundled; another language's file is downloaded only by readers
  using it. `{name}` marks a value filled in by the app; a message that depends
  on a number gives its plural forms (`"one"`, `"other"`, and `"few"` or
  `"many"` where the language has them). A key missing from a translation shows
  in English. Fixed text in `index.html` names its key with `data-i18n` (text),
  `data-i18n-html` (markup), `data-i18n-label`, `-title` or `-placeholder`.
- Data text (events, turning points, country names) stays in English in the
  data files. A translation is a file of the same name under
  `public/data/i18n/<code>/`, holding only the text by item id, for example
  `public/data/i18n/fr/events.json`:
  `{"temujin-born": {"title": "Naissance de Temüjin", "summary": "…"}}`.
  Untranslated items stay in English. Translatable: `events.json`,
  `travel.json`, `countries.json`, `civilizations.json` (names) and `wd-events/<n>.json` (ids look like
  `wd:<Wikipedia article>:<kind>`). The `wd-events` translations are not
  written by hand: `scripts/fetch-translations.mjs` reads them from Wikidata
  for every language in `src/locales/` (run by the "Fetch event translations"
  workflow; run it again after fetching new events). Wikipedia links and
  article extracts open the reader's language edition when there is one.
  Civilization names (`civilizations.json`, by id) are fetched the same way,
  from the item of each civilization's English Wikipedia article; realms that
  share an article, or names that would clash, keep their English name. Check
  them after a fetch: Cliopatria sometimes links a realm to a neighbouring
  article. To correct a name, edit the file; the next fetch overwrites it, so
  fix the Wikidata label too.
- To add a language: copy `src/locales/en.json` to `<code>.json`, translate it,
  add the language to `LANGUAGES` in `src/i18n.ts`, translate the data files
  above, and run the "Fetch event translations" workflow.


## Versions

The site has a version number, x.y.z, written in one place: `version` in
`package.json`. The build puts it in the page (`src/version.ts`), where it
shows at the end of the About pop-up and goes with every report (with the
commit, e.g. `1.2.0 (abc1234)`) and the usage counts.

- **x** moves for a big milestone, such as a redesign (2.0.0).
- **y** moves for new features or new content (1.3.0).
- **z** moves for bug fixes only (1.3.1).

Releasing a version means, in the pull request that ships it (or in a small
one after several have been merged):

1. Set the new number in `package.json` and run `npm install` so
   `package-lock.json` follows.
2. Add an entry at the top of `src/changelog.json`: the version, the date
   (YYYY-MM-DD) and the changes, each written in English, French and Spanish
   (`en`, `fr`, `es`), with the numbers of the pull requests or issues it
   comes from in `links`. Write for visitors, not developers.
3. Run `npm run check`: it fails when the newest changelog entry isn't the
   version in `package.json`, when versions are out of order, or when a change
   has no English text.

Publishing a release removes the previous one's border windows and script
chunks, whose names carry a hash. A page left open across a release asks for
them and gets a 404: it then reloads itself (`src/newRelease.ts`), at most
once a minute, when the border index no longer names the missing window or
when Vite reports a missing chunk (`vite:preloadError`). The view is in the
address, so the visitor stays where they were.

Every entry shows on the versions page (`versions.html`, linked from the About
pop-up). The loading screen (`src/loadingScreen.js`) gives visitors something
to read while the globe gets ready: a welcome on the first visit, with an offer
of the guided tour, then the changes since their last visit (at most the last
two releases, skipping bug-fix releases, z only). Both stay until the visitor
moves on. With nothing new, the latest release shows and leaves with the
loading. Its words come from the locales and the changelog when the site is
built (`scripts/loading-screen.ts`), so remember to build after changing them.
The browser remembers the last version shown in `terra-tempora:version-seen`,
and `terra-tempora:whats-new-off` when the visitor asked not to see the
changes again.

## Layout

| Path | What it is |
| --- | --- |
| `scripts/build-borders.mjs` | Builds the border windows from `borders/`: regroups Natural Earth's provinces by owner year by year, cuts them where needed, keeps holes, picks label points |
| `scripts/geometry.mjs` | The geometry it uses: areas, rings as the files store them, points in rings |
| `scripts/build-lakes.mjs` | Builds the lakes, each with the years it existed (`npm run lakes`) |
| `scripts/export-geojson.mjs` | Writes the built borders as GeoJSON (`npm run geojson`) |
| `scripts/border-files.mjs` | Reads and writes the border window files: each distinct ring once, file names hashed so browsers keep them for good, a coarse copy of each window, and the sources beside it |
| `scripts/build-civilizations.mjs` | One entry per civilization: dates, largest extent, outline, family. |
| `src/landing.ts` | The Civilizations, Countries and Nations popups, with multi-select |
| `scripts/build-countries.mjs` | Countries of today and the civilizations that led to each, from the borders |
| `src/countries.ts` | Loads the countries |
| `public/data/events.json` | Key events with places, dates, summaries and sources |
| `src/events.ts` | Event kinds and icons, links and pictures for the panel |
| `src/eventLayer.ts` | Event icons on the globe |
| `src/travel.ts` | The history travel: pacing, camera turns, cards |
| `public/data/travel.json` | Its turning points, with places, dates, stories and sources |
| `src/wikiEvents.ts` | Loads the saved Wikidata events of every other civilization |
| `scripts/fetch-events.mjs` | Fetches those events from Wikidata (run by `.github/workflows/fetch-events.yml`) |
| `scripts/fetch-pictures.mjs` | Picks each civilization's fallback card picture from its Wikipedia article and checks it on Commons; saves `scripts/civ-pictures.json`. Picks corrected by hand go in `scripts/picture-fixes.json` |
| `src/picker.ts` | The list for adding civilizations to the globe and removing them |
| `src/civilizations.ts` | Loads the civilization list; era labels and outlines |
| `src/wikidata.ts` | Pictures, key figures and predecessor/successor links from Wikimedia |
| `src/data.ts` | Downloads and decodes the time windows on demand |
| `src/siteFile.ts` | Downloads a data file, trying again when the connection fails |
| `src/polityLayer.ts` | Builds, fades and frees the border shapes and labels on the globe |
| `src/lakes.ts` | The lakes, drawn over the realms on the globe and the flat map |
| `src/timeline.ts` | The zoomable time axis: eras, lanes, ticks, playhead and gestures |
| `src/timelineGrip.ts` | Resizing the timeline panel from its top edge |
| `src/mapView.ts` | The flat map: projections, drawing, pan, zoom and hit testing |
| `src/eras.ts` | The eras of world history and their boundary years |
| `src/main.ts` | Links, globe setup, highlighting, hover and click, playback, details card |
| `src/links.ts` | What the page's address opens, and the address of what is shown |
| `src/homeColours.ts` | Gives each realm of the home globe its colour |
| `src/pageFit.ts` | Fits the title, the side tabs and the slim timeline of phones to the page |
| `src/graphics.ts` | Brings the globe back after the browser took its graphics away |
| `src/visitorPlace.ts` | The part of the world the globe opens on, from the time zone |
| `src/loadingScreen.js`, `scripts/loading-screen.ts` | The loading screen: its progress bar and its welcome or latest changes, over the page until the borders in view are drawn (`liftLoading` in `src/main.ts`); the script that puts its words in |
| `src/years.ts` | Year formatting (negative years are BCE) |
| `src/feedback.ts` | The report form and what it sends |
| `src/contactKey.ts` | The public key that encrypts the email visitors leave with a report |
| `scripts/contact-key.mjs`, `scripts/read-contact.mjs` | Make that key pair; read an encrypted email from an issue |
| `scripts/home-pages.ts` | The French and Spanish home pages, `/fr` and `/es`, written by the build |
| `worker/index.js` | The Cloudflare Worker: shows the maintenance page, files reports as GitHub issues, records and reads the usage counts |
| `src/analytics.ts` | The anonymous usage counts the page sends |
| `stats.html`, `src/stats.ts` | The private `/stats` page that shows them |
| `src/i18n.ts` | Languages: picks one, loads its text, fills in messages and translated data |
| `src/locales/` | Interface text, one file per language |
| `scripts/check-data.mjs` | Checks the data and translations (`npm run check`) |
| `tests/` | The unit tests (`npm test`) and a short visit to the built site (`smoke.mjs`) |
| `scripts/audit.mjs`, `scripts/who.mjs`, `scripts/shapes.mjs` | The data audit (`npm run audit`), what the map draws at a place, and the shape reader they share |
| `scripts/fetch-wikidata-facts.mjs` | Saves the Wikidata facts the audit compares the realms with |
| `src/colors.ts` | Highlight colours and the grey for other realms |
| `src/home-palette.json` | The colours of the home globe, given out by `scripts/home-colours.mjs` |

