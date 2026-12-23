// Builds the globe's border data from the rebuilt borders in borders/ (see
// borders/README.md), and from nothing else.
// Input:  Natural Earth 1:10m provinces (public domain), downloaded into
//         data-raw/ on the first run: the pieces every map is made of;
//         borders/2026.json, who owns each piece today; borders/cuts.geojson,
//         pieces cut along an older line; borders/families/*.json, each
//         country's changes walked back from 2026; borders/realms.json, the
//         realms' names and links.
// Output: public/data/index.json plus public/data/borders-*.json, one file per
//         time window (format: scripts/border-files.mjs).
//
// A year shows the map as it stood on 31 December of that year. Land no
// family has reviewed for a year is drawn as "not yet reviewed".
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import polygonClipping from "polygon-clipping";
import polylabel from "polylabel";
import { topology } from "topojson-server";
import { presimplify, simplify } from "topojson-simplify";
import { merge } from "topojson-client";
import { coarsen, writeWindow } from "./border-files.mjs";

const PIECES_FILE = "data-raw/ne_10m_admin_1_states_provinces.geojson";
const PIECES_URL =
  "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_10m_admin_1_states_provinces.geojson";
const OUT = "public/data";
// The year today's map stands for, and the first year of the timeline.
const TODAY = 2026;
const FIRST_YEAR = -3400;
// Visvalingam area below which a point is dropped, in square degrees: about
// the detail of a 5 km tolerance.
const MIN_WEIGHT = 0.0004;
// Parts of a shape smaller than this (km²) are dropped, unless the shape has
// nothing larger (Macau, Gibraltar, small island states).
const MIN_PART_AREA = 20;

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const today = read("borders/2026.json");
const realms = read("borders/realms.json");
const cuts = read("borders/cuts.geojson");
const families = readdirSync("borders/families")
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => ({ file: f, ...read(`borders/families/${f}`) }));

async function ensurePieces() {
  if (existsSync(PIECES_FILE)) return;
  console.log(`Downloading ${PIECES_URL}`);
  const response = await fetch(PIECES_URL);
  if (!response.ok) throw new Error(`Could not download Natural Earth (${response.status})`);
  mkdirSync("data-raw", { recursive: true });
  writeFileSync(PIECES_FILE, Buffer.from(await response.arrayBuffer()));
}

// ---------------------------------------------------------------- geometry

const R = 6371;
const RAD = Math.PI / 180;
/** Area of a closed ring in km², on the sphere. */
function sphereArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    sum += (x2 - x1) * RAD * (Math.sin(y1 * RAD) + Math.sin(y2 * RAD));
  }
  return (Math.abs(sum) / 2) * R * R;
}

const polygonsOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);

/** Rings stored as integers of 0.01°, delta-encoded: [x0, y0, dx1, dy1, …]. */
function encodeRing(ring) {
  const pts = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const x = Math.round(ring[i][0] * 100);
    const y = Math.round(ring[i][1] * 100);
    const last = pts[pts.length - 1];
    if (last && last[0] === x && last[1] === y) continue;
    pts.push([x, y]);
  }
  const out = [];
  withoutSlits(pts).forEach(([x, y], i, a) => out.push(i === 0 ? x : x - a[i - 1][0], i === 0 ? y : y - a[i - 1][1]));
  return out;
}

/**
 * Drops the zero-width slits left where two merged pieces share an edge but
 * not point for point (one side has a point the other lacks): the outline
 * runs out along the edge and straight back to the same point, which is drawn
 * as a spike. A loop back to the same point within a few points, whose area is
 * tiny beside its length, is such a slit.
 */
function withoutSlits(pts) {
  let changed = true;
  while (changed) {
    changed = false;
    const seen = new Map();
    for (let i = 0; i < pts.length; i++) {
      const key = `${pts[i][0]},${pts[i][1]}`;
      const j = seen.get(key);
      if (j !== undefined && i - j >= 2 && i - j <= 12) {
        const loop = pts.slice(j, i);
        let area = 0;
        let far = 0;
        for (let k = 0; k < loop.length; k++) {
          const [ax, ay] = loop[k];
          const [bx, by] = loop[(k + 1) % loop.length];
          area += ax * by - bx * ay;
          far = Math.max(far, Math.hypot(ax - loop[0][0], ay - loop[0][1]));
        }
        if (far >= 5 && Math.abs(area) / 2 < 0.01 * far * far) {
          pts.splice(j + 1, i - j);
          changed = true;
          break;
        }
      }
      seen.set(key, i);
    }
    // A needle: one point the outline runs out to and straight back from, along
    // straight lines over 0.2° long (cut lines, not coasts).
    for (let i = 0; !changed && i < pts.length && pts.length > 4; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const [ux, uy, vx, vy] = [b[0] - a[0], b[1] - a[1], c[0] - b[0], c[1] - b[1]];
      const [lu, lv] = [Math.hypot(ux, uy), Math.hypot(vx, vy)];
      if (lu >= 20 && lv >= 20 && (ux * vx + uy * vy) / (lu * lv) < -0.998) {
        pts.splice(i, 1);
        changed = true;
      }
    }
  }
  return pts;
}

function labelPoint(ring, holes = []) {
  return polylabel([ring, ...holes], 0.05).map((v) => Math.round(v * 100) / 100);
}

// ---------------------------------------------------------------- pieces

await ensurePieces();
const provinces = read(PIECES_FILE).features;

