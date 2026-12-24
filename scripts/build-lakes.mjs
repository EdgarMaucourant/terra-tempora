// Builds the lakes drawn over the realms, on the globe and the flat map.
// Input:  Natural Earth 1:10m lakes and historic lakes (public domain),
//         downloaded into data-raw/ on the first run; borders/lakes.json,
//         the years each lake is shown; borders/lakes.geojson, outlines of
//         the shrinking Aral Sea and of the Zuiderzee as its polders were
//         drained; borders/lake-names.json, their names in English, French
//         and Spanish.
// Output: public/data/lakes.json, { lakes: [{ name, fr?, es?, from?, to?, made?, kind?, rings, holes? }] },
//         rings as in the border windows (0.01° steps, delta-encoded).
//
// The borders are not touched: states own their share of a lake.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { simplify } from "./border-files.mjs";

const SOURCE = "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/";
const OUT = "public/data/lakes.json";
// Douglas-Peucker tolerance, in 0.01° steps: about 2 km.
const TOLERANCE = 2;
// Islands and separate pools smaller than this (km²) are left out.
const MIN_PART_AREA = 40;

async function load(name) {
  const path = `data-raw/${name}.geojson`;
  if (!existsSync(path)) {
    const response = await fetch(`${SOURCE}${name}.geojson`);
    if (!response.ok) throw new Error(`Could not download ${name} (${response.status})`);
    mkdirSync("data-raw", { recursive: true });
    writeFileSync(path, Buffer.from(await response.arrayBuffer()));
  }
  return JSON.parse(readFileSync(path, "utf8")).features;
}

const RAD = Math.PI / 180;
/** Area of a closed ring in km², on the sphere. */
function ringArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    sum += (ring[i + 1][0] - ring[i][0]) * RAD * (Math.sin(ring[i][1] * RAD) + Math.sin(ring[i + 1][1] * RAD));
  }
  return (Math.abs(sum) / 2) * 6371 * 6371;
}
const polygonsOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
const areaOf = (g) => polygonsOf(g).reduce((s, [outer, ...holes]) => s + ringArea(outer) - holes.reduce((t, h) => t + ringArea(h), 0), 0);

/** A closed ring, simplified in two halves and delta-encoded; null when nothing is left of it. */
function encode(ring) {
  const points = ring.slice(0, -1).map((p) => p.map((v) => Math.round(v * 100)));
  const half = points.length >> 1;
  const simple = [...simplify(points.slice(0, half + 1), TOLERANCE).slice(0, -1), ...simplify([...points.slice(half), points[0]], TOLERANCE).slice(0, -1)];
  const kept = simple.filter(([x, y], i) => i === 0 || x !== simple[i - 1][0] || y !== simple[i - 1][1]);
  if (kept.length < 3) return null;
  return kept.flatMap(([x, y], i) => (i === 0 ? [x, y] : [x - kept[i - 1][0], y - kept[i - 1][1]]));
}

function outline(geometry) {
  const parts = polygonsOf(geometry)
    .filter(([outer], _, all) => all.length === 1 || ringArea(outer) >= MIN_PART_AREA)
    .map(([outer, ...holes]) => ({ ring: encode(outer), holes: holes.filter((h) => ringArea(h) >= MIN_PART_AREA).map(encode).filter(Boolean) }))
    .filter((p) => p.ring);
  return { rings: parts.map((p) => p.ring), ...(parts.some((p) => p.holes.length) && { holes: parts.map((p) => p.holes) }) };
}

const config = JSON.parse(readFileSync("borders/lakes.json", "utf8"));
const traced = JSON.parse(readFileSync("borders/lakes.geojson", "utf8")).features;
const [today, historic] = await Promise.all([load("ne_10m_lakes"), load("ne_10m_lakes_historic")]);

const names = JSON.parse(readFileSync("borders/lake-names.json", "utf8"));
const named = new Set();
const nameless = [];
/** A lake's name in English, with the French and Spanish ones where they differ, and `kind` for a lagoon. */
function nameOf(key) {
  named.add(key);
  if (names.unnamed.includes(key)) return { name: "" };
  const found = names.names[key];
  if (!found) {
    nameless.push(key);
    return { name: "" };
  }
  const [name, fr, es] = found;
  return { name, ...(fr !== name && { fr }), ...(es !== name && { es }), ...(names.lagoons.includes(key) && { kind: "lagoon" }) };
}

// A lake goes by its Natural Earth name, or its ne_id when it has none.
const keyOf = (f) => f.properties.name || String(f.properties.ne_id);
const used = new Set();
const years = new Map(config.years.map((y) => [y.lake, y]));
const lakes = [];
const undated = [];
for (const f of today) {
  const key = keyOf(f);
  if (areaOf(f.geometry) < config.smallest) continue;
  if (key in config.leftOut) {
    used.add(key);
    continue;
  }
  const dated = years.get(key);
  let from = dated?.from;
  if (dated) used.add(key);
  else if (config.natural.includes(key)) used.add(key);
  else if (f.properties.featurecla === "Reservoir") {
    from = f.properties.year > 0 ? f.properties.year : undefined;
    if (!from) undated.push(key);
  }
  // Only artificial lakes have a first year here: `made` is when, whatever the outline drawn starts in.
  lakes.push({ ...nameOf(key), ...(from && { from, made: dated?.made ?? from }), ...(dated?.to && { to: dated.to }), ...outline(f.geometry) });
}
for (const o of config.outlines) {
  const [set, name] = o.of.includes(":") ? o.of.split(":") : ["traced", o.of];
  const from = { today, historic, traced }[set];
  const f = from.find((x) => (set === "traced" ? x.properties.id : x.properties.name) === name);
  if (!f) throw new Error(`borders/lakes.json: no outline ${o.of}`);
  lakes.push({ ...nameOf(o.name), ...(o.from && { from: o.from }), ...(o.to && { to: o.to }), ...(o.made && { made: o.made }), ...(o.sea && { kind: "sea" }), ...outline(f.geometry) });
}
const unknown = [...years.keys(), ...config.natural, ...Object.keys(config.leftOut)].filter((k) => !used.has(k));
if (unknown.length) throw new Error(`borders/lakes.json: no lake of that size named ${unknown.join(", ")}`);
const unusedNames = [...Object.keys(names.names), ...names.unnamed].filter((k) => !named.has(k));
if (nameless.length) throw new Error(`borders/lake-names.json: no name for ${nameless.join(", ")}`);
if (unusedNames.length) throw new Error(`borders/lake-names.json: no lake drawn is called ${unusedNames.join(", ")}`);
if (undated.length) throw new Error(`borders/lakes.json: reservoirs without a year: ${undated.join(", ")}`);

const json = JSON.stringify({ lakes });
writeFileSync(OUT, json);
console.log(`${lakes.length} lakes, ${lakes.filter((l) => l.from || l.to).length} dated, ${(json.length / 1e6).toFixed(2)} MB`);
