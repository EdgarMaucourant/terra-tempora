import { eraAt, eraLabel, NOW, type Era } from "./eras";
import { t, withText } from "./i18n";

export type Continent = "af" | "as" | "eu" | "na" | "sa" | "oc";
export const CONTINENTS: Continent[] = ["af", "na", "sa", "as", "eu", "oc"];

export interface Civilization {
  /** Stable id used in links, e.g. "mongol-empire". */
  id: string;
  name: string;
  /** Realm names drawn as this civilization. */
  names: string[];
  wikidata: string | null;
  wikipedia: string | null;
  from: number;
  to: number;
  /** Year of the realm's largest extent. */
  peakYear: number;
  /** Largest extent in km². */
  area: number;
  /** [longitude, latitude] of the realm at its largest. */
  center: [number, number] | null;
  /** [longitude, latitude] in the land it held longest, which the camera frames it around. */
  home: [number, number] | null;
  /** Continents of all the land it ever held, most of it first: "af", "as", "eu", "na", "sa", "oc". */
  continents: Continent[];
  /** Hand-picked group of realms that belong together, e.g. "mongol". */
  family: string | null;
  /** Commons file from the realm's Wikipedia article, shown when Wikidata has no picture for it. */
  picture?: string;
  /** The other names the map gives it over its years, in every language, for the search (Nauru, now Naoero). */
  formerNames?: string[];
  /** The names it went by over its years, when they changed (Republic of Upper Volta, then Burkina Faso). */
  periods?: { from: number; to: number; name: string }[];
  /** For a territory (Portuguese Angola, Macau), the realm name of the state it is part of. */
  partOf?: string;
  /** The years it was a territory, when it was also a state of its own (Bahrain until 1971). */
  partOfYears?: [number, number];
  /** The other states it was part of, oldest first (Qatar, of Bahrain until 1867), with their name of the time when it differs (the Ottoman Empire, not Turkey). */
  partOfOthers?: { from: number; to: number; name: string; label?: string }[];
  /** For such a realm, the first year it stood as a state of its own (Jamaica, 1962). */
  ownFrom?: number;
}

/** The years a civilization is shown with: a country that was a territory first counts from its own start. */
export function civYears(c: Pick<Civilization, "from" | "to" | "ownFrom">): [number, number] {
  return [c.ownFrom ?? c.from, c.to];
}

/** Outlines at their largest, by civilization id, as rings of [x, y, …] in a 100 × 100 box. */
export type Outlines = Record<string, number[][]>;

/** The eras a civilization lived through, first and last. */
export function civEras(c: Civilization): [Era, Era] {
  return [eraAt(c.from), eraAt(c.to)];
}

export function civEraText(c: Civilization): string {
  const [first, last] = civEras(c);
  return first === last ? eraLabel(first) : t("era.span", { from: eraLabel(first), to: eraLabel(last) });
}

/** SVG path of an outline in its 100 × 100 box. */
export function shapePath(rings: number[][]): string {
  return rings
    .map((ring) => {
      let d = "";
      for (let i = 0; i < ring.length; i += 2) d += `${i ? "L" : "M"}${ring[i]} ${ring[i + 1]}`;
      return `${d}Z`;
    })
    .join("");
}

let outlinesLoading: Promise<Outlines> | undefined;

export class Civilizations {
  readonly list: Civilization[];
  private byId = new Map<string, Civilization>();
  private byRealm = new Map<string, Civilization>();
  private byWikidata = new Map<string, Civilization>();

  constructor(list: Civilization[]) {
    this.list = list;
    // Realms standing at the end of the border data stand until now, as their borders do.
    const last = Math.max(...list.map((c) => c.to));
    for (const c of list) {
      if (c.to === last) c.to = Math.max(last, NOW);
      this.byId.set(c.id, c);
      // A name opens the civilization it is the main name of (Macau opens
      // Macau, not China, which lists it among its territories).
      for (const n of c.names.slice(1)) if (!this.byRealm.has(n)) this.byRealm.set(n, c);
      // The largest realm wins when several share a Wikidata item; the list is sorted by area.
      if (c.wikidata && !this.byWikidata.has(c.wikidata)) this.byWikidata.set(c.wikidata, c);
    }
    for (const c of list) this.byRealm.set(c.names[0], c);
  }

  static async load(base: string): Promise<Civilizations> {
    const response = await fetch(new URL("civilizations.json", base));
    if (!response.ok) throw new Error(`Could not load the civilizations (${response.status})`);
    const json = (await response.json()) as { civilizations: Civilization[] };
    // Names in the reader's language; the realm names in `names` stay as in the border data.
    return new Civilizations(await withText(base, "civilizations.json", json.civilizations));
  }

  /**
   * The outlines, downloaded the first time they are asked for: only the
   * landing page's cards draw them, so a link straight to the globe skips them.
   */
  static outlines(base: string): Promise<Outlines> {
    outlinesLoading ??= fetch(new URL("civilization-shapes.json", base))
      .then((r) => (r.ok ? (r.json() as Promise<Outlines>) : {}))
      .catch((error: unknown) => (console.error(error), {}));
    return outlinesLoading;
  }

  get(id: string): Civilization | undefined {
    return this.byId.get(id);
  }

  /** The civilization a realm name belongs to. */
  ofRealm(name: string): Civilization | undefined {
    return this.byRealm.get(name);
  }

  /** A realm's name as shown, in the reader's language. */
  realmName(realm: string): string {
    return this.byRealm.get(realm)?.name ?? realm;
  }

  ofWikidata(qid: string): Civilization | undefined {
    return this.byWikidata.get(qid);
  }

  /** Members of the same hand-picked family, the civilization included. */
  family(c: Civilization): Civilization[] {
    return c.family ? this.list.filter((o) => o.family === c.family) : [c];
  }
}
