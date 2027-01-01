// Reads and writes the border window files (public/data/borders-*.json).
// A realm is redrawn as a new shape each time any of its borders moves, so most
// rings repeat from shape to shape: a window file lists each distinct ring once
// and each shape points at its rings by position. The file name carries a hash
// of its content, so browsers can keep a window for good (see public/_headers).
// Each window also comes coarse, for the globe seen from afar (coarsen below).
// Where each border comes from sits in a file beside the window, shared by its
// two levels: only the tooltip and the panel need it, so the page downloads it
// when one of them first asks.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

// Douglas-Peucker tolerance of the coarse windows, in 0.01° steps: 0.2°, about
// 22 km, a pixel or less on the whole globe.
const COARSE_TOLERANCE = 20;

/** Writes a file named after its window, its level (when given) and its content; returns its name and size. */
function writeHashed(dir, w, level, content) {
  const json = JSON.stringify(content);
  const hash = createHash("sha256").update(json).digest("hex").slice(0, 10);
  const file = `borders-${w.from}-${w.to}.${level ? `${level}.` : ""}${hash}.json`;
  writeFileSync(`${dir}/${file}`, json);
  return { file, size: json.length };
}

/**
 * Writes the distinct sources of a window's shapes as a list; returns the file
 * name and the shapes, each naming its source by position in that list.
 */
export function writeSources(dir, w, shapes) {
  const sources = [];
  const seen = new Map();
  const pointing = shapes.map((s) => {
    if (!s.source) return s;
    const key = JSON.stringify(s.source);
    if (!seen.has(key)) seen.set(key, sources.push(s.source) - 1);
    return { ...s, source: seen.get(key) };
  });
  return { ...writeHashed(dir, w, "sources", sources), shapes: pointing };
}

/** Writes one window's shapes, at a level (when given); returns the file name and size. */
export function writeWindow(dir, w, shapes, level = "") {
  const rings = [];
  const seen = new Map();
  const at = (ring) => {
    const key = ring.join(",");
    if (!seen.has(key)) seen.set(key, rings.push(ring) - 1);
    return seen.get(key);
  };
  // Holes, when a shape has any, are listed per ring: holes[i] are ring i's.
  const list = shapes.map((s) => ({
    ...s,
    rings: s.rings.map(at),
    ...(s.holes && { holes: s.holes.map((hs) => hs.map(at)) }),
  }));
  return writeHashed(dir, w, level, { rings, shapes: list });
}

/** The shapes of a window of the index, each with its source and its own rings (delta-encoded, as in toShape). */
function readWindow(dir, w) {
  const read = (file) => JSON.parse(readFileSync(`${dir}/${file}`, "utf8"));
  const { rings, shapes } = read(w.file);
  const sources = read(w.sources);
  return shapes.map((s) => ({
    ...s,
    ...(s.source !== undefined && { source: sources[s.source] }),
    rings: s.rings.map((i) => rings[i]),
    ...(s.holes && { holes: s.holes.map((hs) => hs.map((i) => rings[i])) }),
  }));
}

/**
 * Every shape of the index's windows once (a shape can sit in several), in the
 * order they were built, those new in the last year after the others: of a
 * realm's equal extents the civilization list shows the first.
 */
export function readShapes(dir, index) {
  const shapes = new Map();
  for (const w of index.windows) for (const s of readWindow(dir, w)) if (!shapes.has(s.id)) shapes.set(s.id, s);
  const isNew = (s) => Number(s.from >= index.to);
  return [...shapes.values()].sort((a, b) => isNew(a) - isNew(b) || a.id - b.id);
}

/**
 * The same shapes with simpler rings. A ring that would fall below three
 * points keeps its detail: it is small, and would otherwise vanish.
 */
export function coarsen(shapes) {
  const memo = new Map();
  const coarse = (ring) => {
    const key = ring.join(",");
    if (!memo.has(key)) {
      const simple = encode(simplify(decode(ring), COARSE_TOLERANCE));
      memo.set(key, simple.length >= 6 ? simple : ring);
    }
    return memo.get(key);
  };
  return shapes.map((s) => ({ ...s, rings: s.rings.map(coarse), ...(s.holes && { holes: s.holes.map((hs) => hs.map(coarse)) }) }));
}

function decode(ring) {
  const points = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < ring.length; i += 2) points.push([(x += ring[i]), (y += ring[i + 1])]);
  return points;
}

function encode(points) {
  return points.flatMap(([x, y], i) => (i === 0 ? [x, y] : [x - points[i - 1][0], y - points[i - 1][1]]));
}

// Douglas-Peucker: the points that stay within `tolerance` of the line, first and last kept.
export function simplify(points, tolerance) {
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
