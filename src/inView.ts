import { BoundingSphere, Camera, Cartesian3, Ellipsoid, Intersect, Occluder } from "cesium";

// A sphere around each outline, worked out once: the same outline is the same array.
const spheres = new WeakMap<number[], BoundingSphere>();
const earth = new BoundingSphere(Cartesian3.ZERO, Ellipsoid.WGS84.minimumRadius);

/**
 * A test of whether an outline (flat [lon, lat, …]) may show on the screen as
 * the camera stands: on the near side of the globe, and inside the picture. An
 * outline just out of sight may pass; one in sight always does.
 */
export function inView(camera: Camera): (ring: number[]) => boolean {
  const picture = camera.frustum.computeCullingVolume(camera.positionWC, camera.directionWC, camera.upWC);
  const horizon = new Occluder(earth, camera.positionWC);
  return (ring) => {
    let sphere = spheres.get(ring);
    if (!sphere) spheres.set(ring, (sphere = BoundingSphere.fromPoints(Cartesian3.fromDegreesArray(ring))));
    return picture.computeVisibility(sphere) !== Intersect.OUTSIDE && horizon.isBoundingSphereVisible(sphere);
  };
}
