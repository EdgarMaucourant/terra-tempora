// The geometry the border build works with: areas, rings as the files store
// them, and points in rings. Rings are closed lists of [longitude, latitude].
import polygonClipping from "polygon-clipping";
import polylabel from "polylabel";

const R = 6371;
export const RAD = Math.PI / 180;
/** Area of a closed ring in km², on the sphere. */
export function sphereArea(ring) {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    sum += (x2 - x1) * RAD * (Math.sin(y1 * RAD) + Math.sin(y2 * RAD));
  }
  return (Math.abs(sum) / 2) * R * R;
}

/** The polygons of a GeoJSON geometry, one or several. */
export const polygonsOf = (g) => (g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : []);

/** Rings stored as integers of 0.01°, delta-encoded: [x0, y0, dx1, dy1, …]. */
export function encodeRing(ring) {
  const pts = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const x = Math.round(ring[i][0] * 100);
    const y = Math.round(ring[i][1] * 100);
    const last = pts[pts.length - 1];
    if (last && last[0] === x && last[1] === y) continue;
    pts.push([x, y]);
  }
  const out = [];
  withoutSlitsAnywhere(pts).forEach(([x, y], i, a) => out.push(i === 0 ? x : x - a[i - 1][0], i === 0 ? y : y - a[i - 1][1]));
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

/** The same for a slit the ring starts in, which only shows from another start. */
function withoutSlitsAnywhere(pts) {
  const once = withoutSlits(pts);
  const half = once.length >> 1;
  const turned = withoutSlits([...once.slice(half), ...once.slice(0, half)]);
  return turned.length < once.length ? turned : once;
}

/** Where a shape's name goes: the point farthest from its edges, off its holes. */
export function labelPoint(ring, holes = []) {
  return polylabel([ring, ...holes], 0.05).map((v) => Math.round(v * 100) / 100);
}

/**
 * Polygons wound as Natural Earth winds them (outer rings clockwise), which
 * the merging of pieces relies on; polygon-clipping winds them the other way.
 */
export function orient(polygons) {
  const signed = (ring) => {
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) sum += (ring[i + 1][0] - ring[i][0]) * (ring[i + 1][1] + ring[i][1]);
    return sum;
  };
  return polygons.map((poly) => poly.map((ring, i) => ((signed(ring) > 0) === (i === 0) ? ring : [...ring].reverse())));
}

/**
 * Rings wider than BAND degrees of longitude cut into bands that wide: the
 * globe fills a very wide ring (Russia) unevenly. Only for land drawn without
 * borders, as the cuts would show as lines.
 */
const BAND = 30;
export function banded(ring) {
  const xs = ring.map((p) => p[0]);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  if (x1 - x0 <= BAND) return [ring];
  const out = [];
  for (let x = Math.floor(x0 / BAND) * BAND; x < x1; x += BAND) {
    /** @type {[number, number][][]} */
    const box = [[[x, -90], [x + BAND, -90], [x + BAND, 90], [x, 90], [x, -90]]];
    for (const poly of polygonClipping.intersection([ring], box)) out.push(poly[0]);
  }
  return out;
}

/** Whether a point lies in a ring. */
export function inRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < xi + ((y - yi) / (yj - yi)) * (xj - xi)) inside = !inside;
  }
  return inside;
}
