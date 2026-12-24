// Gives each realm its colour on the home globe ("Today's world"), as a
// position in src/home-palette.json. Worked out once by the build, so it is
// the same on every visit whatever years are looked at first.
//
// A realm is coloured as a whole: its territories (British Hong Kong is drawn
// in the colour of the United Kingdom) and the members of a group (French West
// Africa) count as its own land. Every two realms that could be mixed up get a
// weight, from the borders really drawn; then each realm takes the colour that
// costs least among the realms it is weighed against, a colour that only looks
// close costing less than the very same one.
import { readFileSync } from "node:fs";

const PALETTE = JSON.parse(readFileSync(new URL("../src/home-palette.json", import.meta.url), "utf8"));

// What two realms weigh against each other. A year they share adds to it, so
// when no colour is free the longest neighbours are kept apart.
const TOLD_APART = 1000; // realms.json says so (apartFrom)
const BORDER = 400; // they share a border
const SAME_LAND = 200; // one holds the other's land, or both hold parts of one country
const HANDED_OVER = 30; // the same place went from one to the other
const HELD_BORDER = 20; // one holds land by hatching beside the other
const NEARBY = 5; // a strait or a small country lies between them
// The size of the squares nearby land is looked for in, in degrees.
const SQUARE = 2;
// Names this close (in degrees) are on the same land, for the hand-over rule.
const SAME_PLACE = 1.5;

const homeRealmOf = (s) => s.groups?.[0] ?? s.partOf ?? s.name;

// ---------------------------------------------------------------- how alike two colours look

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const over = (colour, ground, alpha) => colour.map((v, i) => v * alpha + ground[i] * (1 - alpha));

/** A colour in OKLab, where distances follow what the eye sees. */
function oklab(colour) {
  const [r, g, b] = colour.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0815 * b);
  const m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b);
  const s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
  return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
}

// The land under the fills: the flat map's, and the globe's green lowlands.
const GROUNDS = [
  { ground: rgb("#2e3b33"), alpha: 0.55 },
  { ground: [120, 140, 90], alpha: 0.5 },
];
// Fills further apart than this (OKLab, times 100) are told apart at a glance.
const CLEAR = 8;

/** How alike two colours of the palette look once drawn: 1 for the same colour, 0 when told apart at a glance. */
const ALIKE = PALETTE.map((a) =>
  PALETTE.map((b) => {
    const gap = Math.min(
      ...GROUNDS.map(({ ground, alpha }) => {
        const [x, y] = [a, b].map((c) => oklab(over(rgb(c), ground, alpha)));
        return 100 * Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
      }),
    );
    return Math.max(0, 1 - gap / CLEAR);
  }),
);

// ---------------------------------------------------------------- which realms could be mixed up

/** The points of a ring stored as delta-encoded integers of 0.01°. */
function pointsOf(ring) {
  const out = [];
  let [x, y] = [0, 0];
  for (let i = 0; i < ring.length; i += 2) out.push([(x += ring[i]), (y += ring[i + 1])]);
  return out;
}

const yearsShared = (a, b) => Math.min(a.to, b.to) - Math.max(a.from, b.from) + 1;

/** Calls `meet` once for each two shapes found together under one key. */
function eachMeeting(byKey, meet) {
  const met = new Set();
  for (const set of byKey.values()) {
    const list = [...set];
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = list[i].id < list[j].id ? [list[i], list[j]] : [list[j], list[i]];
        const key = a.id * 1e6 + b.id;
        if (met.has(key)) continue;
        met.add(key);
        meet(a, b);
      }
  }
}

