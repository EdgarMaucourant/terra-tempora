// Builds the list of civilizations shown on the landing page from the border
// files in public/data (run `npm run data` first if they are missing).
// Output: public/data/civilizations.json, and public/data/civilization-shapes.json
//         with each one's outline, which only the landing page's cards need
//
// One civilization per realm name, and one per group of realms: a group's
// members count as its land.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import polylabel from "polylabel";
import { readWindow } from "./border-files.mjs";
import { loadContinents } from "./grid.mjs";

// Realms that belong together beyond what Wikidata records as predecessors and
// successors. Any member opens the globe with the whole family highlighted.
const FAMILIES = {
  mongol: [
    "Mongol Empire",
    "Yuan Dynasty",
    "Ilkhanate",
    "Golden Horde",
    "Chagatai Khanate",
    "Northern Yuan",
    "Eastern Chagatai Khanate",
    "Mongol Khanate",
  ],
  // Magadha and the dynasties that grew it into an empire.
  magadha: [
    "Janapada of Magadha",
    "Magadha - Haryanka dynasty",
    "Magadha - Shaishunaga dynasty",
    "Nanda Empire",
    "Maurya Empire",
    "Shunga Empire",
  ],
};
// Silhouettes are drawn in a 100 × 100 box; this is the simplification
// tolerance in box units.
const SILHOUETTE_TOLERANCE = 0.9;
// Parts smaller than this share of the largest part are left out of the silhouette.
const SILHOUETTE_MIN_PART = 0.04;
const SILHOUETTE_MAX_PARTS = 8;
// Parts smaller than this (km²) can't be a realm's heartland, unless the realm
// has nothing larger.
const HOME_MIN_AREA = 10_000;
// Parts held for at least this share of the longest-held part's years count as
// held as long.
const HOME_TIE = 0.95;
const KM2_PER_SQ_DEGREE = 111.32 * 111.32;
// A realm stood on a continent when this share of all the land it ever held
// lay there, or this much of it (km²): the Russian Empire's Alaska counts.
const CONTINENT_SHARE = 0.05;
const CONTINENT_KM2 = 100_000;
// Small islands off another continent count as much as a mainland cell there:
// San Andrés does not make Colombia North American, nor Navassa the US islands of the Pacific.
const CONTINENT_FIXES = { colombia: ["sa"], "united-states-minor-outlying-islands": ["oc"] };
// Pictures from each realm's Wikipedia article, by article (see fetch-pictures.mjs).
const PICTURES = existsSync("scripts/civ-pictures.json") ? JSON.parse(readFileSync("scripts/civ-pictures.json", "utf8")) : {};

const index = JSON.parse(readFileSync("public/data/index.json", "utf8"));
const REALMS = existsSync("borders/realms.json") ? JSON.parse(readFileSync("borders/realms.json", "utf8")) : {};

/** A state's name of the time, when it is not just today's name with a regime: { label: "Ottoman Empire" } for Turkey. */
function labelThen(name, year) {
  const label = (REALMS[name]?.periods ?? [])
    .filter((p) => Number(p.from.slice(0, 4)) <= year)
    .sort((a, b) => b.from.localeCompare(a.from))[0]?.label;
  return label && !label.includes(name) ? { label } : {};
}

/**
 * The names a realm went by over its years, when its periods name it
 * differently (Republic of Upper Volta, then Burkina Faso), for the
 * timeline: [{ from, to, name }], or undefined when it kept one name. A
 * period counts from the year it began, as on the map (31 December).
 */
function namePeriods(name, from, to) {
  const periods = (REALMS[name]?.periods ?? [])
    // France: Third Republic; a jointly ruled land keeps its own name (its rulers are not a period of it).
    .map((p) => ({ year: Number(p.from.slice(0, 4)), name: p.jointly ? p.name : (p.detail ?? p.label ?? p.name) }))
    .sort((a, b) => a.year - b.year);
  if (!periods.length) return undefined;
  const out = [];
  for (let i = 0; i < periods.length; i++) {
    const start = Math.max(from, periods[i].year);
    const end = Math.min(to, (periods[i + 1]?.year ?? Infinity) - 1);
    if (start > end) continue;
    const last = out[out.length - 1];
    if (last && last.name === periods[i].name) last.to = end;
    else out.push({ from: start, to: end, name: periods[i].name });
  }
  if (out.length && out[0].from > from) out.unshift({ from, to: out[0].from - 1, name });
  return out.length > 1 || (out.length === 1 && out[0].name !== name) ? out : undefined;
}