/** Every piece of land: a Natural Earth province, or a part cut out of one. */
const pieces = new Map();
// A point in each sliver a cut leaves (a small part on either side of its
// line, beside a larger one): a hole made of slivers is not drawn as a hole.
const sliverPoints = [];
const SLIVER_AREA = 400;
// Each province's points by 1° cell (provincePoints).
const provinceIndex = new Map();
for (const f of provinces) {
  const p = f.properties;
  pieces.set(p.adm1_code, { id: p.adm1_code, unit: p.adm0_a3, ground: p.gu_a3, name: p.name, geometry: f.geometry });
}
// The Natural Earth province each cut piece comes from, through cuts of cuts.
const rootOf = new Map();
for (const cut of cuts.features) {
  const from = pieces.get(cut.properties.from);
  if (!from) throw new Error(`cuts.geojson: no piece ${cut.properties.from}`);
  const outline = polygonsOf(cut.geometry);
  const lost = provincePoints(cut.properties.from);
  const inside = orient(withLostPoints(polygonClipping.intersection(polygonsOf(from.geometry), outline), lost));
  const outside = orient(withLostPoints(polygonClipping.difference(polygonsOf(from.geometry), outline), lost));
  rootOf.set(cut.properties.id, rootOf.get(cut.properties.from) ?? cut.properties.from);
  pieces.set(cut.properties.id, { ...from, id: cut.properties.id, name: cut.properties.note, keep: !!cut.properties.keep, geometry: { type: "MultiPolygon", coordinates: inside } });
  from.geometry = { type: "MultiPolygon", coordinates: outside };
  for (const side of [inside, outside]) {
    if (side.length < 2) continue;
    const areas = side.map((poly) => sphereArea(poly[0]));
    const largest = Math.max(...areas);
    side.forEach((poly, i) => areas[i] < SLIVER_AREA && areas[i] < largest && sliverPoints.push(polylabel(poly, 0.001)));
  }
}
// A later cut can drop from one piece a point of an earlier cut's line that
// the piece on the other side keeps (where the line crosses the province's
// edge again, as the Koblenz zone's does at the Rhine). The two pieces then no
// longer share that edge point for point, and drawn as one they leave a slit.
// So each piece of a cut province gets back the points of its siblings' edges.
{
  const families = new Map();
  for (const [id, root] of rootOf) (families.get(root) ?? families.set(root, [root]).get(root)).push(id);
  for (const ids of families.values()) {
    const grid = new Map();
    for (const id of ids)
      for (const [key, pts] of indexPoints(pieces.get(id).geometry)) (grid.get(key) ?? grid.set(key, []).get(key)).push(...pts);
    for (const id of ids) {
      const piece = pieces.get(id);
      piece.geometry = { type: "MultiPolygon", coordinates: withLostPoints(polygonsOf(piece.geometry), grid) };
    }
  }
}

/**
 * The points of a Natural Earth province, indexed by 1° cell. Clipping drops
 * the points that lie on a straight line between two others (60° north along
 * Alberta), so a cut piece would no longer share that edge point for point
 * with its neighbour, and the two would not merge cleanly when drawn as one.
 */
function provincePoints(id) {
  if (provinceIndex.has(id)) return provinceIndex.get(id);
  const province = provinces.find((q) => q.properties.adm1_code === id);
  // A cut made from another cut goes by that cut's points as they are now.
  if (!province) return indexPoints(pieces.get(id).geometry);
  provinceIndex.set(id, indexPoints(province.geometry));
  return provinceIndex.get(id);
}
function indexPoints(geometry) {
  const grid = new Map();
  for (const poly of polygonsOf(geometry))
    for (const ring of poly)
      for (const pt of ring) {
        const key = `${Math.floor(pt[0])},${Math.floor(pt[1])}`;
        (grid.get(key) ?? grid.set(key, []).get(key)).push(pt);
      }
  return grid;
}

/** Puts back, along each long edge of clipped polygons, the province points that clipping dropped from it. */
function withLostPoints(polygons, grid) {
  const along = (a, b) => {
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const len2 = dx * dx + dy * dy;
    if (len2 < 0.01) return [];
    const found = [];
    for (let x = Math.floor(Math.min(a[0], b[0])); x <= Math.floor(Math.max(a[0], b[0])); x++)
      for (let y = Math.floor(Math.min(a[1], b[1])); y <= Math.floor(Math.max(a[1], b[1])); y++)
        for (const p of grid.get(`${x},${y}`) ?? []) {
          const t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2;
          if (t <= 1e-9 || t >= 1 - 1e-9) continue;
          const off = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / Math.sqrt(len2);
          if (off < 1e-6) found.push([t, p]);
        }
    // A point can be listed more than once (by a piece and by its sibling): keep it once.
    const seen = new Set();
    return found
      .sort((u, v) => u[0] - v[0])
      .map(([, p]) => p)
      .filter((p) => !seen.has(`${p[0]},${p[1]}`) && seen.add(`${p[0]},${p[1]}`));
  };
  return polygons.map((poly) =>
    poly.map((ring) => ring.flatMap((pt, i) => (i === ring.length - 1 ? [pt] : [pt, ...along(pt, ring[i + 1])]))),
  );
}

/**
 * Polygons wound as Natural Earth winds them (outer rings clockwise), which
 * the merging of pieces relies on; polygon-clipping winds them the other way.
 */
function orient(polygons) {
  const signed = (ring) => {
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) sum += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
    return sum;
  };
  return polygons.map((poly) => poly.map((ring, i) => ((signed(ring) > 0) === (i === 0) ? ring : [...ring].reverse())));
}

/** The pieces a selector names: a piece id, a Natural Earth unit (PRT) or ground unit (CXR). */
function select(selector) {
  if (pieces.has(selector)) return [selector];
  const found = [...pieces.values()].filter((p) => p.unit === selector || p.ground === selector).map((p) => p.id);
  if (!found.length) throw new Error(`No piece matches "${selector}"`);
  return found;
}

// ---------------------------------------------------------------- owners

/** Today's owner of a piece: { owner, territory?, hatch? }, or null for land nobody owns. */
function todayOf(piece) {
  const own = (o) => (o === undefined ? undefined : o);
  const found = own(today.pieces[piece.id]) ?? own(today.groundUnits[piece.ground]) ?? own(today.units[piece.unit]);
  if (found === undefined) throw new Error(`2026.json: no owner for ${piece.id} (${piece.unit})`);
  return found;
}

const state = new Map([...pieces.values()].map((p) => [p.id, todayOf(p)]));

// Every change, newest first, with the pieces it names resolved.
const changes = families
  .flatMap((f) =>
    f.changes.map((c) => ({
      ...c,
      family: f.family,
      year: Number(c.date.slice(0, 4)),
      before: c.before.map((b) => ({ ...b, ids: b.pieces.flatMap(select) })),
    })),
  )
  .sort((a, b) => b.date.localeCompare(a.date));