/** The weight of every two realms: realm -> Map of realm -> weight. */
function weigh(shapes, realms) {
  const weights = new Map();
  const add = (a, b, weight) => {
    if (!a || !b || a === b) return;
    for (const [x, y] of [[a, b], [b, a]]) {
      const m = weights.get(x) ?? weights.set(x, new Map()).get(x);
      m.set(y, (m.get(y) ?? 0) + weight);
    }
  };

  const drawn = shapes.filter((s) => s.name && (!s.kind || (s.kind === "hatch" && s.by)));
  const seenAs = (s) => (s.kind ? s.by : homeRealmOf(s));
  const lines = new Map(); // a stretch of border -> the shapes on it
  const squares = new Map(); // a square of the map -> the shapes in or next to it
  const put = (map, key, s) => (map.get(key) ?? map.set(key, new Set()).get(key)).add(s);
  const across = 360 / SQUARE;
  for (const s of drawn) {
    const covered = new Set();
    for (const ring of [...s.rings, ...(s.holes ?? []).flat()]) {
      const points = pointsOf(ring);
      points.forEach(([x, y], i) => {
        const [u, v] = points[(i + 1) % points.length];
        if (x !== u || y !== v) put(lines, x < u || (x === u && y < v) ? `${x},${y},${u},${v}` : `${u},${v},${x},${y}`, s);
        // Each shape is put in a 2 by 2 block, so shapes in touching squares meet in one.
        const [col, row] = [Math.floor(x / 100 / SQUARE), Math.floor(y / 100 / SQUARE)];
        covered.add(col * 1000 + row);
      });
    }
    for (const square of covered) {
      const row = ((square % 1000) + 1500) % 1000 - 500;
      const col = (square - row) / 1000;
      for (const c of [col, col + 1]) for (const r of [row, row + 1]) put(squares, ((c + across) % across) * 1000 + r, s);
    }
  }
  // A border drawn again as other land changes is one border: the years of
  // each two realms add up, and the weight of the border itself counts once.
  const pairs = (byKey, wanted, base, perYear) => {
    const years = new Map();
    eachMeeting(byKey, (a, b) => {
      const n = yearsShared(a, b);
      const [x, y] = [seenAs(a), seenAs(b)].sort();
      if (n <= 0 || x === y || !wanted(a, b)) return;
      const key = `${x}|${y}`;
      years.set(key, (years.get(key) ?? 0) + n);
    });
    for (const [key, n] of years) add(...key.split("|"), base + perYear * Math.min(n, 211));
  };
  const plain = (a, b) => !a.kind && !b.kind;
  pairs(lines, plain, BORDER, 1);
  pairs(lines, (a, b) => !plain(a, b), HELD_BORDER, 0.2);
  pairs(squares, plain, NEARBY, 0.05);

  // Land held by another state than its owner: holder and owner, the rulers of
  // a land held jointly, and two holders of parts of one country in the same
  // years (Germany and the Soviet Union in Poland, 1939-41).
  const held = new Map(); // owner -> [{ holder, from, to }]
  for (const s of shapes) {
    if (s.kind !== "hatch" || !s.by || !s.name) continue;
    const owner = homeRealmOf(s);
    const list = held.get(owner) ?? held.set(owner, []).get(owner);
    const years = s.to - s.from + 1;
    for (const holder of [s.by, s.with].filter(Boolean)) {
      add(holder, owner, SAME_LAND + years);
      list.push({ holder, from: s.from, to: s.to });
    }
    add(s.by, s.with, SAME_LAND + years);
  }
  for (const list of held.values())
    list.forEach((a, i) => list.slice(i + 1).forEach((b) => yearsShared(a, b) > 0 && add(a.holder, b.holder, SAME_LAND + yearsShared(a, b))));

  // Land that changed hands takes another colour, so the change is seen.
  const named = shapes.filter((s) => !s.kind && s.name && s.label);
  const starting = new Map(); // year -> the shapes that start in it
  for (const s of named) (starting.get(s.from) ?? starting.set(s.from, []).get(s.from)).push(s);
  const handed = new Set();
  for (const a of named)
    for (const b of starting.get(a.to + 1) ?? []) {
      const [x, y] = [homeRealmOf(a), homeRealmOf(b)].sort();
      if (x === y || handed.has(`${x}|${y}`)) continue;
      const lat = ((a.label[1] + b.label[1]) / 2) * (Math.PI / 180);
      if (Math.hypot((a.label[0] - b.label[0]) * Math.cos(lat), a.label[1] - b.label[1]) >= SAME_PLACE) continue;
      handed.add(`${x}|${y}`);
      add(x, y, HANDED_OVER);
    }

  for (const realm of new Set(drawn.map(seenAs))) for (const other of realms[realm]?.apartFrom ?? []) add(realm, other, TOLD_APART);
  return weights;
}

