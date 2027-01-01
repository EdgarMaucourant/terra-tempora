import { siteJson, SiteFileError } from "./siteFile";
import { reloadForNewRelease } from "./newRelease";
import { NOW } from "./eras";
import { inShape } from "./frame";

export interface Polity {
  id: number;
  name: string;
  /** First year this shape applies to, inclusive. */
  from: number;
  /** Last year this shape applies to, inclusive. */
  to: number;
  wikipedia: string | null;
  wikidata: string | null;
  /** Area in km². */
  area: number;
  /**
   * Groups the realm belongs to in these years, largest first: the Kingdom of
   * Spain is part of the Spanish Empire until 1931, Bohemia of the Holy Roman Empire.
   */
  groups?: string[];
  /**
   * The state a dependency or autonomous territory belongs to in these years
   * (Greenland, Denmark): drawn on its own, it takes that state's colour when
   * the state is highlighted and it is not.
   */
  partOf?: string;
  /** The realm's name in these years, when a period of it goes by another (Estado Novo for Portugal). */
  display?: string;
  /** The country's regime in these years (Third Republic), shown on hover rather than in its name. */
  regime?: string;
  /** Land held by an Indigenous people (Comanchería, the Mapuche) or by tribes (the Ruwallah) rather than a state: drawn with a dashed border. */
  native?: true | "tribes";
  /**
   * Not a realm's land: "hatch" is land held by another state than its owner
   * (`name`), drawn hatched over it; "unreviewed" is land whose borders for
   * these years are not rebuilt yet; "group" is the outline of a group of
   * territories (French West Africa), drawn over its members with its name;
   * "blank" is reviewed land no state held in these years, drawn light grey
   * within today's borders, which clicks pass through (to ask for a source).
   */
  kind?: "hatch" | "unreviewed" | "group" | "blank";
  /** For "hatch": the state that holds the land, since when, and why it is not its owner. */
  by?: string;
  /** The holder's name that year, when a period of its realm names it otherwise. */
  byName?: string;
  /** On a hatching: the territory under it, when the land is one. */
  land?: string;
  /** On a hatching: an active war whose front line is drawn roughly (Ukraine). */
  rough?: boolean;
  /** For "hatch": the state that rules the land jointly with `by` (a condominium, the New Hebrides). */
  with?: string;
  withName?: string;
  /** For "hatch" with `with`: two states holding the land as occupiers, not a condominium (Iraq, 2003-04). */
  occupied?: boolean;
  /** For a League of Nations mandate's hatch: when the League confirmed it (Tanganyika, July 1922). */
  confirmed?: string;
  since?: string;
  note?: string;
  /** For "hatch": a UN trust territory or a League of Nations mandate, run by its owner for `by`. */
  trust?: boolean;
  /** Where this border comes from, and the change that made it, once asked for (BorderData.loadSource). */
  source?: BorderSource;
  /** [longitude, latitude] of the label. */
  label: [number, number] | null;
  /** Outer rings as flat [lon, lat, lon, lat, …] arrays in degrees. */
  rings: number[][];
  /** When the shape has any: holes[i] are ring i's holes, as rings. */
  holes?: number[][][];
  /** Drawn from the coarse window: simpler rings, for the globe seen from afar. */
  coarse?: boolean;
}

export interface BorderSource {
  title: string;
  url: string;
  /** The map the border was drawn from, when there is one. */
  map?: string;
  /** What happened, and when (YYYY-MM-DD). */
  what?: string;
  date?: string;
  /** The change came after these years: the border stood until it. */
  until?: boolean;
  confidence?: "exact" | "close" | "rough";
}

/** Shapes drawn over the realms, never a realm themselves. */
export const isOverlay = (p: Polity) => p.kind !== undefined;

/**
 * A shape's highlight colour: its group's, when that is highlighted, so an
 * empire shows in one colour with its homeland, or else its own realm's, or
 * else the colour of the state it is a dependency of.
 */
export function highlightOf(colors: Map<string, string>, p: Polity, ownerFirst = false): string | undefined {
  return (
    p.groups?.map((g) => colors.get(g)).find((c) => c !== undefined) ??
    // On the home globe a territory wears its owner's colour, even when a
    // later country shares its name (Antigua and Barbuda, British until 1981).
    (ownerFirst && p.partOf ? colors.get(p.partOf) : undefined) ??
    colors.get(p.name) ??
    (p.partOf ? colors.get(p.partOf) : undefined)
  );
}

