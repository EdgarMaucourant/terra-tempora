import { Cartesian3, Color, GeometryInstance, Material, MaterialAppearance, Math as CesiumMath, PolygonGeometry, PolygonHierarchy, Primitive, type Scene } from "cesium";
import { decodeRing } from "./data";
import { shapeOpacity } from "./polityLayer";

/** A lake as it was in a span of years; without `from` or `to`, it has no known start or end. */
export interface Lake {
  /** In English; empty for the few lakes whose name we could not find. */
  name: string;
  /** In French and Spanish, where they differ. */
  fr?: string;
  es?: string;
  from?: number;
  to?: number;
  /** The year an artificial lake was made; natural lakes have none. */
  made?: number;
  /** Sea where there is land today (the Zuiderzee) is drawn under the realms, in the sea's colour. */
  kind?: "sea" | "lagoon";
  rings: number[][];
  holes?: number[][][];
}

export const LAKE_COLOR = "#2c5f8a";
/** Not quite opaque, so a border crossing a lake still shows through it. */
export const LAKE_ALPHA = 0.8;
// The globe mixes see-through colours, so there a stronger blue gives the same look.
const GLOBE_COLOR = Color.fromCssColorString("#2468ab");
const GLOBE_ALPHA = 0.97;
// The colour of the North Sea in the globe's picture.
const GLOBE_SEA = Color.fromCssColorString("#4373a5");
// Above the realms and their hatching, under the groups' outlines and the names.
const LAKE_HEIGHT = 5700;
const SEA_HEIGHT = 1000;

// Years no timeline reaches: the fade's sums need real numbers.
const spanOf = (lake: Lake) => ({ from: lake.from ?? -1e6, to: lake.to ?? 1e6 });

/** How visible a lake is at a (fractional) year: it fades in and out as the realms do. */
export function lakeOpacity(lake: Lake, year: number): number {
  return shapeOpacity(spanOf(lake), year);
}

/** Downloads the lakes; the map does without them when that fails. */
export async function loadLakes(): Promise<Lake[]> {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}data/lakes.json`);
    if (!response.ok) throw new Error(`lakes.json: ${response.status}`);
    const { lakes } = (await response.json()) as { lakes: Lake[] };
    return lakes.map((l) => ({ ...l, rings: l.rings.map(decodeRing), ...(l.holes && { holes: l.holes.map((hs) => hs.map(decodeRing)) }) }));
  } catch (error) {
    console.error("The lakes could not load.", error);
    return [];
  }
}

/** Whether a point lies in a closed ring of [lon, lat, lon, lat, …]. */
function inRing(lon: number, lat: number, ring: number[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
    if (ring[i + 1] > lat !== ring[j + 1] > lat && lon < ((ring[j] - ring[i]) * (lat - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) inside = !inside;
  }
  return inside;
}

/** The lake drawn at a place in a year, if any; its islands are land. */
export function lakeAt(lakes: Lake[], [lon, lat]: [number, number], year: number): Lake | undefined {
  return lakes.find(
    (lake) =>
      lakeOpacity(lake, year) > 0.5 &&
      lake.rings.some((ring, i) => inRing(lon, lat, ring) && !lake.holes?.[i]?.some((hole) => inRing(lon, lat, hole))),
  );
}

/** The lakes on the globe, drawn over the realms (land that was sea, under them). Clicks go through to the land's owner. */
export class LakeLayer {
  /** Lakes of the same years, drawn together; built the first time they show. */
  private groups: { lakes: Lake[]; fill?: Primitive; material?: Material }[] = [];

  constructor(private scene: Scene) {}

  setLakes(lakes: Lake[]) {
    const bySpan = new Map<string, Lake[]>();
    for (const lake of lakes) {
      const key = `${lake.from},${lake.to},${lake.kind === "sea"}`;
      (bySpan.get(key) ?? bySpan.set(key, []).get(key)!).push(lake);
    }
    this.groups = [...bySpan.values()].map((group) => ({ lakes: group }));
  }

  /** Shows the lakes that exist at `year`; true while some are still being built. */
  update(year: number): boolean {
    let pending = false;
    for (const group of this.groups) {
      const opacity = lakeOpacity(group.lakes[0], year);
      const show = opacity > 0.002;
      if (show && !group.fill) this.build(group);
      if (!group.fill || !group.material) continue;
      group.fill.show = show;
      if (!show) continue;
      if (!group.fill.ready) pending = true;
      group.material.uniforms.color = group.lakes[0].kind === "sea" ? GLOBE_SEA.withAlpha(opacity) : GLOBE_COLOR.withAlpha(GLOBE_ALPHA * opacity);
    }
    return pending;
  }

  private build(group: { lakes: Lake[]; fill?: Primitive; material?: Material }) {
    group.material = Material.fromType("Color", { color: GLOBE_COLOR.withAlpha(0) });
    group.fill = this.scene.primitives.add(
      new Primitive({
        geometryInstances: group.lakes.flatMap((lake) =>
          lake.rings.map(
            (ring, i) =>
              new GeometryInstance({
                geometry: new PolygonGeometry({
                  polygonHierarchy: new PolygonHierarchy(
                    Cartesian3.fromDegreesArray(ring),
                    (lake.holes?.[i] ?? []).map((hole) => new PolygonHierarchy(Cartesian3.fromDegreesArray(hole))),
                  ),
                  height: lake.kind === "sea" ? SEA_HEIGHT : LAKE_HEIGHT,
                  granularity: CesiumMath.RADIANS_PER_DEGREE,
                  vertexFormat: MaterialAppearance.MaterialSupport.BASIC.vertexFormat,
                }),
              }),
          ),
        ),
        appearance: new MaterialAppearance({
          material: group.material,
          materialSupport: MaterialAppearance.MaterialSupport.BASIC,
          translucent: true,
          flat: true,
          faceForward: true,
        }),
        asynchronous: true,
        allowPicking: false,
      }),
    ) as Primitive;
  }
}