// ---------------------------------------------------------------- the colours

/** The colour of every realm drawn, as realm -> position in the palette. */
export function homeColoursOf(shapes, realms, today) {
  const sizes = new Map(); // realm -> largest area drawn in one shape
  const standsToday = new Set();
  for (const s of shapes) {
    if (!s.name || (s.kind && !(s.kind === "hatch" && s.by))) continue;
    const realm = s.kind ? s.by : homeRealmOf(s);
    sizes.set(realm, Math.max(sizes.get(realm) ?? 0, s.kind ? 0 : s.area));
    if (!s.kind && s.to >= today) standsToday.add(realm);
  }
  // Today's realms first, largest first, then the others.
  const order = [...sizes.keys()].sort(
    (a, b) => Number(standsToday.has(b)) - Number(standsToday.has(a)) || sizes.get(b) - sizes.get(a) || (a < b ? -1 : 1),
  );
  const weights = weigh(shapes, realms);
  const colours = {};
  // How much each colour is used, by the side of the land it covers, so no
  // colour gathers all the large countries or most of the small ones.
  const side = (realm) => Math.sqrt(sizes.get(realm)) + 100;
  const used = PALETTE.map(() => 0);
  const costs = (realm) => {
    const cost = PALETTE.map(() => 0);
    for (const [other, weight] of weights.get(realm) ?? []) {
      const theirs = colours[other];
      if (theirs !== undefined) for (let c = 0; c < cost.length; c++) cost[c] += weight * ALIKE[c][theirs];
    }
    return cost;
  };
  const set = (realm, colour) => {
    if (colours[realm] !== undefined) used[colours[realm]] -= side(realm);
    used[(colours[realm] = colour)] += side(realm);
  };
  /** Gives a realm its best colour, the one it has if no other is better; says whether it changed. */
  const settle = (realm) => {
    const cost = costs(realm);
    const least = Math.min(...cost);
    const now = colours[realm];
    if (now !== undefined && cost[now] <= least + 1) return false;
    // Among colours about as good, the one used least so far.
    set(realm, cost.map((_, c) => c).filter((c) => cost[c] <= least + 1).reduce((a, b) => (used[b] < used[a] ? b : a)));
    return true;
  };
  for (const realm of order) settle(realm);
  // Each realm then looks again, now that all its neighbours have a colour.
  // The first keeps its own: across that much land a strong colour shouts.
  const others = order.slice(1);
  for (let round = 0; round < 30; round++) if (!others.map(settle).some(Boolean)) break;
  // Neighbours still alike: one takes another colour and those it then
  // clashes with move out of its way, when that leaves fewer alike in all.
  const total = () => order.reduce((sum, realm) => sum + costs(realm)[colours[realm]], 0);
  for (const realm of others) {
    if (costs(realm)[colours[realm]] < BORDER) continue;
    let before = total();
    for (let c = 0; c < PALETTE.length; c++) {
      if (c === colours[realm]) continue;
      const kept = { ...colours };
      set(realm, c);
      for (let round = 0; round < 3; round++) for (const other of weights.get(realm).keys()) if (other !== order[0]) settle(other);
      const after = total();
      if (after < before) before = after;
      else for (const [r, colour] of Object.entries(kept)) set(r, colour);
    }
  }
  return colours;
}