/** A realm's first and last year. */
export interface Span {
  name: string;
  from: number;
  to: number;
}

interface DataWindow {
  from: number;
  to: number;
  /** The shapes in full detail. */
  file: string;
  /** The same shapes with simpler rings (about 22 km rather than 5). */
  coarse: string;
  /** Where the borders come from: a list its shapes point into. */
  sources: string;
  count: number;
}

interface Index {
  source: string;
  from: number;
  to: number;
  windows: DataWindow[];
  /** Reviewed land no state held, year by year: no border is drawn there. */
  blank?: string;
  /** Every realm's first and last year in the whole dataset. */
  realms: Record<string, [number, number]>;
  /**
   * Each place of today (a country, or a territory such as Macau) with the
   * realms and territories that held its land, oldest first.
   */
  places?: Record<string, { name: string; from: number; to: number; share?: number }[]>;
  /** Realms that are not countries (the Tangier International Zone). */
  notCountries?: string[];
  /** Realms and territories before and after each one on the same land, from the rebuilt borders. */
  lineage?: Record<string, { before: string[]; after: string[] }>;
  /** Each realm's colour on the home globe, as a position in TODAY_COLOURS, worked out by the build. */
  homeColours?: Record<string, number>;
}

/**
 * A window file: each distinct ring once, as delta-encoded integers of 0.01°,
 * and the shapes pointing at their rings by position (scripts/border-files.mjs).
 */
interface WindowFile {
  rings: number[][];
  shapes: (Omit<Polity, "rings" | "holes" | "source"> & { rings: number[]; holes?: number[][]; source?: number })[];
}

/** Turns a delta-encoded ring of 0.01° steps back into degrees. */
export function decodeRing(encoded: number[]): number[] {
  const out = new Array<number>(encoded.length);
  let x = 0;
  let y = 0;
  for (let i = 0; i < encoded.length; i += 2) {
    x += encoded[i];
    y += encoded[i + 1];
    out[i] = x / 100;
    out[i + 1] = y / 100;
  }
  return out;
}

/**
 * Decodes rings, giving the same array for the same outline whichever window
 * it comes from: a border that stands across two windows is then built only
 * once on the globe, which knows an outline by its array (PolityLayer).
 */
export class RingStore {
  private known = new Map<number, number[][]>();

  decode(encoded: number[]): number[] {
    let hash = encoded.length;
    for (const n of encoded) hash = (Math.imul(hash, 31) + n) | 0;
    const ring = decodeRing(encoded);
    const alike = this.known.get(hash);
    const same = alike?.find((r) => r.length === ring.length && r.every((v, i) => v === ring[i]));
    if (same) return same;
    if (alike) alike.push(ring);
    else this.known.set(hash, [ring]);
    return ring;
  }
}

/**
 * Border data split into time windows, downloaded only when a year needs them.
 * Borders still standing in the data's last year are taken to stand until now.
 * Windows come coarse until the view comes close (see setDetail), then in full.
 */
export class BorderData {
  private loaded = new Map<string, Promise<Polity[]>>();
  /** Files whose shapes have arrived, not just been asked for. */
  private arrivedFiles = new Set<string>();
  /** Windows whose last download failed, until they are asked for again. */
  private failedFiles = new Set<string>();
  /** Called when a window could not be downloaded. */
  onFailure: () => void = () => {};
  private detailed = false;
  /** The outlines of each level: a coarse one is built otherwise, so it is never shared with a full one. */
  private rings = { coarse: new RingStore(), full: new RingStore() };
  /** Where a shape's source is, until it is asked for. */
  private sourceAt = new WeakMap<Polity, { window: DataWindow; at: number }>();
  private sourceLists = new Map<string, Promise<BorderSource[]>>();
  private names: Record<string, string> = {};
  /** Windows that arrived before anyone listened for them. */
  private arrived: Polity[][] = [];
  private listener: ((shapes: Polity[]) => void) | null = null;

  private constructor(
    private base: string,
    readonly index: Index,
  ) {}

