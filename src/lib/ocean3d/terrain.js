import earcut from "earcut";
import { loadElevation } from "./elevation.js";
import { boundsOf, clipRingToRect, containsPoint, createProjection, densify } from "./geometry.js";

// Mesh cells along the longest side of the selection.
const GRID_CELLS = 360;

const SEA_COLORS = [
  [0, [207, 227, 230]],
  [200, [169, 205, 214]],
  [1000, [123, 167, 189]],
  [3000, [82, 128, 159]],
  [6000, [51, 89, 125]],
  [11000, [29, 53, 87]],
];

const LAND_COLORS = [
  [0, [207, 200, 173]],
  [1000, [179, 166, 138]],
  [4000, [232, 228, 218]],
];

function rampColor(stops, value) {
  let i = 1;
  while (i < stops.length - 1 && value > stops[i][0]) i += 1;
  const [low, from] = stops[i - 1];
  const [high, to] = stops[i];
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return from.map((channel, c) => channel + (to[c] - channel) * t);
}

export function elevationColor(elevation) {
  return elevation > 0 ? rampColor(LAND_COLORS, elevation) : rampColor(SEA_COLORS, -elevation);
}

// Marks the grid cells that a polygon edge may pass through.
function boundaryCells(ring, west, south, stepLng, stepLat, nx, ny) {
  const marked = new Uint8Array(nx * ny);
  const clampX = (i) => Math.max(0, Math.min(nx - 1, i));
  const clampY = (j) => Math.max(0, Math.min(ny - 1, j));
  for (let e = 0; e < ring.length - 1; e += 1) {
    // Edges in grid coordinates, so each cell is a unit square.
    const ax = (ring[e][0] - west) / stepLng;
    const ay = (ring[e][1] - south) / stepLat;
    const bx = (ring[e + 1][0] - west) / stepLng;
    const by = (ring[e + 1][1] - south) / stepLat;
    const first = clampX(Math.floor(Math.min(ax, bx) - 1e-6));
    const last = clampX(Math.floor(Math.max(ax, bx) + 1e-6));
    for (let i = first; i <= last; i += 1) {
      let from = ay;
      let to = by;
      if (ax !== bx) {
        // Only the stretch of the edge that crosses this column.
        const t0 = Math.max(0, Math.min(1, (i - ax) / (bx - ax)));
        const t1 = Math.max(0, Math.min(1, (i + 1 - ax) / (bx - ax)));
        from = ay + (by - ay) * t0;
        to = ay + (by - ay) * t1;
      }
      const bottom = clampY(Math.floor(Math.min(from, to) - 1e-6));
      const top = clampY(Math.floor(Math.max(from, to) + 1e-6));
      for (let j = bottom; j <= top; j += 1) marked[j * nx + i] = 1;
    }
  }
  return marked;
}

// A triangle mesh of the seafloor, trimmed to the polygon. Positions are in scene
// units without vertical exaggeration.
export function buildSeafloor(ring, projection, sample, cells = GRID_CELLS) {
  const [west, south, east, north] = boundsOf(ring);
  const cellMeters = Math.max(projection.widthM, projection.heightM) / cells;
  const nx = Math.max(2, Math.ceil(projection.widthM / cellMeters));
  const ny = Math.max(2, Math.ceil(projection.heightM / cellMeters));
  const stepLng = (east - west) / nx;
  const stepLat = (north - south) / ny;
  const boundary = boundaryCells(ring, west, south, stepLng, stepLat, nx, ny);

  const positions = [];
  const coordinates = [];
  const indices = [];
  const nodes = new Int32Array((nx + 1) * (ny + 1)).fill(-1);
  let minElevation = Infinity;
  let maxElevation = -Infinity;

  function addVertex(lng, lat) {
    const elevation = sample(lng, lat);
    minElevation = Math.min(minElevation, elevation);
    maxElevation = Math.max(maxElevation, elevation);
    const [x, y] = projection.toXY(lng, lat);
    positions.push(x, y, elevation * projection.unitsPerMeter);
    coordinates.push(lng, lat, elevation);
    return coordinates.length / 3 - 1;
  }

  function node(i, j) {
    const key = j * (nx + 1) + i;
    if (nodes[key] < 0) nodes[key] = addVertex(west + i * stepLng, south + j * stepLat);
    return nodes[key];
  }

  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      const left = west + i * stepLng;
      const bottom = south + j * stepLat;
      if (!boundary[j * nx + i]) {
        if (!containsPoint(ring, left + stepLng / 2, bottom + stepLat / 2)) continue;
        const a = node(i, j);
        const b = node(i + 1, j);
        const c = node(i + 1, j + 1);
        const d = node(i, j + 1);
        indices.push(a, b, c, a, c, d);
        continue;
      }
      const piece = clipRingToRect(ring.slice(0, -1), left, bottom, left + stepLng, bottom + stepLat);
      if (piece.length < 3) continue;
      const triangles = earcut(piece.flat());
      if (!triangles.length) continue;
      const vertices = piece.map(([lng, lat]) => addVertex(lng, lat));
      for (const index of triangles) indices.push(vertices[index]);
    }
  }

  const colors = shade(coordinates, projection, sample, stepLng, stepLat, maxElevation - minElevation);

  return {
    mesh: {
      attributes: {
        POSITION: { value: new Float32Array(positions), size: 3 },
        COLOR_0: { value: colors, size: 3 },
      },
      indices: { value: new Uint32Array(indices), size: 1 },
    },
    minElevation: Number.isFinite(minElevation) ? minElevation : 0,
    maxElevation: Number.isFinite(maxElevation) ? maxElevation : 0,
  };
}

// Depth colouring with a fixed north-west hillshade baked into the vertex colours.
function shade(coordinates, projection, sample, stepLng, stepLat, relief) {
  const extent = Math.max(projection.widthM, projection.heightM);
  const boost = Math.max(1, Math.min(200, (0.15 * extent) / Math.max(relief, 1)));
  const dx = stepLng * projection.kx;
  const dy = stepLat * projection.ky;
  const light = [-0.5, 0.5, 0.707];
  const colors = new Float32Array(coordinates.length);
  for (let i = 0; i < coordinates.length; i += 3) {
    const lng = coordinates[i];
    const lat = coordinates[i + 1];
    const gx = ((sample(lng + stepLng, lat) - sample(lng - stepLng, lat)) / (2 * dx)) * boost;
    const gy = ((sample(lng, lat + stepLat) - sample(lng, lat - stepLat)) / (2 * dy)) * boost;
    const facing = (-gx * light[0] - gy * light[1] + light[2]) / Math.hypot(gx, gy, 1);
    const brightness = 0.55 + 0.6 * Math.max(0, facing);
    const color = elevationColor(coordinates[i + 2]);
    for (let c = 0; c < 3; c += 1) colors[i + c] = Math.min(1, (color[c] / 255) * brightness);
  }
  return colors;
}

export async function loadTerrain(ring, signal) {
  const bounds = boundsOf(ring);
  const projection = createProjection(bounds);
  const spacing = Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) / GRID_CELLS;
  const elevation = await loadElevation(bounds, spacing, signal);
  const seafloor = buildSeafloor(ring, projection, elevation.sample);

  const outline = densify(ring, spacing).map(([lng, lat]) => [lng, lat, elevation.sample(lng, lat)]);

  return { ring, projection, sample: elevation.sample, outline, ...seafloor };
}
