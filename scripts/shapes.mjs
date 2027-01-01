// Reads every shape of the border files in public/data at once, for the
// scripts that look at the whole map: the audit (audit.mjs), the place lookup
// (who.mjs) and the truth points of check-data.mjs.
import { readFileSync } from "node:fs";
import { readShapes } from "./border-files.mjs";
import { decodeRing } from "./grid.mjs";

/** Every shape once, with its rings decoded to [lon, lat]. */
export function loadShapes(dir = "public/data") {
  const index = JSON.parse(readFileSync(`${dir}/index.json`, "utf8"));
  const shapes = readShapes(dir, index).map((s) => ({ ...s, rings: s.rings.map(decodeRing), holes: s.holes?.map((hs) => hs.map(decodeRing)) }));
  return { index, shapes: shapes.sort((a, b) => a.from - b.from || a.id - b.id) };
}

function insideRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < xi + ((y - yi) / (yj - yi)) * (xj - xi)) inside = !inside;
  }
  return inside;
}

// Boxes [west, south, east, north] of each ring and of each shape, so a point
// far from one is told at once.
const boxes = new WeakMap();
function boxOf(key, points) {
  let box = boxes.get(key);
  if (!box) {
    box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of points()) {
      if (x < box[0]) box[0] = x;
      if (y < box[1]) box[1] = y;
      if (x > box[2]) box[2] = x;
      if (y > box[3]) box[3] = y;
    }
    boxes.set(key, box);
  }
  return box;
}
const inBox = ([x, y], box) => x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];

/** Whether a [lon, lat] point lies in a shape: in one of its rings, not in that ring's holes. */
export function shapeHas(shape, point) {
  if (!inBox(point, boxOf(shape, () => shape.rings.flat()))) return false;
  return shape.rings.some(
    (ring, i) => inBox(point, boxOf(ring, () => ring)) && insideRing(point, ring) && !shape.holes?.[i]?.some((hole) => insideRing(point, hole)),
  );
}

/** Of the shapes at a point, the names of the realms drawn there in a year, smallest first (the one on top). */
export function realmsIn(here, year) {
  return here
    .filter((s) => !s.kind && s.from <= year && year <= s.to)
    .sort((a, b) => a.area - b.area)
    // A territory (the Azores) is drawn as itself and as its state's land.
    .flatMap((s) => (s.partOf ? [s.name, s.partOf] : [s.name]));
}

/** Of the shapes at a point, the states drawn as holding it in a year (hatched over its owner). */
export function holdersIn(here, year) {
  return here.filter((s) => s.kind === "hatch" && s.from <= year && year <= s.to).map((s) => s.by);
}

/** Of the shapes at a point, whether one draws it as not yet reviewed in a year. */
export function unreviewedIn(here, year) {
  return here.some((s) => s.kind === "unreviewed" && s.from <= year && year <= s.to);
}

// The same three at a point, from every shape.
const at = (shapes, point) => shapes.filter((s) => shapeHas(s, point));
export const realmsAt = (shapes, point, year) => realmsIn(at(shapes, point), year);
export const holdersAt = (shapes, point, year) => holdersIn(at(shapes, point), year);
export const unreviewedAt = (shapes, point, year) => unreviewedIn(at(shapes, point), year);