  /**
   * Opens the border index. With a year, its window starts downloading as soon
   * as the index is in, while the rest of the page is still being set up.
   */
  static async open(base: string, year?: number): Promise<BorderData> {
    const data = new BorderData(base, await siteJson<Index>(new URL("index.json", base)));
    if (year !== undefined) data.load(year, year).catch(() => {});
    return data;
  }

  /**
   * Called with each window's shapes as it arrives, whoever asked for it;
   * windows that arrived before it was set are handed over at once.
   */
  set onShapes(listener: (shapes: Polity[]) => void) {
    this.listener = listener;
    for (const shapes of this.arrived.splice(0)) listener(shapes);
  }

  private arrive(shapes: Polity[]) {
    if (this.listener) this.listener(shapes);
    else this.arrived.push(shapes);
  }

  get from() {
    return this.index.from;
  }

  get to() {
    return Math.max(this.index.to, NOW);
  }

  realmSpan(name: string): [number, number] | undefined {
    const span = this.index.realms[name];
    return span && [span[0], this.until(span[1])];
  }

  /** A last year, carried on to now when it is the data's last year. */
  private until(to: number): number {
    return to >= this.index.to ? this.to : to;
  }

  /** True when every window covering these years has arrived. */
  hasYears(from: number, to: number): boolean {
    return this.windowsFor(from, to).every((w) => this.loaded.has(this.fileOf(w)));
  }

  /** True when the shapes of every window covering these years are here. */
  hasArrived(from: number, to: number): boolean {
    return this.windowsFor(from, to).every((w) => this.arrivedFiles.has(w.coarse) || this.arrivedFiles.has(w.file));
  }

  /** True when borders of these years are missing because their download failed. */
  hasFailed(from: number, to: number): boolean {
    return !this.hasArrived(from, to) && this.windowsFor(from, to).some((w) => this.failedFiles.has(this.fileOf(w)));
  }

  /**
   * Whether windows asked for from now on come in full detail; true when that
   * changed. A window here in coarse form comes again in full when its years
   * are next asked for; one here in full stays so.
   */
  setDetail(on: boolean): boolean {
    if (this.detailed === on) return false;
    this.detailed = on;
    return true;
  }

  private fileOf(w: DataWindow): string {
    return this.detailed || this.loaded.has(w.file) ? w.file : w.coarse;
  }

  /** Downloads the names of realms, territories and periods in the reader's language; they stay in English when that fails. */
  async loadNames(lang: string): Promise<void> {
    if (lang === "en") return;
    try {
      this.names = await siteJson(new URL(`names.${lang}.json`, this.base));
    } catch (error) {
      console.error(error);
    }
  }

  /** A realm's, territory's or period's name in the reader's language, when it has its own there. */
  nameOf(name: string): string | undefined {
    return Object.hasOwn(this.names, name) ? this.names[name] : undefined;
  }

  /**
   * Fills in where a shape's border comes from, downloading its window's
   * sources the first time; undefined when it has none or that fails.
   */
  async loadSource(p: Polity): Promise<BorderSource | undefined> {
    const where = this.sourceAt.get(p);
    if (p.source || !where) return p.source;
    const file = where.window.sources;
    let pending = this.sourceLists.get(file);
    if (!pending) {
      pending = this.download<BorderSource[]>(file);
      this.sourceLists.set(file, pending);
    }
    try {
      p.source = (await pending)[where.at];
    } catch (error) {
      // It can be retried the next time a source is asked for.
      this.sourceLists.delete(file);
      console.error(error);
    }
    return p.source;
  }

  private blank?: Promise<(lon: number, lat: number, year: number) => boolean>;

  /**
   * Whether a point is land with no border drawn at a year: reviewed land no
   * state held then, along the real coast, so the sea next to it is not.
   * The file is small and only downloaded on first use.
   */
  blankLand(): Promise<(lon: number, lat: number, year: number) => boolean> {
    const file = this.index.blank;
    this.blank ??= !file
      ? Promise.resolve(() => false)
      : this.download<WindowFile>(file).then((data) => {
          const rings = data.rings.map(decodeRing);
          const shapes = data.shapes.map((s) => ({
            from: s.from,
            to: s.to,
            rings: s.rings.map((i) => rings[i]),
            holes: s.holes?.map((hs) => hs.map((i) => rings[i])),
          }));
          return (lon: number, lat: number, year: number) => {
            const y = Math.round(year);
            return shapes.some((s) => y >= s.from && y <= s.to && inShape(s, lon, lat));
          };
        });
    // A failed download can be retried on the next hover.
    this.blank.catch(() => (this.blank = undefined));
    return this.blank;
  }

