const METERS_PER_DEGREE_LNG = 111320;
const METERS_PER_DEGREE_LAT = 110574;

// Length of the longest horizontal side of the 3D scene, in scene units.
export const SCENE_SIZE = 1000;

export function boundsOf(ring) {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [lng, lat] of ring) {
    west = Math.min(west, lng);
    south = Math.min(south, lat);
    east = Math.max(east, lng);
    north = Math.max(north, lat);
  }
  return [west, south, east, north];
}

// Flat (equirectangular) projection centred on the selection. Good for regional
// areas; very large selections are visibly stretched away from the middle latitude.
export function createProjection([west, south, east, north]) {
  const lng0 = (west + east) / 2;
  const lat0 = (south + north) / 2;
  const kx = METERS_PER_DEGREE_LNG * Math.max(Math.cos((lat0 * Math.PI) / 180), 0.05);
  const ky = METERS_PER_DEGREE_LAT;
  const widthM = (east - west) * kx;
  const heightM = (north - south) * ky;
  const unitsPerMeter = SCENE_SIZE / Math.max(widthM, heightM, 1);
  return {
    lng0,
    // Metres per degree.
    kx,
    ky,
    widthM,
    heightM,
    unitsPerMeter,
    toXY(lng, lat) {
      return [(lng - lng0) * kx * unitsPerMeter, (lat - lat0) * ky * unitsPerMeter];
    },
  };
}

// Brings a longitude within 180 degrees of the selection centre, for polygons
// drawn across the antimeridian.
export function wrapLongitude(lng, center) {
  return lng - 360 * Math.round((lng - center) / 360);
}

export function containsPoint(ring, x, y) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function clipEdge(points, axis, limit, keepAbove) {
  const result = [];
  const inside = (point) => (keepAbove ? point[axis] >= limit : point[axis] <= limit);
  for (let i = 0; i < points.length; i += 1) {
    const current = points[i];
    const previous = points[(i + points.length - 1) % points.length];
    if (inside(current) !== inside(previous)) {
      const t = (limit - previous[axis]) / (current[axis] - previous[axis]);
      const crossing = [
        previous[0] + (current[0] - previous[0]) * t,
        previous[1] + (current[1] - previous[1]) * t,
      ];
      crossing[axis] = limit;
      result.push(crossing);
    }
    if (inside(current)) result.push(current);
  }
  return result;
}

// Sutherland-Hodgman: the part of a polygon ring that falls inside a rectangle.
export function clipRingToRect(ring, west, south, east, north) {
  let points = ring;
  points = clipEdge(points, 0, west, true);
  points = clipEdge(points, 0, east, false);
  points = clipEdge(points, 1, south, true);
  points = clipEdge(points, 1, north, false);
  return points;
}

// Adds vertices along each edge so a line can follow the terrain under it.
export function densify(ring, maxStep) {
  const result = [];
  for (let i = 0; i < ring.length - 1; i += 1) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / maxStep));
    for (let step = 0; step < steps; step += 1) {
      const t = step / steps;
      result.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
    }
  }
  result.push(ring[ring.length - 1]);
  return result;
}
