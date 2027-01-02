import { type Camera, Cartesian3, PerspectiveFrustum } from "cesium";
import { describe, expect, it } from "vitest";
import { inView } from "../src/inView";

/** A camera straight above a place, as the globe's is. */
function above(lon: number, lat: number, height: number): Camera {
  const positionWC = Cartesian3.fromDegrees(lon, lat, height);
  const directionWC = Cartesian3.normalize(Cartesian3.negate(positionWC, new Cartesian3()), new Cartesian3());
  const east = Cartesian3.normalize(Cartesian3.cross(directionWC, Cartesian3.UNIT_Z, new Cartesian3()), new Cartesian3());
  const upWC = Cartesian3.cross(east, directionWC, new Cartesian3());
  const frustum = new PerspectiveFrustum({ fov: Math.PI / 3, aspectRatio: 1.5, near: 1, far: 5e8 });
  return { positionWC, directionWC, upWC, frustum } as unknown as Camera;
}
/** A square of land, 4 degrees wide, around a place. */
const land = (lon: number, lat: number) => [lon - 2, lat - 2, lon + 2, lat - 2, lon + 2, lat + 2, lon - 2, lat + 2];

describe("the outlines in view", () => {
  it("are those on the near side of the globe", () => {
    const seen = inView(above(0, 30, 14_500_000));
    expect(seen(land(0, 30))).toBe(true);
    expect(seen(land(40, 10))).toBe(true);
    expect(seen(land(180, -30))).toBe(false);
    expect(seen(land(150, 0))).toBe(false);
  });
  it("are those inside the picture when zoomed in", () => {
    const seen = inView(above(0, 30, 1_000_000));
    expect(seen(land(1, 31))).toBe(true);
    expect(seen(land(25, 30))).toBe(false);
  });
  it("include a land larger than the picture", () => {
    expect(inView(above(0, 30, 700_000))([-40, 0, 40, 0, 40, 60, -40, 60])).toBe(true);
  });
});
