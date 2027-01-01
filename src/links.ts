// What the page's address opens, and the address of what is shown.
import type { CountryView } from "./countries";

// Links: #c=french-west-africa&y=1930 opens a civilization on a year, with its
// related realms; #c=a,b,c&m=1 opens exactly those civilizations. An empty hash
// opens the landing page. #y1241 (and #y-500 for 500 BCE), from the
// first version, open the world in that year.
export interface Route {
  /** A country, by id: its lineage (#k=) or its territory (#t=). */
  country?: string;
  view?: CountryView;
  civs?: string[];
  /** Exactly these civilizations, without their related realms. */
  multi?: boolean;
  year?: number;
  /** The history travel. */
  travel?: boolean;
  /** A spot to mark with a pin (#…&p=<lon>,<lat>), as in a report's link. */
  pin?: [number, number] | null;
}

/** Reads "lon,lat" from a link, or null when it isn't a place on Earth. */
export function parsePin(value: string | null): [number, number] | null {
  const [lon, lat] = (value ?? "").split(",").map(Number);
  return Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90 ? [lon, lat] : null;
}

/** The view a link's hash asks for. */
export function parseHash(hash: string): Route {
  const legacy = /^#y(-?\d{1,5})$/.exec(hash);
  if (legacy) return { year: Number(legacy[1]) };
  const params = new URLSearchParams(hash.slice(1));
  const y = params.get("y");
  if (params.has("travel")) return { travel: true, year: y && /^-?\d{1,5}$/.test(y) ? Number(y) : undefined };
  const ids = params.get("c")?.split(",").filter(Boolean);
  return {
    pin: parsePin(params.get("p")),
    country: params.get("t") ?? params.get("k") ?? undefined,
    view: params.has("t") ? "territory" : "nationality",
    civs: ids?.length ? ids : undefined,
    multi: params.get("m") === "1" || (ids?.length ?? 0) > 1,
    year: y && /^-?\d{1,5}$/.test(y) ? Number(y) : undefined,
  };
}

/** The hash of a view; the page's own address for the world of today. */
export function hashFor(route: Route): string {
  const hash = routeHash(route);
  return route.pin && hash.startsWith("#") ? `${hash}&p=${route.pin.map((n) => n.toFixed(3)).join(",")}` : hash;
}

function routeHash(route: Route): string {
  if (route.travel) return "#travel";
  if (route.country)
    return `#${route.view === "territory" ? "t" : "k"}=${route.country}${route.year !== undefined ? `&y=${Math.round(route.year)}` : ""}`;
  // The world with no country chosen, in a year of the past (#y=1950).
  if (!route.civs?.length) return route.year !== undefined ? `#y=${Math.round(route.year)}` : location.pathname + location.search;
  const multi = route.multi && route.civs.length === 1 ? "&m=1" : "";
  return `#c=${route.civs.join(",")}${multi}${route.year !== undefined ? `&y=${Math.round(route.year)}` : ""}`;
}
