// The colours of the realms on the home globe. They are given out as the
// timeline reaches each realm, and kept, so a country keeps its colour while
// the playhead moves.
import { TODAY_COLOURS } from "./colors";
import type { Polity } from "./data";

/** The realm a shape is coloured as on the home globe: its largest group, or itself. */
export const realmOf = (p: Polity) => p.groups?.[0] ?? p.partOf ?? p.name;

export class HomeColours {
  /** By main name. */
  private byRealm = new Map<string, string>();
  private placed: { at: [number, number]; from: number; to: number; colour: string }[] = [];
  /** The same colours by full realm name, as handed to the layers. */
  readonly shown = new Map<string, string>();

  /** `fixed`: the colours the build gave, as positions in TODAY_COLOURS. */
  constructor(private fixed: Record<string, number> = {}) {}

  /** Colours the realms of these shapes that have none yet, neighbours apart where it can. */
  give(shapes: Polity[]): boolean {
    // Members of a group (the Kingdom of Spain in the Spanish Empire) take the
    // group's colour. A realm's seat is where its own name is written, or a
    // member's for a group without a realm of its name.
    const seats = new Map<string, [number, number]>();
    const named = new Set<string>();
    // A realm's size is its largest snapshot, with its group's members.
    const snapshots = new Map<string, number>();
    const areas = new Map<string, number>();
    const spans = new Map<string, [number, number]>();
    for (const p of shapes) {
      const name = realmOf(p);
      if (p.kind || this.byRealm.has(name)) continue;
      const key = `${name}|${p.from}`;
      const area = (snapshots.get(key) ?? 0) + p.area;
      snapshots.set(key, area);
      areas.set(name, Math.max(areas.get(name) ?? 0, area));
      const span = spans.get(name);
      spans.set(name, span ? [Math.min(span[0], p.from), Math.max(span[1], p.to)] : [p.from, p.to]);
      if (p.label && !named.has(name) && (p.name === name || !seats.has(name))) {
        seats.set(name, p.label);
        if (p.name === name) named.add(name);
      }
    }
    if (!areas.size) return false;
    const palette = TODAY_COLOURS;
    const distance = ([a, b]: [number, number], [c, d]: [number, number]) =>
      Math.hypot((a - c) * Math.cos((((b + d) / 2) * Math.PI) / 180), b - d);
    // Largest first; each takes the colour its nearest coloured neighbours of
    // the same years use least.
    for (const name of [...areas.keys()].sort((a, b) => areas.get(b)! - areas.get(a)!)) {
      const at = seats.get(name);
      const [from, to] = spans.get(name)!;
      // The build gives every rebuilt realm its colour, the same on every visit.
      const fixed = this.fixed[name];
      let colour = palette[(fixed ?? this.byRealm.size) % palette.length];
      if (fixed !== undefined) {
        if (at) this.placed.push({ at, from, to, colour });
      } else if (at) {
        const near = this.placed
          .filter((x) => x.from <= to && x.to >= from)
          .map((x) => ({ colour: x.colour, d: distance(at, x.at) }))
          .sort((a, b) => a.d - b.d)
          .slice(0, 8);
        const score = (c: string) => near.reduce((sum, n, i) => sum + (n.colour === c ? 8 - i : 0), 0);
        colour = palette.reduce((best, c) => (score(c) < score(best) ? c : best), palette[0]);
        this.placed.push({ at, from, to, colour });
      }
      this.byRealm.set(name, colour);
    }
    return true;
  }

  /** Adds the colours of the realms and holders among these shapes to `shown`. */
  show(shapes: Polity[]) {
    for (const p of shapes) {
      // A holder with no land of its own in these years (the Chinese Communists,
      // Egypt under the Ottomans) has its colour from the build, so its hatching
      // stands apart from other holders'.
      for (const holder of p.kind === "hatch" ? [p.by, p.with] : []) {
        const fixed = holder ? this.fixed[holder] : undefined;
        if (holder && fixed !== undefined && !this.byRealm.has(holder) && !this.shown.has(holder))
          this.shown.set(holder, TODAY_COLOURS[fixed % TODAY_COLOURS.length]);
      }
      if (p.kind) continue;
      const colour = this.byRealm.get(realmOf(p));
      if (colour) this.shown.set(realmOf(p), colour);
    }
  }
}
