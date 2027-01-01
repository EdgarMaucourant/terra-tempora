// Checks the data files and the interface translations before they are
// published: ids are unique and point at things that exist, years and places
// are numbers in range, every event has a known kind, links are https, and
// translations match the English they translate, with markup only where the
// page expects it, and the map still draws the checked realm at each truth
// point (borders/truth-points.json). Run by `npm run check` and on every pull request.
// Prints each problem and exits with an error if there is any.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { holdersIn, loadShapes, realmsIn, shapeHas, unreviewedIn } from "./shapes.mjs";

const DATA = "public/data";
const errors = [];
const warnings = [];
const fail = (where, message) => errors.push(`${where}: ${message}`);
const warn = (where, message) => warnings.push(`${where}: ${message}`);

function read(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    fail(path, `cannot be read as JSON (${error.message})`);
    return null;
  }
}

const isYear = (y) => Number.isInteger(y) && y >= -12000 && y <= new Date().getFullYear();
const isText = (s) => typeof s === "string" && s.trim() !== "";
const isId = (s) => typeof s === "string" && /^[a-z0-9-]+$/.test(s);
const isHttps = (s) => typeof s === "string" && /^https:\/\/[^\s"<>]+$/.test(s);
const isLonLat = (p) =>
  Array.isArray(p) && p.length === 2 && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90 && p.every(Number.isFinite);

// The event kinds, as listed in src/events.ts.
const kindSource = readFileSync("src/events.ts", "utf8").match(/export type EventKind =([^;]+);/)[1];
const KINDS = new Set([...kindSource.matchAll(/"(\w+)"/g)].map((m) => m[1]));

/** Ids appear once each; returns them as a set. */
function uniqueIds(where, items) {
  const ids = new Set();
  for (const item of items) {
    if (!isText(item.id)) fail(where, `an item has no id (${JSON.stringify(item).slice(0, 60)}…)`);
    else if (ids.has(item.id)) fail(where, `id "${item.id}" is used twice`);
    ids.add(item.id);
  }
  return ids;
}

function checkYears(where, item) {
  if (!isYear(item.year)) fail(where, `"${item.id}" has no valid year`);
  if (item.to !== undefined && (!isYear(item.to) || item.to < item.year)) fail(where, `"${item.id}" ends before it starts`);
}

// The home pages go through the Worker (wrangler.jsonc) only while it shows the
// maintenance page: each request there counts against the host's daily limit.
{
  const config = readFileSync("wrangler.jsonc", "utf8");
  const on = /^\s*"MAINTENANCE":\s*"on"/m.test(config);
  const first = JSON.parse(/"run_worker_first":\s*(\[[^\]]*\])/.exec(config)?.[1] ?? "[]");
  for (const page of ["/", "/fr", "/es"]) {
    if (on && !first.includes(page)) fail("wrangler.jsonc", `MAINTENANCE is on but "${page}" is not in run_worker_first, so it shows the globe`);
    if (!on && first.includes(page)) warn("wrangler.jsonc", `MAINTENANCE is off: take "${page}" out of run_worker_first, it uses up the daily requests`);
  }
}