/** The first year each piece is reviewed back to (today's map is reviewed for every piece). */
// Land nobody owns today (Antarctica, the Spratly Islands) is left out.
const reviewedFrom = new Map([...pieces.keys()].map((id) => [id, state.get(id) === null ? -Infinity : TODAY]));
for (const f of families) {
  for (const r of f.reviewed) {
    for (const id of r.pieces.flatMap(select)) reviewedFrom.set(id, Math.min(reviewedFrom.get(id), r.from));
  }
}
const firstReviewed = Math.min(...[...reviewedFrom.values()].filter(Number.isFinite));

// Problems that stop the build: a change or a former owner with no source, an owner with no realm.
const problems = [];
const knownRealm = (name, where) => {
  if (!realms[name]) problems.push(`${where}: "${name}" is not in borders/realms.json`);
};
for (const [id, s] of state) {
  if (!s) continue;
  knownRealm(s.owner, `2026.json (${id})`);
  if (s.territory) knownRealm(s.territory, `2026.json (${id})`);
  if (s.hatch) knownRealm(s.hatch.by, `2026.json (${id})`);
}
for (const c of changes) {
  const where = `${c.family} ${c.date}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date)) problems.push(`${where}: date must be YYYY-MM-DD`);
  if (!c.what || !c.source?.title || !/^https:\/\//.test(c.source?.url ?? "")) problems.push(`${where}: needs what, and a source with a title and an https url`);
  if (!["exact", "close", "rough"].includes(c.confidence)) problems.push(`${where}: confidence must be exact, close or rough`);
  for (const b of c.before) {
    if (b.owner && (!b.source?.title || !/^https:\/\//.test(b.source?.url ?? ""))) {
      problems.push(`${where}: each "before" needs a source about the land as it was, with a title and an https url`);
    }
    if (b.owner) knownRealm(b.owner, where);
    if (b.territory) knownRealm(b.territory, where);
    if (b.hatch) knownRealm(b.hatch.by, where);
    if (b.hatch?.with) knownRealm(b.hatch.with, where);
  }
}
if (problems.length) {
  for (const p of problems) console.error(p);
  process.exit(1);
}

// ---------------------------------------------------------------- years

/**
 * What each year draws, as keyed groups of pieces: a realm's own land, a
 * territory of it, land hatched by the state that holds it, or land not yet
 * reviewed. Walked back from today, undoing each year's changes.
 */
const runs = new Map(); // key -> list of { from, to, ids, meta }
function addYear(year, groups) {
  for (const [key, g] of groups) {
    const list = runs.get(key) ?? runs.set(key, []).get(key);
    const ids = [...g.ids].sort().join(",");
    const sig = `${ids}|${JSON.stringify(g.meta)}`;
    const last = list[list.length - 1];
    if (last && last.sig === sig && last.from === year + 1) last.from = year;
    else list.push({ from: year, to: year, sig, ids: [...g.ids], meta: g.meta });
  }
}

const pieceArea = new Map([...pieces.values()].map((p) => [p.id, polygonsOf(p.geometry).reduce((s, poly) => s + sphereArea(poly[0]), 0)]));

/** The change that explains a group of pieces at a year: the latest one up to it, else the next one after. */
function changeFor(ids, year, indigenous) {
  const set = new Set(ids);
  const total = ids.reduce((s, id) => s + pieceArea.get(id), 0);
  // Only changes of owner or territory: a hatching beginning (Indonesia
  // invading Portuguese Timor) leaves the land's own border as it was. A
  // change to a sliver of the group (Mayotte joining France in 2011) does not
  // explain the rest of it.
  const touched = (c) => c.before.reduce((s, b) => s + b.ids.filter((id) => set.has(id)).reduce((t, id) => t + pieceArea.get(id), 0), 0);
  const touching = changes.filter((c) => !c.hatchOnly && touched(c) >= total * 0.01);
  const pick = (list) => list.find((c) => c.year <= year) ?? list.findLast((c) => c.year > year) ?? null;
  // Indigenous land is often cut out of a province, and named again whenever
  // the land around it changes hands: the cession of Taiwan to Japan in 1895
  // says nothing of the Bunun mountains, so only a change that moved it counts.
  const moved = (c) => ids.reduce((s, id) => s + (c.moved.has(id) ? pieceArea.get(id) : 0), 0) >= total * 0.01;
  return (indigenous && pick(touching.filter(moved))) || pick(touching);
}

/**
 * How sure a hatching's lines are: the confidence of the change on its start
 * date that names the piece (Tigray, taken by Italy in late 1935, is rough).
 */
function hatchConfidence(h, id) {
  const c = changes.find((c) => c.date === h.since && c.before.some((b) => b.ids.includes(id)));
  return c?.confidence === "rough" ? { confidence: "rough" } : {};
}

const baseSource = { title: "Natural Earth", url: today.source.url, what: `Borders of ${TODAY}` };
/**
 * The source of a border is about the realm drawn: after a change, the
 * change's own source (Angola, since 1975); before it, the source of what the
 * land was (Portuguese Angola, until 1975).
 */
function sourceOf(c, year, ids) {
  if (!c) return baseSource;
  const until = c.year > year;
  const set = new Set(ids);
  const from = until ? c.before.find((b) => b.ids.some((id) => set.has(id))) : c;
  return {
    title: from.source.title,
    url: from.source.url,
    ...(from.map && { map: from.map }),
    what: c.what,
    date: c.date,
    ...(until && { until: true }),
    confidence: c.confidence,
  };
}

/** A realm's name for a year, when one of its periods names it differently. */
function periodName(name, year) {
  const period = periodOf(name, year);
  return period && period.name !== name ? period.name : undefined;
}

/**
 * A country's name in a year when it differs from its realm's: its common
 * name then (Siam, Upper Volta), in English, French and Spanish. The regime
 * (Third Republic) is not part of the name: the hover says it (regimeOf).
 * Only the rulers of a land held jointly go in brackets, "New Hebrides
 * (France and United Kingdom)".
 */
function countryName(name, year) {
  const p = periodOf(name, year);
  if (!p || (!p.label && !(p.detail && p.jointly))) return undefined;
  const r = realms[name] ?? {};
  const one = (label, detail) => (detail && p.jointly ? `${label} (${detail})` : label);
  return {
    en: one(p.label ?? name, p.detail),
    fr: one(p.labelFr ?? p.label ?? r.fr ?? name, p.detailFr ?? p.detail),
    es: one(p.labelEs ?? p.label ?? r.es ?? name, p.detailEs ?? p.detail),
  };
}

/** A country's regime in a year, shown on hover: Third Republic (not for a land held jointly). */
function regimeOf(name, year) {
  const p = periodOf(name, year);
  return p?.detail && !p.jointly ? p.detail : undefined;
}

/** A holder's plain name for a year, when a period labels it otherwise: "held by the Ottoman Empire". */
function heldName(name, year) {
  const label = periodOf(name, year)?.label;
  return label && label !== name ? label : undefined;
}

/** The period of a realm a year falls in, if it has periods. */
function periodOf(name, year) {
  const periods = (realms[name]?.periods ?? []).filter((p) => Number(p.from.slice(0, 4)) <= year);
  return periods.sort((a, b) => b.from.localeCompare(a.from))[0];
}

// The pieces whose owner or territory each change really moved, and the changes
// that only begin or end a hatching, found by walking back once.
{
  const walk = new Map(state);
  for (const c of changes) {
    c.hatchOnly = c.before.every((b) =>
      b.ids.every((id) => {
        const after = walk.get(id);
        return after && b.owner === after.owner && (b.territory ?? null) === (after.territory ?? null);
      }),
    );
    const was = new Map();
    for (const b of c.before) {
      const value = b.owner ? { owner: b.owner, ...(b.territory && { territory: b.territory }), ...(b.hatch && { hatch: b.hatch }) } : null;
      for (const id of b.ids) {
        if (!was.has(id)) was.set(id, walk.get(id));
        walk.set(id, value);
      }
    }
    const land = (v) => (v ? `${v.owner}|${v.territory ?? ""}` : null);
    c.moved = new Set([...was].filter(([id, v]) => land(v) !== land(walk.get(id))).map(([id]) => id));
  }
}

// Who held each piece, by the name shown on it (a territory's, else its
// owner's), with the years: for the history of each place of today.
const heldBy = new Map(); // piece id -> Map(name -> [from, to])

const current = new Map(state);
let pendingChanges = [...changes];
for (let year = TODAY; year >= firstReviewed; year--) {
  // Undo the changes made after 31 December of this year, newest first.
  while (pendingChanges.length && pendingChanges[0].year > year) {
    const c = pendingChanges.shift();
    for (const b of c.before) {
      const value = b.owner ? { owner: b.owner, ...(b.territory && { territory: b.territory }), ...(b.hatch && { hatch: b.hatch }) } : null;
      for (const id of b.ids) current.set(id, value);
    }
  }
  const groups = new Map();
  const add = (key, id, meta) => (groups.get(key) ?? groups.set(key, { ids: [], meta }).get(key)).ids.push(id);
  for (const [id, s] of current) {
    // Unreviewed land goes by today's country: one shape for all of it would
    // be too large for the globe to draw.
    if (reviewedFrom.get(id) > year) add(`unreviewed|${state.get(id).owner}`, id, { kind: "unreviewed" });
    // Reviewed land no state held that year (inland Angola before the
    // treaties): drawn light grey within today's borders, owned by no one,
    // and kept to tell visitors that its borders are missing. Land no state
    // owns today (Antarctica) is not missing any.
    else if (!s) {
      if (state.get(id)) {
        add("blank", id, { kind: "blank" });
        add(`blank|${state.get(id).owner}`, id, { kind: "blank", drawn: true });
      }
    }
    else {
      if (s.territory) {
        // A territory can belong to a group of territories too (Tonkin in French Indochina).
        // The group starts at its "groupFrom" date (French Equatorial Africa in
        // 1910) and ends at its "groupUntil" date (French West Africa in 1958).
        const r = realms[s.territory];
        const inGroup = !(r?.groupFrom && r.groupFrom > `${year}-12-31`) && !(r?.groupUntil && r.groupUntil <= `${year}-12-31`);
        const group = r?.group && inGroup ? r.group : null;
        add(`territory|${s.owner}|${s.territory}`, id, { name: s.territory, partOf: s.owner, ...(group && { groups: [group] }) });
        // The group's own outline, drawn over its members with its name.
        if (group) add(`group|${group}`, id, { kind: "group", name: group });
      }
      else {
        // A country can belong to a group too (Ukraine, as the Ukrainian SSR, in the Soviet Union).
        const r = realms[s.owner];
        const inGroup = !(r?.groupFrom && r.groupFrom > `${year}-12-31`) && !(r?.groupUntil && r.groupUntil <= `${year}-12-31`);
        const group = r?.group && inGroup ? r.group : null;
        add(`realm|${s.owner}`, id, { name: s.owner, ...(group && { groups: [group] }) });
        if (group) add(`group|${group}`, id, { kind: "group", name: group });
      }
      if (s.hatch) {
        const h = s.hatch;
        // One hatching per territory under it, so that each one stands for its
        // own land (French Togoland, not French Cameroon).
        add(`hatch|${s.owner}|${s.territory ?? ""}|${h.by}|${h.since}`, id, {
          kind: "hatch",
          name: s.owner,
          // The territory under it, so the hatching is named after its land
          // even where its label point falls in a lagoon (Chagos Archipelago).
          ...(s.territory && { land: s.territory }),
          by: h.by,
          // The holder's name that year when a period names it otherwise
          // (the First Hellenic Republic, the Ottoman Empire).
          ...(heldName(h.by, year) && { byName: heldName(h.by, year) }),
          ...(h.with && heldName(h.with, year) && { withName: heldName(h.with, year) }),
          since: h.since,
          note: h.note,
          ...(h.with && { with: h.with }),
          ...(h.trust && { trust: true }),
          ...(h.occupied && { occupied: true }),
          ...(h.confirmed && { confirmed: h.confirmed }),
          ...(h.rough && { rough: true }),
          source: { title: h.source.title, url: h.source.url, ...(h.map && { map: h.map }), ...hatchConfidence(h, id) },
        });
      }
    }
  }
  for (const [id, s] of current) {
    if (!s || reviewedFrom.get(id) > year) continue;
    const name = s.territory ?? s.owner;
    const seen = heldBy.get(id) ?? heldBy.set(id, new Map()).get(id);
    const span = seen.get(name);
    seen.set(name, span ? [year, span[1]] : [year, year]);
  }
  for (const [key, g] of groups) {
    // A group goes by its name of the time too (Serbia and Montenegro, the Yugoslav group in 2003-06).
    if (g.meta.kind === "group") {
      const display = countryName(g.meta.name, year)?.en;
      const regime = regimeOf(g.meta.name, year);
      g.meta = { ...g.meta, ...(display && { display }), ...(regime && { regime }) };
      continue;
    }
    if (g.meta.kind) continue;
    // A territory carries its state's name on the map, "Azores (Portugal)",
    // unless its own name already says it (Portuguese Angola: withOwner false).
    // A period can say otherwise (Middle Congo, a period of French Congo).
    const period = periodName(g.meta.name, year);
    const withOwner = (period && periodOf(g.meta.name, year).withOwner) ?? realms[g.meta.name]?.withOwner;
    const owner = g.meta.partOf && withOwner !== false ? g.meta.partOf : null;
    // A country goes by its common name of the time (Siam); its regime
    // (Third Republic) is shown on hover, not in the name.
    const display = g.meta.partOf ? (owner ? `${period ?? g.meta.name} (${owner})` : period) : countryName(g.meta.name, year)?.en;
    const regime = g.meta.partOf ? undefined : regimeOf(g.meta.name, year);
    g.meta = { ...g.meta, ...(display && { display }), ...(regime && { regime }), source: sourceOf(changeFor(g.ids, year, realms[g.meta.name]?.indigenous), year, g.ids) };
    groups.set(key, g);
  }
  addYear(year, groups);
}

// ---------------------------------------------------------------- shapes

console.log(`${pieces.size} pieces, ${changes.length} changes, reviewed back to ${firstReviewed}`);
const pieceList = [...pieces.values()];
const indexOf = new Map(pieceList.map((p, i) => [p.id, i]));
let topo = topology({ pieces: { type: "GeometryCollection", geometries: pieceList.map((p) => p.geometry) } });
topo = presimplify(topo);
topo = simplify(topo, MIN_WEIGHT);

/**
 * Rings wider than BAND degrees of longitude cut into bands that wide: the
 * globe fills a very wide ring (Russia) unevenly. Only for land drawn without
 * borders, as the cuts would show as lines.
 */
const BAND = 30;
function banded(ring) {
  const xs = ring.map((p) => p[0]);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  if (x1 - x0 <= BAND) return [ring];
  const out = [];
  for (let x = Math.floor(x0 / BAND) * BAND; x < x1; x += BAND) {
    const box = [[[x, -90], [x + BAND, -90], [x + BAND, 90], [x, 90], [x, -90]]];
    for (const poly of polygonClipping.intersection([ring], box)) out.push(poly[0]);
  }
  return out;
}

/**
 * An inner point of each small place of its own, to find its part once
 * merged: a piece cut with "keep" (Diu), or a whole territory of today made of
 * one piece (Saint Barthélemy, drawn as part of France before 2007).
 */
const unitSize = new Map();
for (const p of pieces.values()) unitSize.set(p.unit, (unitSize.get(p.unit) ?? 0) + 1);
const keptPoint = new Map(
  [...pieces.values()]
    .map((p) => ({ p, polys: polygonsOf(p.geometry).sort((a, b) => sphereArea(b[0]) - sphereArea(a[0])) }))
    // A piece made of small islands only (the Scattered Islands) keeps them all.
    .map(({ p, polys }) => ({ p, polys, tiny: polys.length > 1 && polys.every((poly) => sphereArea(poly[0]) < MIN_PART_AREA) }))
    .filter(({ p, tiny }) => tiny || p.keep || (today.units[p.unit] && unitSize.get(p.unit) === 1))
    .map(({ p, polys, tiny }) => [p.id, (tiny ? polys : polys.slice(0, 1)).map((poly) => polylabel(poly, 0.001))]),
);

const allMarks = [...keptPoint.values()].flat();

/** Whether a point lies in a ring, or by it when the ring is a few points only (Diu once simplified). */
function atRing(point, ring) {
  if (inRing(point, ring)) return true;
  const near = (v, i) => Math.abs(v - point[i]) < 0.05;
  return ring.every(([x, y]) => near(x, 0) && near(y, 1));
}

function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < xi + ((y - yi) / (yj - yi)) * (xj - xi)) inside = !inside;
  }
  return inside;
}

/**
 * The outer rings of a group of pieces merged into one shape, small parts
 * dropped, each with its holes: land of another realm wholly inside it
 * (Lesotho in South Africa, Mahdist Berber inside the Egyptian Sudan), so
 * the inner realm is not drawn over the outer one. Banded (unreviewed) land
 * keeps no holes.
 */
function outline(ids, { bands = false } = {}) {
  const geoms = ids.map((id) => topo.objects.pieces.geometries[indexOf.get(id)]).filter((g) => g.type);
  const merged = merge(topo, geoms);
  const marks = ids.flatMap((id) => keptPoint.get(id) ?? []);
  const outers = polygonsOf(merged)
    .filter((poly) => poly[0].length >= 4)
    .map((poly) => ({ ring: poly[0], area: sphereArea(poly[0]), ...holesOf(bands ? [] : poly.slice(1)) }));
  if (!outers.length) return null;
  const largest = outers.reduce((a, b) => (b.area > a.area ? b : a));
  // A small place of its own (Diu, Saint Barthélemy) stays however small.
  const kept = outers.filter(
    (o) => o === largest || o.area >= Math.min(MIN_PART_AREA, largest.area) || marks.find((m) => atRing(m, o.ring)),
  );
  const square = (ring) => {
    const [x, y] = ring[0].map((v) => Math.round(v * 100));
    return [x - 1, y - 1, 2, 0, 0, 2, -2, 0];
  };
  const parts = kept
    .flatMap((o) =>
      (bands ? banded(o.ring) : [o.ring]).map((ring) => ({ ring, holes: o.holes, mark: o !== largest && marks.find((m) => atRing(m, o.ring)) })),
    )
    // A kept small place that simplifying has worn away is a small square.
    .map(({ ring, holes, mark }) => {
      const r = encodeRing(ring);
      return mark && (r.length < 6 || !inRing(mark, ring)) ? { r: square([mark]), holes: [] } : { r, holes };
    })
    .filter(({ r }) => r.length >= 6);
  // A part too small to keep three points at 0.01° is drawn as a small square.
  if (!parts.length) parts.push({ r: square(largest.ring), holes: [] });
  const rings = parts.map((p) => p.r);
  const holes = parts.some((p) => p.holes.length) ? parts.map((p) => p.holes) : undefined;
  // True areas, from the unsimplified pieces, sum over the group.
  return {
    rings,
    holes,
    label: labelPoint(largest.ring, largest.holeRings),
    area: kept.reduce((s, o) => s + o.area, 0),
  };
}

/**
 * The holes of a merged polygon worth drawing, encoded: those as big as a
 * part we keep, or holding a small place of its own (San Marino, Lesotho),
 * but not the slivers a cut's line leaves along today's borders.
 * Their unencoded rings (holeRings) place the label.
 */
function holesOf(inner) {
  const holeRings = inner.filter((ring) => {
    if (ring.length < 4) return false;
    const area = sphereArea(ring);
    if (allMarks.some((m) => inRing(m, ring))) return true;
    return area >= MIN_PART_AREA && !(area < SLIVER_AREA && sliverPoints.some((m) => inRing(m, ring)));
  });
  return { holes: holeRings.map(encodeRing).filter((r) => r.length >= 6), holeRings };
}

const shapes = [];
const blank = [];
let nextId = 1;
const outlineCache = new Map();
for (const [key, list] of runs) {
  for (const run of list) {
    const ids = run.ids.sort();
    const cacheKey = ids.join(",");
    const m = run.meta;
    const bands = m.kind === "unreviewed";
    const cacheKey2 = `${bands}|${cacheKey}`;
    const o = outlineCache.get(cacheKey2) ?? outlineCache.set(cacheKey2, outline(ids, { bands })).get(cacheKey2);
    if (!o) continue;
    if (m.kind === "blank" && !m.drawn) {
      blank.push({ from: run.from, to: run.to, rings: o.rings, ...(o.holes && { holes: o.holes }) });
      continue;
    }
    const unnamed = m.kind === "unreviewed" || m.kind === "blank";
    const realm = unnamed ? null : realms[m.name];
    shapes.push({
      id: nextId++,
      name: unnamed ? "" : m.name,
      from: run.from,
      to: run.to,
      // A period has its own article (Estado Novo), the realm's otherwise.
      wikipedia: (realm && periodOf(m.name, run.from)?.wikipedia) ?? realm?.wikipedia ?? null,
      wikidata: realm?.wikidata ?? null,
      area: Math.round(ids.reduce((s, id) => s + pieceArea.get(id), 0)),
      ...(m.partOf && { partOf: m.partOf }),
      ...(m.groups && { groups: m.groups }),
      ...(m.display && { display: m.display }),
      ...(m.regime && { regime: m.regime }),
      // Land held by an Indigenous people rather than a state: drawn with a dashed border.
      ...(!m.kind && realm?.indigenous && { native: true }),
      ...(m.kind && { kind: m.kind }),
      ...(m.land && { land: m.land }),
      ...(m.by && { by: m.by, since: m.since, note: m.note }),
      ...(m.byName && { byName: m.byName }),
      ...(m.with && { with: m.with }),
      ...(m.withName && { withName: m.withName }),
      ...(m.trust && { trust: true }),
      ...(m.occupied && { occupied: true }),
      ...(m.confirmed && { confirmed: m.confirmed }),
      ...(m.rough && { rough: true }),
      ...(m.source && { source: m.source }),
      label: o.label,
      rings: o.rings,
      ...(o.holes && { holes: o.holes }),
    });
  }
}
// Before the first reviewed year, all land is not yet reviewed, drawn by today's country.
const landByOwner = new Map();
for (const [id, s] of state) if (s) (landByOwner.get(s.owner) ?? landByOwner.set(s.owner, []).get(s.owner)).push(id);
for (const ids of landByOwner.values()) {
  const o = outline(ids.sort(), { bands: true });
  if (!o) continue;
  shapes.push({
    id: nextId++,
    name: "",
    from: FIRST_YEAR,
    to: firstReviewed - 1,
    wikipedia: null,
    wikidata: null,
    area: 0,
    kind: "unreviewed",
    label: null,
    rings: o.rings,
  });
}

// ---------------------------------------------------------------- home colours

/**
 * The colour each realm takes on the home globe ("Today's world"), as a
 * position in its palette (TODAY_COLOURS in src/colors.ts, HOME_PALETTE
 * colours long). Worked out once here, so it is the same on every visit
 * whatever years are looked at first. A realm is coloured as a whole: its
 * territories (British Hong Kong is drawn in the colour of the United
 * Kingdom) and the members of a group (French West Africa) count as its own
 * places. Today's realms go first, largest first, then the others; each
 * takes the colour least used by the realms nearest to any of its places in
 * the same years, and, where land changed hands, never the colour of the
 * realm that held the same place just before or just after it if another
 * colour is free.
 */
const HOME_PALETTE = 8;
const homeRealmOf = (s) => s.groups?.[0] ?? s.partOf ?? s.name;
const homeColours = {};
{
  const spots = new Map(); // realm -> [{ at, from, to }]
  const sizes = new Map(); // realm -> largest area in one year
  const yearArea = new Map();
  for (const s of shapes) {
    if (s.kind || !s.name || !s.label) continue;
    const realm = homeRealmOf(s);
    (spots.get(realm) ?? spots.set(realm, []).get(realm)).push({ at: s.label, from: s.from, to: s.to });
    for (let y = s.from; y <= s.to; y += Math.max(1, Math.ceil((s.to - s.from) / 50))) {
      const key = `${realm}|${y}`;
      yearArea.set(key, (yearArea.get(key) ?? 0) + s.area);
      sizes.set(realm, Math.max(sizes.get(realm) ?? 0, yearArea.get(key)));
    }
  }
  const standsToday = (realm) => spots.get(realm).some((p) => p.to >= TODAY);
  const order = [...spots.keys()].sort(
    (a, b) => Number(standsToday(b)) - Number(standsToday(a)) || sizes.get(b) - sizes.get(a) || a.localeCompare(b),
  );
  const distance = ([a, b], [c, d]) => Math.hypot((a - c) * Math.cos((((b + d) / 2) * Math.PI) / 180), b - d);
  // Realms whose colours must differ because they meet on the same land in
  // the same years: two states holding parts of one country (Germany and the
  // Soviet Union in Poland, 1939-41), the rulers of a land held jointly, and
  // a holder and the owner of the land it holds.
  // Each pair is weighed by the years they meet, so that when no colour is
  // free the longest meetings keep theirs apart.
  const clashes = new Map(); // realm -> Map of realm -> years
  const clash = (a, b, years) => {
    if (!a || !b || a === b) return;
    for (const [x, y] of [[a, b], [b, a]]) {
      const m = clashes.get(x) ?? clashes.set(x, new Map()).get(x);
      m.set(y, (m.get(y) ?? 0) + years);
    }
  };
  {
    const held = new Map(); // owner -> [{ holder, from, to }]
    for (const s of shapes) {
      if (s.kind !== "hatch" || !s.by || !s.name) continue;
      const owner = homeRealmOf(s);
      const list = held.get(owner) ?? held.set(owner, []).get(owner);
      for (const holder of [s.by, s.with].filter(Boolean)) {
        clash(holder, owner, s.to - s.from + 1);
        list.push({ holder, from: s.from, to: s.to });
      }
      clash(s.by, s.with, s.to - s.from + 1);
    }
    for (const list of held.values())
      for (let i = 0; i < list.length; i++)
        for (let j = i + 1; j < list.length; j++)
          if (list[i].from <= list[j].to && list[j].from <= list[i].to)
            clash(list[i].holder, list[j].holder, Math.min(list[i].to, list[j].to) - Math.max(list[i].from, list[j].from) + 1);
  }
  // Neighbours whose map names stand too far apart to be told near (China and
  // the Atayal of Taiwan), as realms.json says.
  for (const realm of spots.keys()) for (const other of realms[realm]?.apartFrom ?? []) clash(realm, other, TODAY);
  // For each colour, the years a realm meets realms that have it already.
  const clashing = (realm) => {
    const count = new Array(HOME_PALETTE).fill(0);
    for (const [o, years] of clashes.get(realm) ?? []) if (homeColours[o] !== undefined) count[homeColours[o]] += years;
    return count;
  };
  // The colours least shared with the realms met (none, when one is free).
  const leastMet = (count, among) => among.filter((c) => count[c] === Math.min(...among.map((d) => count[d])));
  const placed = []; // { at, from, to, colour }
  // Places this close (in degrees) are the same land, for the hand-over rule.
  const SAME_PLACE = 1.5;
  for (const realm of order) {
    const score = new Array(HOME_PALETTE).fill(0);
    const handedOver = new Set();
    for (const spot of spots.get(realm)) {
      const near = placed
        .filter((x) => x.from <= spot.to && x.to >= spot.from)
        .map((x) => ({ colour: x.colour, d: distance(spot.at, x.at) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 8);
      near.forEach((n, i) => (score[n.colour] += 8 - i));
      for (const x of placed) {
        const touching = x.to === spot.from - 1 || x.from === spot.to + 1 || (x.from <= spot.to && x.to >= spot.from);
        if (touching && distance(spot.at, x.at) < SAME_PLACE) handedOver.add(x.colour);
      }
    }
    // Meeting on the same land matters most, then the hand-over rule.
    const least = leastMet(clashing(realm), [...Array(HOME_PALETTE).keys()]);
    const free = least.filter((c) => !handedOver.has(c));
    const choices = free.length ? free : least;
    const colour = choices.reduce((best, c) => (score[c] < score[best] ? c : best), choices[0]);
    homeColours[realm] = colour;
    for (const spot of spots.get(realm)) placed.push({ ...spot, colour });
  }
  // A holder with no land of its own (the Chinese Communists, Nationalist
  // Spain) gets a colour too, so its hatching is told apart from other
  // holders'; never the colour of the land it holds, nor of its nearest realms.
  const holders = new Map(); // holder -> { spots, owners }
  for (const s of shapes) {
    if (s.kind !== "hatch" || !s.by || !s.label || homeColours[s.by] !== undefined) continue;
    const h = holders.get(s.by) ?? holders.set(s.by, { spots: [], owners: new Set() }).get(s.by);
    h.spots.push({ at: s.label, from: s.from, to: s.to });
    h.owners.add(homeRealmOf(s));
  }
  for (const [holder, { spots: at, owners }] of [...holders].sort(([a], [b]) => a.localeCompare(b))) {
    const score = new Array(HOME_PALETTE).fill(0);
    for (const spot of at) {
      placed
        .filter((x) => x.from <= spot.to && x.to >= spot.from)
        .map((x) => ({ colour: x.colour, d: distance(spot.at, x.at) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, 8)
        .forEach((n, i) => (score[n.colour] += 8 - i));
    }
    const taken = new Set([...owners].map((o) => homeColours[o]).filter((c) => c !== undefined));
    const free = [...Array(HOME_PALETTE).keys()].filter((c) => !taken.has(c));
    const choices = leastMet(clashing(holder), free.length ? free : [...Array(HOME_PALETTE).keys()]);
    homeColours[holder] = choices.reduce((best, c) => (score[c] < score[best] ? c : best), choices[0]);
    // Neighbouring holders (Manchukuo and Mengjiang) take different colours.
    for (const spot of at) placed.push({ ...spot, colour: homeColours[holder] });
  }
}

// ---------------------------------------------------------------- windows

for (const f of readdirSync(OUT)) if (/^borders-.*\.json$/.test(f)) rmSync(`${OUT}/${f}`);
// Today on its own (every country is drawn), the reviewed years before it, and
// the years before any review (all land not yet reviewed).
const WINDOWS = [
  { from: FIRST_YEAR, to: firstReviewed - 1 },
  { from: firstReviewed, to: TODAY - 1 },
  { from: TODAY, to: TODAY },
];
const windows = [];
for (const w of WINDOWS) {
  const inside = shapes.filter((s) => s.from <= w.to && s.to >= w.from);
  if (!inside.length) continue;
  const full = writeWindow(OUT, w, inside);
  const coarse = writeWindow(OUT, w, coarsen(inside), "coarse");
  windows.push({ ...w, file: full.file, coarse: coarse.file, count: inside.length });
  console.log(`${w.from}..${w.to}: ${inside.length} shapes, ${(full.size / 1e6).toFixed(2)} MB (coarse ${(coarse.size / 1e6).toFixed(2)} MB)`);
}

// Land with no border drawn, in a file of its own: only the pointer needs it,
// to tell land from sea along the real coast.
const blankFile = blank.length ? writeWindow(OUT, { from: firstReviewed, to: TODAY }, blank, "blank").file : null;

const spans = {};
for (const s of shapes) {
  if (s.kind) continue;
  const span = spans[s.name];
  spans[s.name] = span ? [Math.min(span[0], s.from), Math.max(span[1], s.to)] : [s.from, s.to];
}
// Names in French and Spanish of every realm, territory and period drawn.
const names = {};
for (const [name, r] of Object.entries(realms)) {
  names[name] = { fr: r.fr, es: r.es };
  for (const p of r.periods ?? []) if (p.name !== name) names[p.name] = { fr: p.fr ?? p.name, es: p.es ?? p.name };
  for (const p of r.periods ?? []) {
    const shown = countryName(name, Number(p.from.slice(0, 4)));
    if (shown) names[shown.en] = { fr: shown.fr, es: shown.es };
    // The timeline names a country's periods by these alone: Third Republic.
    if (p.detail) names[p.detail] ??= { fr: p.detailFr ?? p.detail, es: p.detailEs ?? p.detail };
    if (p.label) names[p.label] ??= { fr: p.labelFr ?? p.label, es: p.labelEs ?? p.label };
  }
}
// "Azores (Portugal)", in French and Spanish too.
for (const s of shapes) {
  if (!s.display || names[s.display] || !s.partOf) continue;
  // The name shown is the realm's or its period's (Ubangi-Shari-Chad (France)).
  const base = s.display.endsWith(` (${s.partOf})`) ? s.display.slice(0, -s.partOf.length - 3) : s.name;
  const own = base === s.name ? realms[s.name] : names[base];
  const owner = names[s.partOf] ?? {};
  // A name that already says its owner (San Martín (Francia)) is kept as it is.
  const label = (name, of) => (name.endsWith(`(${of})`) ? name : `${name} (${of})`);
  names[s.display] = { fr: label(own?.fr ?? base, owner.fr ?? s.partOf), es: label(own?.es ?? base, owner.es ?? s.partOf) };
}
// Every place of today (a country, or a territory such as Macau) with the
// realms and territories that held its land, oldest first.
// `share` is how much of the place's land the realm ever held (Italy held
// Tende, a sliver of France), so the timeline can leave the slivers out.
const places = {};
const placeArea = {};
for (const [id, s] of state) {
  if (!s) continue;
  const place = s.territory ?? s.owner;
  const spans = places[place] ?? (places[place] = {});
  placeArea[place] = (placeArea[place] ?? 0) + pieceArea.get(id);
  for (const [name, [from, to]] of heldBy.get(id) ?? []) {
    const span = spans[name];
    spans[name] = span ? [Math.min(span[0], from), Math.max(span[1], to), span[2] + pieceArea.get(id)] : [from, to, pieceArea.get(id)];
  }
}
for (const [place, spans] of Object.entries(places)) {
  places[place] = Object.entries(spans)
    .sort((a, b) => a[1][0] - b[1][0] || a[1][1] - b[1][1])
    .map(([name, [from, to, area]]) => ({ name, from, to, share: Math.round((area / placeArea[place]) * 1000) / 1000 }));
}

// Which realm or territory followed which on the same land, from the pieces
// each one held: the timeline links a colony to the country it became, not
// to everything Wikidata says came after it. A realm links to another only
// when the land handed over is a real share of its own: France gets no link
// to Italy for Tende, while Tangier keeps its link to Morocco. A realm's own
// land is its place today (Italy) or else all it held in the rebuilt years.
const MIN_LINK_SHARE = 0.01;
const heldArea = {};
const handovers = new Map();
for (const [id, held] of heldBy) {
  for (const name of new Set([...held].map(([n]) => n))) heldArea[name] = (heldArea[name] ?? 0) + pieceArea.get(id);
  const order = [...held].sort((a, b) => a[1][0] - b[1][0] || a[1][1] - b[1][1]);
  for (let i = 1; i < order.length; i++) {
    const [before] = order[i - 1];
    const [after] = order[i];
    if (before === after) continue;
    const key = JSON.stringify([before, after]);
    handovers.set(key, (handovers.get(key) ?? 0) + pieceArea.get(id));
  }
}
const ownLand = (name) => placeArea[name] ?? heldArea[name];
const lineage = {};
const link = (name, side, other) => {
  const entry = (lineage[name] ??= { before: [], after: [] });
  if (!entry[side].includes(other)) entry[side].push(other);
};
for (const [key, area] of handovers) {
  const [before, after] = JSON.parse(key);
  if (area / ownLand(before) >= MIN_LINK_SHARE) link(before, "after", after);
  if (area / ownLand(after) >= MIN_LINK_SHARE) link(after, "before", before);
}

writeFileSync(
  `${OUT}/index.json`,
  JSON.stringify({
    source: "Natural Earth (public domain), reassigned year by year from the sources each change names",
    credits: [
      {
        realms: "Every border: today's provinces and countries, regrouped by owner for each year",
        title: today.source.title,
        author: "Natural Earth",
        url: today.source.url,
        license: today.source.license,
      },
    ],
    from: FIRST_YEAR,
    to: TODAY,
    reviewedFrom: firstReviewed,
    windows,
    ...(blankFile && { blank: blankFile }),
    realms: spans,
    names,
    notCountries: Object.keys(realms).filter((n) => realms[n].notACountry),
    // Groups of territories (French Indochina), drawn only as their members, with their own links.
    groups: Object.fromEntries(
      [...new Set(Object.values(realms).map((r) => r.group).filter(Boolean))].map((g) => [g, { wikipedia: realms[g]?.wikipedia ?? null, wikidata: realms[g]?.wikidata ?? null }]),
    ),
    places,
    lineage,
    homeColours,
  }),
);
console.log(`${shapes.length} shapes in ${windows.length} windows`);
