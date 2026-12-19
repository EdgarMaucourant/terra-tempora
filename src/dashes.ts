// The dashed border of land held by an Indigenous people, cut on the ground
// rather than on the screen, so the dashes stay put while the globe turns or
// the map pans, and two lands sharing a border dash it in the same places.

/** The size in degrees of the grid that cuts a border into dashes, near and from afar. */
export const NATIVE_DASH = 0.3;
export const NATIVE_DASH_COARSE = 0.8;

/**
 * A pass through a cell that winds this many times longer than the straight
 * line across it is wiggly (a coast of fjords and islands): it is drawn whole.
 */
const WIGGLY = 1.3;

/**
 * The dashes of a ring, as open lines. The ring is cut where it crosses a
 * grid of `size` degrees (rows a little taller than columns, so no line runs
 * along both at once) and kept in every other cell. Where it winds a long
 * way inside one cell, as a coast of fjords and islands does, it is kept
 * whole there, so a complex border has fewer dashes rather than a scatter.
 */
export function dashRuns(ring: number[], size: number): number[][] {
  const rowSize = size * 1.618;
  const n = ring.length / 2;
  // The ring cut at the grid lines: each piece with its cell and length.
  const pieces: { x0: number; y0: number; x1: number; y1: number; cell: string; even: boolean; length: number }[] = [];
  const distance = (x0: number, y0: number, x1: number, y1: number) => Math.hypot((x1 - x0) * Math.cos((((y0 + y1) / 2) * Math.PI) / 180), y1 - y0);
  for (let i = 0; i < n; i++) {
    const ax = ring[2 * i], ay = ring[2 * i + 1];
    const j = (i + 1) % n;
    const bx = ring[2 * j], by = ring[2 * j + 1];
    const cuts = [0, 1];
    for (const [a, b, step] of [[ax, bx, size], [ay, by, rowSize]] as const) {
      if (a === b) continue;
      const lo = Math.min(a, b), hi = Math.max(a, b);
      for (let k = Math.ceil(lo / step) * step; k < hi; k += step) cuts.push((k - a) / (b - a));
    }
    cuts.sort((p, q) => p - q);
    for (let c = 0; c + 1 < cuts.length; c++) {
      const t0 = cuts[c], t1 = cuts[c + 1];
      if (t1 - t0 < 1e-9) continue;
      const x0 = ax + (bx - ax) * t0, y0 = ay + (by - ay) * t0;
      const x1 = ax + (bx - ax) * t1, y1 = ay + (by - ay) * t1;
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      const col = Math.floor(mx / size), row = Math.floor(my / rowSize);
      pieces.push({ x0, y0, x1, y1, cell: `${col},${row}`, even: (col + row) % 2 === 0, length: distance(x0, y0, x1, y1) });
    }
  }
  // Each pass through a cell is kept when its cell is an even one, or when
  // it winds far more than the straight line between where it comes in and
  // where it goes out.
  const keep = new Array<boolean>(pieces.length);
  for (let start = 0; start < pieces.length; ) {
    let end = start;
    let length = 0;
    while (end < pieces.length && pieces[end].cell === pieces[start].cell) length += pieces[end++].length;
    const first = pieces[start], last = pieces[end - 1];
    const kept = first.even || length > WIGGLY * distance(first.x0, first.y0, last.x1, last.y1) + size * 0.05;
    for (let k = start; k < end; k++) keep[k] = kept;
    start = end;
  }
  const runs: number[][] = [];
  let run: number[] | null = null;
  pieces.forEach((p, k) => {
    if (!keep[k]) return void (run = null);
    if (!run) runs.push((run = [p.x0, p.y0]));
    run.push(p.x1, p.y1);
  });
  // A dash running over the ring's first point joins the one it started.
  if (runs.length > 1 && run && keep[0] && keep[pieces.length - 1]) {
    runs[0] = [...(run as number[]), ...runs[0].slice(2)];
    runs.pop();
  }
  return runs;
}