// Border windows
const index = read(`${DATA}/index.json`);
// The realms' names in the other languages, by English name.
for (const lang of ["fr", "es"]) {
  for (const [name, text] of Object.entries(read(`${DATA}/names.${lang}.json`) ?? {})) {
    if (!isText(text)) fail(`names.${lang}.json`, `"${name}" has no name`);
  }
}
// While the borders are rebuilt (borders/), the realms change names, so events,
// documentaries and translations still name realms not rebuilt yet: those are
// counted, not errors.
const rebuilding = index?.reviewedFrom !== undefined;
const stale = new Map();
const staleRef = (where, message) => {
  if (!rebuilding) return fail(where, message);
  const file = where.replace(/ \(.*$/, "");
  stale.set(file, (stale.get(file) ?? 0) + 1);
};
for (const w of index?.windows ?? []) {
  if (!existsSync(`${DATA}/${w.file}`)) fail("index.json", `window file ${w.file} is missing`);
  if (!w.coarse || !existsSync(`${DATA}/${w.coarse}`)) fail("index.json", `the coarse copy of ${w.file} is missing`);
  if (w.from > w.to) fail("index.json", `window ${w.file} ends before it starts`);
  const sources = (w.sources && existsSync(`${DATA}/${w.sources}`) && read(`${DATA}/${w.sources}`)) || null;
  if (!sources) fail("index.json", `the sources of ${w.file} are missing`);
  const file = existsSync(`${DATA}/${w.file}`) && read(`${DATA}/${w.file}`);
  if (!file) continue;
  for (const s of file.shapes ?? []) {
    const isRing = (i) => Number.isInteger(i) && i >= 0 && i < file.rings.length;
    if (sources && s.source !== undefined && !sources[s.source]) fail(w.file, `"${s.name}" points at a source that isn't there`);
    if (!s.rings.every(isRing)) fail(w.file, `"${s.name}" points at a ring that isn't there`);
    if (s.holes && (s.holes.length !== s.rings.length || !s.holes.every((hs) => Array.isArray(hs) && hs.every(isRing)))) {
      fail(w.file, `"${s.name}" has holes that don't match its rings`);
    }
  }
}

// Truth points: places whose realm was checked against a source.
const truth = read("borders/truth-points.json")?.points ?? [];
if (truth.length && index) {
  const { shapes } = loadShapes(DATA);
  for (const t of truth) {
    const where = `truth-points.json (${t.place})`;
    const [from, to] = t.years ?? [];
    if (!isLonLat(t.lonLat) || !isYear(from) || !isYear(to) || to < from || !(t.realm === null || isText(t.realm))) {
      fail(where, "needs a [longitude, latitude], years [from, to] and a realm (or null)");
      continue;
    }
    // Only the shapes around the point matter, whatever the year: found once, not again each year.
    const here = shapes.filter((s) => s.from <= to && from <= s.to && shapeHas(s, t.lonLat));
    for (let year = from; year <= Math.min(to, index.to); year++) {
      if (year === 0) continue;
      const drawn = realmsIn(here, year);
      const ok = t.realm === null ? !drawn.length : drawn.includes(t.realm);
      if (!ok) {
        const unreviewed = unreviewedIn(here, year) ? " (not yet reviewed)" : "";
        fail(where, `in ${year} the map draws ${drawn.join(", ") || "nothing"}${unreviewed}, not ${t.realm ?? "blank land"} (${t.why})`);
        break;
      }
      // Land held by another state than its owner is hatched as that state's, and only then.
      const holders = holdersIn(here, year);
      const held = t.heldBy?.find((h) => h.years[0] <= year && year <= h.years[1])?.by ?? null;
      if (held ? !holders.includes(held) : holders.length) {
        fail(where, `in ${year} the map hatches ${holders.join(", ") || "nothing"}, not ${held ?? "nothing"} (${t.why})`);
        break;
      }
    }
  }
}

// Civilizations and their outlines
const civs = read(`${DATA}/civilizations.json`)?.civilizations ?? [];
const civIds = uniqueIds("civilizations.json", civs);
for (const c of civs) {
  if (!isId(c.id)) fail("civilizations.json", `id "${c.id}" is not lowercase letters, digits and dashes`);
  if (!isText(c.name)) fail("civilizations.json", `"${c.id}" has no name`);
  if (!Number.isInteger(c.from) || !Number.isInteger(c.to) || c.from > c.to) fail("civilizations.json", `"${c.id}" has bad years`);
  if (c.center !== null && !isLonLat(c.center)) fail("civilizations.json", `"${c.id}" has a bad centre`);
  if (c.home !== null && !isLonLat(c.home)) fail("civilizations.json", `"${c.id}" has a bad home`);
  if (c.picture !== undefined && !(isText(c.picture) && !/[|<>[\]{}#]/.test(c.picture))) {
    fail("civilizations.json", `"${c.id}" has a bad picture file name`);
  }
}
const outlines = read(`${DATA}/civilization-shapes.json`) ?? {};
for (const id of civIds) if (!outlines[id]) fail("civilization-shapes.json", `no outline for "${id}"`);
for (const id of Object.keys(outlines)) if (!civIds.has(id)) fail("civilization-shapes.json", `outline for unknown "${id}"`);

// Hand-written events and the history travel's turning points
function checkEvents(file, fields, needCivs) {
  const events = read(`${DATA}/${file}`)?.events ?? [];
  const ids = uniqueIds(file, events);
  for (const e of events) {
    checkYears(file, e);
    if (!KINDS.has(e.kind)) fail(file, `"${e.id}" has unknown kind "${e.kind}"`);
    if (!isLonLat(e.lonLat)) fail(file, `"${e.id}" has no valid place [longitude, latitude]`);
    for (const f of fields) if (!isText(e[f])) fail(file, `"${e.id}" has no ${f}`);
    if (needCivs && !e.civs?.length) fail(file, `"${e.id}" belongs to no civilization`);
    for (const id of e.civs ?? []) if (!civIds.has(id)) staleRef(file, `"${e.id}" names unknown civilization "${id}"`);
    for (const l of e.links ?? []) {
      if (!isText(l.label) || !isHttps(l.url)) fail(file, `"${e.id}" has a link without a label or an https address`);
    }
  }
  return ids;
}
const eventIds = checkEvents("events.json", ["title", "place", "summary", "wikipedia", "search"], true);
const travelIds = checkEvents("travel.json", ["title", "place", "region", "short", "summary", "legacy", "wikipedia", "search"], false);

// Countries
const countries = read(`${DATA}/countries.json`)?.countries ?? [];
const countryIds = uniqueIds("countries.json", countries);
for (const k of countries) {
  // Country ids go into the page's links (#k=<id>).
  if (!isId(k.id)) fail("countries.json", `id "${k.id}" is not lowercase letters, digits and dashes`);
  for (const id of [k.civ, k.focus, ...k.lineage, ...k.territory]) {
    if (!civIds.has(id)) fail("countries.json", `"${k.id}" names unknown civilization "${id}"`);
  }
}

// Documentaries, each on a known platform and about things that exist
const PLATFORMS = new Set([...readFileSync("src/documentaries.ts", "utf8").match(/type Platform =([^;]+);/)[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
// US TV Parental Guidelines or MPA film ratings; France's signalétique (or the ages Netflix and Disney+ show in France).
const RATINGS = { us: /^(TV-(Y|Y7|G|PG|14|MA)|G|PG|PG-13|R|NC-17|NR)$/, fr: /^(TP|-10|-12|-16|-18|\d{1,2}\+)$/ };
const documentaries = read(`${DATA}/documentaries.json`)?.documentaries ?? [];
uniqueIds("documentaries.json", documentaries);
for (const d of documentaries) {
  const where = "documentaries.json";
  if (!PLATFORMS.has(d.platform)) fail(where, `"${d.id}" is on unknown platform "${d.platform}"`);
  if (!isText(d.title)) fail(where, `"${d.id}" has no title`);
  if (!isHttps(d.url)) fail(where, `"${d.id}" needs an https link`);
  if (d.year !== undefined && !isYear(d.year)) fail(where, `"${d.id}" has a bad year`);
  for (const id of d.civs ?? []) if (!civIds.has(id)) staleRef(where, `"${d.id}" names unknown civilization "${id}"`);
  for (const id of d.events ?? []) if (!eventIds.has(id) && !travelIds.has(id)) fail(where, `"${d.id}" names unknown event "${id}"`);
  for (const id of d.countries ?? []) if (!countryIds.has(id)) staleRef(where, `"${d.id}" names unknown country "${id}"`);
  for (const [region, rating] of Object.entries(d.ratings ?? {})) {
    if (!RATINGS[region]) fail(where, `"${d.id}" has a rating for unknown country "${region}"`);
    else if (!RATINGS[region].test(rating)) fail(where, `"${d.id}" has an unknown ${region} rating "${rating}"`);
  }
  if (!d.civs?.length && !d.events?.length && !d.countries?.length) fail(where, `"${d.id}" is not tied to anything`);
}

// Events saved from Wikidata, in shards by civilization id (as in src/wikiEvents.ts)
const SHARDS = 16;
function shardOf(id) {
  let h = 0;
  for (const ch of id) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h % SHARDS;
}
const wdIds = new Map();
for (let n = 0; n < SHARDS; n++) {
  const file = `wd-events/${n}.json`;
  if (!existsSync(`${DATA}/${file}`)) continue;
  const ids = new Set();
  wdIds.set(file, ids);
  for (const [civ, events] of Object.entries(read(`${DATA}/${file}`) ?? {})) {
    if (!civIds.has(civ)) staleRef(file, `unknown civilization "${civ}"`);
    else if (shardOf(civ) !== n) fail(file, `"${civ}" belongs in wd-events/${shardOf(civ)}.json`);
    for (const e of events) {
      const id = `wd:${e.wikipedia}:${e.kind}`;
      ids.add(id);
      checkYears(file, { ...e, id });
      if (!KINDS.has(e.kind)) fail(file, `"${id}" has unknown kind "${e.kind}"`);
      if (e.lonLat !== null && !isLonLat(e.lonLat)) fail(file, `"${id}" has a bad place`);
      if (!isText(e.title)) fail(file, `"${id}" has no title`);
    }
  }
}

// Translated data: public/data/i18n/<lang>/<file>, text by item id
const TRANSLATABLE = {
  "events.json": { ids: eventIds, fields: ["title", "place", "summary", "approx"] },
  "travel.json": { ids: travelIds, fields: ["title", "place", "region", "short", "summary", "legacy", "approx"] },
  "countries.json": { ids: countryIds, fields: ["name", "blurb"] },
  "civilizations.json": { ids: civIds, fields: ["name"] },
};
for (const [file, ids] of wdIds) TRANSLATABLE[file] = { ids, fields: ["title", "place", "summary"] };

const localeCodes = readdirSync("src/locales").filter((f) => f.endsWith(".json")).map((f) => f.replace(/\.json$/, ""));
if (existsSync(`${DATA}/i18n`)) {
  for (const lang of readdirSync(`${DATA}/i18n`)) {
    if (!localeCodes.includes(lang)) fail(`i18n/${lang}`, `no interface translation src/locales/${lang}.json for this language`);
    const files = readdirSync(`${DATA}/i18n/${lang}`, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".json"));
    for (const file of files) {
      const where = `i18n/${lang}/${file}`;
      const rule = TRANSLATABLE[file.replaceAll("\\", "/")];
      if (!rule) {
        fail(where, `is not a translatable data file (${Object.keys(TRANSLATABLE).slice(0, 3).join(", ")}, …)`);
        continue;
      }
      for (const [id, text] of Object.entries(read(`${DATA}/${where}`) ?? {})) {
        if (!rule.ids.has(id)) staleRef(where, `translates unknown item "${id}"`);
        for (const [field, value] of Object.entries(text)) {
          if (!rule.fields.includes(field)) fail(where, `"${id}" translates "${field}", which is not text (${rule.fields.join(", ")})`);
          else if (!isText(value)) fail(where, `"${id}" has an empty ${field}`);
        }
      }
    }
  }
}

// Civilization names must stay unique in every language: the app tells realms apart by name.
for (const lang of existsSync(`${DATA}/i18n`) ? readdirSync(`${DATA}/i18n`) : []) {
  const file = `${DATA}/i18n/${lang}/civilizations.json`;
  if (!existsSync(file)) continue;
  const names = read(file) ?? {};
  const seen = new Map();
  for (const c of civs) {
    const name = names[c.id]?.name ?? c.name;
    if (seen.has(name)) fail(`i18n/${lang}/civilizations.json`, `"${c.id}" and "${seen.get(name)}" are both named "${name}"`);
    seen.set(name, c.id);
  }
}

// The changelog: one entry per version, newest first, the newest being the
// version in package.json, each change written in every interface language.
{
  const where = "src/changelog.json";
  const releases = read(where)?.releases ?? [];
  const version = JSON.parse(readFileSync("package.json", "utf8")).version;
  const semver = (v) => /^\d+\.\d+\.\d+$/.test(v ?? "");
  const newer = (a, b) => {
    const [x, y] = [a, b].map((v) => v.split(".").map(Number));
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  };
  if (!semver(version)) fail("package.json", `version "${version}" is not x.y.z`);
  if (releases[0]?.version !== version) fail(where, `the newest entry must be ${version}, the version in package.json`);
  releases.forEach((r, i) => {
    if (!semver(r.version)) return fail(where, `version "${r.version}" is not x.y.z`);
    if (i && semver(releases[i - 1].version) && newer(releases[i - 1].version, r.version) <= 0) {
      fail(where, `${r.version} is not older than the entry above it`);
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? "")) fail(where, `${r.version} needs a date written YYYY-MM-DD`);
    if (!r.changes?.length) fail(where, `${r.version} lists no change`);
    for (const c of r.changes ?? []) {
      for (const code of localeCodes) {
        if (!isText(c[code])) (code === "en" ? fail : warn)(where, `${r.version} has a change with no "${code}" text`);
      }
      if (c.links !== undefined && !(Array.isArray(c.links) && c.links.every((n) => Number.isInteger(n) && n > 0))) {
        fail(where, `${r.version} has links that are not pull request or issue numbers`);
      }
    }
  });
}

// Interface translations: src/locales/<lang>.json against English
const placeholders = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
const forms = (m) => (typeof m === "string" ? [m] : Object.values(m));
// The files group messages in sections; each message is named by its dotted path.
const PLURAL_FORMS = new Set(["zero", "one", "two", "few", "many", "other"]);
function flatten(section, prefix = "", into = {}) {
  for (const [key, value] of Object.entries(section)) {
    const isMessage = typeof value === "string" || Object.keys(value).every((form) => PLURAL_FORMS.has(form));
    if (isMessage) into[prefix + key] = value;
    else flatten(value, `${prefix + key}.`, into);
  }
  return into;
}
const en = flatten(read("src/locales/en.json") ?? {});
// index.html names its messages in data-i18n attributes, which the type check does not see.
const html = readFileSync("index.html", "utf8");
for (const [, key] of html.matchAll(/data-i18n(?:-\w+)?="([^"]+)"/g)) {
  if (!(key in en)) fail("index.html", `"${key}" is not a message in src/locales/en.json`);
}

// Lakes: outlines of at least three points, in years that make sense.
for (const [i, lake] of (read(`${DATA}/lakes.json`)?.lakes ?? []).entries()) {
  const where = `lakes.json: ${lake.name || `lake ${i}`}`;
  if (!lake.rings?.length || lake.rings.some((r) => r.length < 6 || r.length % 2 || !r.every(Number.isInteger))) fail(where, "has a bad outline");
  if (lake.holes && lake.holes.length !== lake.rings.length) fail(where, "needs a list of islands for each outline");
  for (const y of [lake.from, lake.to]) if (y !== undefined && !isYear(y)) fail(where, `${y} is not a valid year`);
  if (lake.from !== undefined && lake.to !== undefined && lake.to < lake.from) fail(where, "ends before it starts");
  for (const name of [lake.name, lake.fr ?? "", lake.es ?? ""]) if (typeof name !== "string" || name !== name.trim()) fail(where, "has a bad name");
  if (lake.kind !== undefined && !["sea", "lagoon"].includes(lake.kind)) fail(where, `"${lake.kind}" is not a kind of lake`);
}

// Markup is only for the messages index.html shows as markup (data-i18n-html),
// and only simple tags and links to https pages, email addresses or the site's
// own static pages (privacy.html, privacy-fr.html): everything else is shown as
// text, and a translation can never add a script or an event handler.
const MARKUP_KEYS = new Set([...html.matchAll(/data-i18n-html="([^"]+)"/g)].map((m) => m[1]));
const SAFE_TAGS = new Set(["a", "b", "br", "em", "i", "li", "strong"]);
const SITE_PAGES = /^privacy(-fr|-es)?\.html(#[\w-]+)?$/;
const isSafeHref = (v) => isHttps(v) || /^mailto:[\w.+-]+@[\w.-]+$/.test(v) || SITE_PAGES.test(v);
const SAFE_ATTRIBUTES = { href: isSafeHref, target: (v) => v === "_blank", rel: (v) => v === "noopener" };
function checkMarkup(where, key, text) {
  if (!MARKUP_KEYS.has(key)) {
    if (/<[a-z/!]/i.test(text)) fail(where, `"${key}" holds markup, but the page shows it as text`);
    return;
  }
  for (const [tag, name, attributes] of text.matchAll(/<\/?([a-z0-9]+)([^>]*)>/gi)) {
    if (!SAFE_TAGS.has(name.toLowerCase())) fail(where, `"${key}" uses <${name}>, which is not allowed (${[...SAFE_TAGS].join(", ")})`);
    const quoted = [...attributes.matchAll(/\s([\w-]+)="([^"]*)"/g)];
    const rest = attributes.replace(/\s[\w-]+="[^"]*"/g, "").replace(/\/$/, "").trim();
    if (rest || quoted.some(([, attribute, value]) => !SAFE_ATTRIBUTES[attribute]?.(value))) {
      fail(where, `"${key}" has a tag with attributes that are not allowed: ${tag}`);
    }
  }
}
const languages = readFileSync("src/i18n.ts", "utf8");
for (const code of localeCodes) {
  const where = `src/locales/${code}.json`;
  if (!languages.includes(`code: "${code}"`)) fail(where, `"${code}" is not listed in LANGUAGES in src/i18n.ts`);
  const messages = code === "en" ? en : flatten(read(where) ?? {});
  for (const [key, message] of Object.entries(messages)) for (const form of forms(message)) checkMarkup(where, key, form);
  if (code === "en") continue;
  for (const key of Object.keys(messages)) if (!(key in en)) fail(where, `"${key}" is not an English message`);
  for (const [key, english] of Object.entries(en)) {
    const message = messages[key];
    if (message === undefined) {
      warn(where, `"${key}" is not translated yet; English shows instead`);
      continue;
    }
    if ((typeof message === "string") !== (typeof english === "string")) {
      fail(where, `"${key}" must be ${typeof english === "string" ? "text" : "plural forms like the English"}`);
      continue;
    }
    if (typeof message === "object" && !message.other) fail(where, `"${key}" needs an "other" plural form`);
    // A translation may leave a placeholder out, but not use one the English lacks.
    const known = new Set(forms(english).flatMap(placeholders));
    for (const form of forms(message)) {
      if (!isText(form)) fail(where, `"${key}" is empty`);
      for (const name of placeholders(form)) {
        if (!known.has(name)) fail(where, `"${key}" uses {${name}}, which the English does not have`);
      }
    }
  }
}

for (const [file, count] of stale) warn(file, `${count} references to realms or countries not rebuilt yet`);
for (const w of warnings) console.warn(`warning  ${w}`);
for (const e of errors) console.error(`error    ${e}`);
console.log(`${errors.length} errors, ${warnings.length} warnings`);
if (errors.length) process.exit(1);