/** The other names the map gives a realm over its years, in every language, so that a search for Nauru finds Naoero. */
function formerNames(name, from, to) {
  const periods = (REALMS[name]?.periods ?? []).toSorted((a, b) => a.from.localeCompare(b.from));
  const start = (p) => Number(p.from.slice(0, 4));
  const drawn = periods.filter((p, i) => start(p) <= to && (periods[i + 1] ? start(periods[i + 1]) : Infinity) > from);
  return [...new Set(drawn.flatMap((p) => [p.label, p.labelFr, p.labelEs]))].filter((n) => n && n !== name);
}
const shapes = new Map();
for (const w of index.windows) {
  for (const s of readWindow("public/data", w.file)) shapes.set(s.id, s);
}

function decodeRing(encoded) {
  const out = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < encoded.length; i += 2) {
    x += encoded[i];
    y += encoded[i + 1];
    out.push([x / 100, y / 100]);
  }
  return out;
}

function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[(i + 1) % ring.length];
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function simplify(points, tolerance) {
  if (points.length < 4) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const t2 = tolerance * tolerance;
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a];
    const [bx, by] = points[b];
    const dx = bx - ax;
    const dy = by - ay;
    const len = dx * dx + dy * dy;
    let best = -1;
    let index = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = points[i];
      const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
      const qx = ax + t * dx - px;
      const qy = ay + t * dy - py;
      const d = qx * qx + qy * qy;
      if (d > best) {
        best = d;
        index = i;
      }
    }
    if (best > t2) {
      keep[index] = 1;
      stack.push([a, index], [index, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// The realm's outline at its largest, projected flat (longitude scaled by the
// cosine of the middle latitude) and fitted into a 100 × 100 box. Returned as
// rings of integer [x, y, x, y, …] in that box.
function silhouette(shape) {
  let rings = shape.rings.map(decodeRing);
  // Shapes that cross the antimeridian would stretch across the whole box.
  const lons = rings.flat().map(([x]) => x);
  if (Math.max(...lons) - Math.min(...lons) > 180) {
    rings = rings.map((r) => r.map(([x, y]) => [x < 0 ? x + 360 : x, y]));
  }
  const areas = rings.map(ringArea);
  const largest = Math.max(...areas);
  rings = rings
    .map((r, i) => ({ r, a: areas[i] }))
    .filter(({ a }) => a >= largest * SILHOUETTE_MIN_PART)
    .sort((p, q) => q.a - p.a)
    .slice(0, SILHOUETTE_MAX_PARTS)
    .map(({ r }) => r);
  const all = rings.flat();
  const minY = Math.min(...all.map(([, y]) => y));
  const maxY = Math.max(...all.map(([, y]) => y));
  const k = Math.cos((((minY + maxY) / 2) * Math.PI) / 180);
  const flat = rings.map((r) => r.map(([x, y]) => [x * k, -y]));
  const fx = flat.flat().map(([x]) => x);
  const fy = flat.flat().map(([, y]) => y);
  const [x0, x1, y0, y1] = [Math.min(...fx), Math.max(...fx), Math.min(...fy), Math.max(...fy)];
  const scale = 100 / Math.max(x1 - x0, y1 - y0, 1e-6);
  const ox = (100 - (x1 - x0) * scale) / 2;
  const oy = (100 - (y1 - y0) * scale) / 2;
  return flat
    .map((r) => simplify([...r, r[0]].map(([x, y]) => [ox + (x - x0) * scale, oy + (y - y0) * scale]), SILHOUETTE_TOLERANCE))
    .filter((r) => r.length >= 4)
    .map((r) => r.slice(0, -1).flatMap(([x, y]) => [Math.round(x), Math.round(y)]));
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The realm's heartland: a point inside the part of its land it held for the
 * most years, the largest such part on a tie. That is Great Britain for the
 * British Empire rather than India, and France and Algeria for the French
 * Third Republic rather than French Guiana. The camera frames a realm around it.
 */
function heartland(shapes) {
  const parts = shapes.map((s) =>
    s.rings.map(decodeRing).map((ring) => {
      const xs = ring.map(([x]) => x);
      const ys = ring.map(([, y]) => y);
      const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
      const area = ringArea(ring) * KM2_PER_SQ_DEGREE * Math.cos((midY * Math.PI) / 180);
      return { ring, area, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
    }),
  );
  const largest = Math.max(...parts.flat().map((p) => p.area));
  const seen = new Set();
  const held = [];
  for (const part of parts.flat()) {
    if (part.area < Math.min(HOME_MIN_AREA, largest)) continue;
    const point = polylabel([part.ring], 0.05).map((v) => Math.round(v * 100) / 100);
    const key = `${Math.round(point[0])},${Math.round(point[1])}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const years = new Set();
    shapes.forEach((s, i) => {
      const holds = parts[i].some(
        ({ ring, box }) =>
          point[0] >= box[0] && point[0] <= box[2] && point[1] >= box[1] && point[1] <= box[3] && inRing(point, ring),
      );
      if (holds) for (let y = s.from; y <= s.to; y++) years.add(y);
    });
    held.push({ point, years: years.size, area: part.area });
  }
  // A few years less is a tie: borders redrawn at the edges shouldn't make
  // Sri Lanka the heart of the British Raj.
  const most = Math.max(...held.map((h) => h.years));
  const best = held.filter((h) => h.years >= most * HOME_TIE).sort((p, q) => q.area - p.area)[0];
  return best?.point ?? null;
}

/** The other states a territory was part of, oldest first. */
const otherOwners = (g) =>
  Object.entries(g.partOfYears)
    .filter(([name]) => name !== g.partOf)
    .map(([name, [from, to]]) => ({ from, to, name, ...labelThen(name, from) }))
    .sort((a, b) => a.from - b.from);

const slugify = (name) =>
  name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const familyOf = new Map(Object.entries(FAMILIES).flatMap(([key, names]) => names.map((n) => [n, key])));

// Group the shapes by realm, a group's members going to the group too.
const groups = new Map();
const realm = (key) => groups.get(key) ?? groups.set(key, { name: key, own: [], territory: [], shapes: [] }).get(key);
// A territory (Portuguese Angola, Greenland) is part of the state that owns
// it: it counts as that realm's land too. It is also a civilization of its
// own, marked as part of its owner, so the history of a place such as Macau
// can show it. Hatching and land not yet reviewed are not realms at all.
const territories = new Map();
for (const s of shapes.values()) {
  if (s.kind) continue;
  if (s.partOf) {
    realm(s.partOf).territory.push(s);
    realm(s.partOf).shapes.push(s);
    realm(s.name).own.push(s);
    realm(s.name).shapes.push(s);
    // The years it was a territory, for a realm that was also a state of its
    // own (Bahrain, a British protected state until 1971).
    // Kept owner by owner: Qatar was a dependency of Bahrain, then under Britain's protection.
    const spans = (realm(s.name).partOfYears ??= {});
    const span = spans[s.partOf];
    spans[s.partOf] = span ? [Math.min(span[0], s.from), Math.max(span[1], s.to)] : [s.from, s.to];
    for (const key of s.groups ?? []) realm(key).shapes.push(s);
    continue;
  }
  realm(s.name).own.push(s);
  realm(s.name).shapes.push(s);
  realm(s.name).free = true;
  realm(s.name).freeFrom = Math.min(realm(s.name).freeFrom ?? Infinity, s.from);
  for (const key of s.groups ?? []) realm(key).shapes.push(s);
}

// A territory that changed hands counts as part of the state that held it the longest.
const spanYears = ([from, to]) => to - from;
for (const g of groups.values()) {
  if (!g.partOfYears) continue;
  g.partOf = Object.keys(g.partOfYears).reduce((a, b) => (spanYears(g.partOfYears[b]) > spanYears(g.partOfYears[a]) ? b : a));
  territories.set(g.name, g.partOf);
}

// A group with no realm of its name (the Delhi Sultanate, the Warring States)
// is measured by its members together, year by year: one shape for each set
// of members standing at once.
function snapshots(members, links) {
  // A new snapshot starts whenever a member comes or goes.
  const starts = [...new Set(members.flatMap((s) => [s.from, s.to + 1]))]
    .filter((year) => members.some((s) => s.from <= year && s.to >= year))
    .sort((a, b) => a - b);
  return starts.map((from, i) => {
    const standing = members.filter((s) => s.from <= from && s.to >= from);
    // The realm's own land names it, rather than a larger territory of it.
    const own = standing.filter((s) => !s.partOf);
    const largest = (own.length ? own : standing).reduce((best, s) => (s.area > best.area ? s : best));
    return {
      from,
      to: Math.min(...standing.map((s) => s.to), (starts[i + 1] ?? Infinity) - 1),
      area: standing.reduce((sum, s) => sum + s.area, 0),
      label: largest.label,
      rings: standing.flatMap((s) => s.rings),
      ...links,
    };
  });
}

const continents = loadContinents(readFileSync);

/** The continents of all the land the realm ever held, most of it first. */
function continentsOf(shapes) {
  const cells = new Set();
  for (const s of shapes) for (const ring of s.rings) continents.grid.fillRing(decodeRing(ring), cells);
  return continents.continentsOf(cells, { share: CONTINENT_SHARE, km2: CONTINENT_KM2 });
}

const civilizations = [];
const outlines = {};
const slugs = new Set();
for (const g of groups.values()) {
  // The realm's own shapes, not its group's other members, give its dates, link and silhouette.
  const links = g.own[0] && { wikipedia: g.own[0].wikipedia, wikidata: g.own[0].wikidata };
  const main = !g.own.length
    ? snapshots(g.shapes, index.groups?.[g.name])
    : g.territory.length
      ? snapshots([...g.own, ...g.territory], links)
      : g.own;
  const peak = main.reduce((best, s) => (s.area > best.area ? s : best));
  const count = (key) => {
    const tally = new Map();
    for (const s of main) if (s[key]) tally.set(s[key], (tally.get(s[key]) ?? 0) + 1);
    return [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  };
  let slug = slugify(g.name) || `realm-${peak.id}`;
  while (slugs.has(slug)) slug += "-2";
  slugs.add(slug);
  // A realm with periods goes by its own article and picture (Turkey, not
  // the Ottoman Empire it was for most of its years).
  const wikipedia = (REALMS[g.name]?.periods && REALMS[g.name].wikipedia) || count("wikipedia");
  civilizations.push({
    id: slug,
    name: g.name,
    // The state a territory belongs to, by its realm name.
    ...(g.partOf && { partOf: g.partOf }),
    ...(g.partOf && g.free && { partOfYears: g.partOfYears[g.partOf], ownFrom: g.freeFrom }),
    // The other states it was part of, oldest first.
    ...(g.partOf && g.free && Object.keys(g.partOfYears).length > 1 && { partOfOthers: otherOwners(g) }),
    // The realm or group it shows, then the territories it owned.
    names: [g.name, ...[...territories].filter(([, owner]) => owner === g.name).map(([name]) => name)],
    wikidata: (REALMS[g.name]?.periods && REALMS[g.name].wikidata) || count("wikidata"),
    wikipedia,
    from: Math.min(...main.map((s) => s.from)),
    to: Math.max(...main.map((s) => s.to)),
    // The year the realm reached its largest extent, and where.
    peakYear: Math.round((peak.from + peak.to) / 2),
    area: peak.area,
    center: peak.label,
    // Where the camera frames the realm from (see heartland()).
    // A realm's own land comes first: Bahrain, not the larger Qatar it held.
    home: heartland(g.own.length ? g.own : g.shapes),
    family: familyOf.get(g.name) ?? null,
    continents: CONTINENT_FIXES[slug] ?? continentsOf(g.shapes),
    ...(PICTURES[wikipedia] && { picture: PICTURES[wikipedia] }),
  });
  const former = formerNames(g.name, civilizations.at(-1).from, civilizations.at(-1).to);
  if (former.length) civilizations.at(-1).formerNames = former;
  const named = namePeriods(g.name, civilizations.at(-1).from, civilizations.at(-1).to);
  if (named) civilizations.at(-1).periods = named;
  outlines[slug] = silhouette(peak);
}
civilizations.sort((a, b) => b.area - a.area);

const json = JSON.stringify({ source: index.source, families: FAMILIES, civilizations });
writeFileSync("public/data/civilizations.json", json);
// The names in French and Spanish, from borders/realms.json by way of the index.
if (index.names) {
  for (const l of ["fr", "es"]) {
    const text = Object.fromEntries(civilizations.map((c) => [c.id, { name: index.names[c.name]?.[l] ?? c.name }]));
    writeFileSync(`public/data/i18n/${l}/civilizations.json`, JSON.stringify(text, null, 1) + "\n");
  }
}
// Outlines in the same order as the list.
const shapesJson = JSON.stringify(Object.fromEntries(civilizations.map((c) => [c.id, outlines[c.id]])));
writeFileSync("public/data/civilization-shapes.json", shapesJson);
console.log(
  `${civilizations.length} civilizations, ${(json.length / 1e3).toFixed(0)} kB, outlines ${(shapesJson.length / 1e3).toFixed(0)} kB`,
);