  /** Downloads the windows covering these years; resolves with their shapes. */
  async load(from: number, to: number): Promise<Polity[]> {
    const shapes = await Promise.all(this.windowsFor(from, to).map((w) => this.loadWindow(w)));
    return shapes.flat();
  }

  private windowsFor(from: number, to: number): DataWindow[] {
    // Years after the data's end are drawn from its last window.
    const last = this.index.to;
    return this.index.windows.filter((w) => w.from <= Math.min(to, last) && w.to >= Math.min(from, last));
  }

  /** A file whose name changes with each release; one that is gone may mean there is a new release. */
  private async download<T>(file: string): Promise<T> {
    try {
      return await siteJson<T>(new URL(file, this.base));
    } catch (error) {
      if (error instanceof SiteFileError && error.status === 404) this.checkRelease(file);
      throw error;
    }
  }

  /**
   * A window that is gone usually means a new release was published since
   * this page opened: when the current index no longer names the file, the
   * page reloads to get the new release.
   */
  private checkRelease(file: string) {
    fetch(new URL("index.json", this.base), { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<Index>) : null))
      .then((index) => {
        if (index && !index.windows.some((w) => [w.file, w.coarse, w.sources, index.blank].includes(file))) reloadForNewRelease();
      })
      .catch(() => {});
  }

  private loadWindow(w: DataWindow): Promise<Polity[]> {
    const file = this.fileOf(w);
    const coarse = file === w.coarse;
    let pending = this.loaded.get(file);
    if (!pending) {
      this.failedFiles.delete(file);
      pending = this.download<WindowFile>(file)
        .then((data) => {
          // Shapes that share a ring share its decoded copy too.
          const store = coarse ? this.rings.coarse : this.rings.full;
          const rings = data.rings.map((ring) => store.decode(ring));
          return data.shapes.map(({ source, ...p }) => {
            const shape: Polity = {
              ...p,
              to: this.until(p.to),
              rings: p.rings.map((i) => rings[i]),
              holes: p.holes?.map((hs) => hs.map((i) => rings[i])),
              coarse,
            };
            if (source !== undefined) this.sourceAt.set(shape, { window: w, at: source });
            return shape;
          });
        })
        .then((shapes) => (this.arrivedFiles.add(file), this.arrive(shapes), shapes));
      // A failed download can be retried on the next request.
      pending.catch(() => {
        this.loaded.delete(file);
        this.failedFiles.add(file);
        this.onFailure();
      });
      this.loaded.set(file, pending);
    }
    return pending;
  }
}

/**
 * Whether a territory's name gives way to its group's (French Senegal to
 * French West Africa): the group is drawn and named, and no click has opened it.
 */
export function foldedInGroup(p: Polity, shown: ReadonlySet<string>, open: ReadonlySet<string>): boolean {
  if (!p.groups) return false;
  const groups = p.groups.filter((g) => shown.has(g));
  return groups.length > 0 && !groups.some((g) => open.has(g));
}

/**
 * The highlight colours with each closed group of territories (French West
 * Africa) in one colour: that of its first highlighted member, so the group
 * shows as one until a click opens it.
 */
export function withClosedGroups(colors: Map<string, string>, polities: Iterable<Polity>, open: ReadonlySet<string>, ownerFirst = false): Map<string, string> {
  const outlined = new Set<string>();
  const members: Polity[] = [];
  for (const p of polities) {
    if (p.kind === "group") outlined.add(p.name);
    else if (!p.kind && p.groups) members.push(p);
  }
  const out = new Map(colors);
  for (const p of members) {
    for (const g of p.groups!) {
      if (!outlined.has(g) || open.has(g) || out.has(g)) continue;
      const color = highlightOf(colors, p, ownerFirst);
      if (color) out.set(g, color);
    }
  }
  return out;
}
