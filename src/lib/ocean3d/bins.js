const SQRT3 = Math.sqrt(3);

// 1, 2 or 5 times a power of ten that is at least `rough`.
export function niceStep(rough) {
  if (!(rough > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(rough));
  return [1, 2, 5, 10].map((factor) => factor * power).find((value) => value >= rough);
}

// Axial coordinates of the flat-topped hexagon containing a point, for hexagons
// with circumradius `radius` (the orientation deck.gl's 6-sided columns use).
function hexIndex(x, y, radius) {
  const q = ((2 / 3) * x) / radius;
  const r = ((-1 / 3) * x + (SQRT3 / 3) * y) / radius;
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return [rq, rr];
}

function hexCenter(q, r, radius) {
  return [1.5 * radius * q, SQRT3 * radius * (r + q / 2)];
}

function blend(from, to, t) {
  return from.map((channel, i) => Math.round(channel + (to[i] - channel) * t));
}

// Colour for a count on a log scale from 1 to the busiest bin, across a palette.
export function countColor(count, max, palette) {
  const t = max > 1 ? Math.log(count) / Math.log(max) : 1;
  const position = Math.max(0, Math.min(1, t)) * (palette.length - 1);
  const index = Math.min(palette.length - 2, Math.floor(position));
  return blend(palette[index], palette[index + 1], position - index);
}

// Counts records in cells of `cellMeters` (distance between neighbouring cell
// centres) by `depthMeters` slices. Cells are laid out in metres around the middle
// of the selection; results are in scene units, before vertical exaggeration.
export function binPoints(points, { shape, cellMeters, depthMeters, unitsPerMeter, palette }) {
  const radius = shape === "hexagon" ? cellMeters / SQRT3 : cellMeters / 2;
  const bins = new Map();

  for (const point of points) {
    const x = point.position[0] / unitsPerMeter;
    const y = point.position[1] / unitsPerMeter;
    const layer = Math.floor(point.depth / depthMeters);
    let a;
    let b;
    if (shape === "hexagon") [a, b] = hexIndex(x, y, radius);
    else [a, b] = [Math.floor(x / cellMeters), Math.floor(y / cellMeters)];
    const key = `${a},${b},${layer}`;
    let bin = bins.get(key);
    if (!bin) {
      const [cx, cy] = shape === "hexagon" ? hexCenter(a, b, radius) : [(a + 0.5) * cellMeters, (b + 0.5) * cellMeters];
      bin = { x: cx, y: cy, layer, count: 0, names: new Set() };
      bins.set(key, bin);
    }
    bin.count += 1;
    const name = point.record.scientificName;
    if (name) bin.names.add(name);
  }

  const list = [...bins.values()];
  const max = list.reduce((most, bin) => Math.max(most, bin.count), 0);
  return {
    max,
    list: list.map((bin) => ({
      position: [bin.x * unitsPerMeter, bin.y * unitsPerMeter, -(bin.layer + 1) * depthMeters * unitsPerMeter],
      height: depthMeters * unitsPerMeter,
      count: bin.count,
      taxa: bin.names.size,
      from: bin.layer * depthMeters,
      to: (bin.layer + 1) * depthMeters,
      color: countColor(bin.count, max, palette),
    })),
  };
}

// Radius, in scene units, and rotation of the column that draws one cell.
export function cellShape(shape, cellMeters, unitsPerMeter) {
  return shape === "hexagon"
    ? { radius: (cellMeters / SQRT3) * unitsPerMeter, diskResolution: 6, angle: 0 }
    : // A 4-sided column is a diamond until it is turned; its radius reaches the corners.
      { radius: (cellMeters / Math.SQRT2) * unitsPerMeter, diskResolution: 4, angle: 45 };
}
