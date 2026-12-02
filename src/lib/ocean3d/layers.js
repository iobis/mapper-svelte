import { ColumnLayer, LineLayer, PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from "@deck.gl/layers";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { formatNumber } from "../format.js";
import { cellShape, niceStep } from "./bins.js";
import { wrapLongitude } from "./geometry.js";

const LINE = [51, 65, 85];
const FONT = '"Open Sans", sans-serif';
// Corner posts are only drawn for simple shapes; more than this is clutter.
const MAX_POSTS = 12;

// The reported minimum and maximum depth, when both exist and differ. Missing
// values must stay missing: Number(null) would read as a depth of 0 m.
function depthRange(record) {
  const from = record.minimumDepthInMeters;
  const to = record.maximumDepthInMeters;
  if (from == null || to == null || from === "" || to === "") return null;
  const low = Math.min(Number(from), Number(to));
  const high = Math.max(Number(from), Number(to));
  return Number.isFinite(low) && Number.isFinite(high) && low < high ? [low, high] : null;
}

// Places records in the scene and notes the ones below the modelled seafloor.
export function toPoints(records, terrain) {
  const { projection, sample } = terrain;
  const points = [];
  for (const record of records) {
    const lat = Number(record.decimalLatitude);
    const lng = wrapLongitude(Number(record.decimalLongitude), projection.lng0);
    const depth = Number(record.depth);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !Number.isFinite(depth)) continue;
    const [x, y] = projection.toXY(lng, lat);
    points.push({
      position: [x, y, -depth * projection.unitsPerMeter],
      depth,
      belowSeafloor: depth > Math.max(0, -sample(lng, lat)),
      range: depthRange(record),
      record,
    });
  }
  return points;
}

// A step of 1, 2 or 5 times a power of ten giving about `count` ticks.
export function depthTicks(maxDepth, count = 5) {
  if (!(maxDepth > 0)) return [0];
  const step = niceStep(maxDepth / count);
  const ticks = [];
  for (let depth = 0; depth <= maxDepth; depth += step) ticks.push(depth);
  return ticks;
}

export function buildLayers({
  terrain,
  points,
  maxDepth,
  exaggeration,
  seafloorOpacity,
  showWater,
  showBelow,
  showRanges,
  color,
  view,
  bins,
  binOptions,
  binOpacity,
}) {
  const { projection, mesh, outline, ring } = terrain;
  const upm = projection.unitsPerMeter;
  // Stretches depth only, without rebuilding any geometry.
  const modelMatrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, exaggeration, 0, 0, 0, 0, 1];
  const surface = ring.map(([lng, lat]) => [...projection.toXY(lng, lat), 0]);
  const floor = outline.map(([lng, lat, elevation]) => [...projection.toXY(lng, lat), elevation * upm]);

  const corners = ring.slice(0, -1);
  const posts = corners.length <= MAX_POSTS
    ? corners.map(([lng, lat]) => {
        const [x, y] = projection.toXY(lng, lat);
        return [[x, y, 0], [x, y, terrain.sample(lng, lat) * upm]];
      })
    : [];

  // The depth axis stands on the corner nearest the opening camera position.
  const axis = surface.reduce((best, point) => (point[0] + point[1] < best[0] + best[1] ? point : best));
  // Labels carry the exaggeration in their position, because a model matrix would
  // squash the text itself.
  const ticks = depthTicks(maxDepth).map((depth) => ({
    position: [axis[0], axis[1], -depth * upm * exaggeration],
    text: `${formatNumber(depth)} m`,
  }));

  const north = Math.max(...surface.map((point) => point[1]));

  const seafloor = new SimpleMeshLayer({
    id: "seafloor",
    data: [0],
    mesh,
    getPosition: () => [0, 0, 0],
    getColor: [255, 255, 255, Math.round(seafloorOpacity * 255)],
    material: false,
    modelMatrix,
    // An opaque seafloor hides the records under it from the pointer too.
    pickable: seafloorOpacity >= 1,
    updateTriggers: { getColor: seafloorOpacity },
  });

  const recordLayer = (id, data, props) =>
    new ScatterplotLayer({
      id,
      data,
      getPosition: (point) => point.position,
      billboard: true,
      radiusUnits: "pixels",
      getRadius: 3.5,
      stroked: true,
      lineWidthUnits: "pixels",
      modelMatrix,
      pickable: true,
      autoHighlight: true,
      highlightColor: [255, 190, 11, 255],
      ...props,
    });

  const showPoints = view !== "bins";
  const records = recordLayer("records", showPoints ? points.filter((point) => !point.belowSeafloor) : [], {
    getLineWidth: 0.75,
    getFillColor: color,
    getLineColor: [255, 255, 255, 220],
  });

  // Mostly shallow records where the elevation grid is too coarse. They are drawn
  // as open circles on top of the terrain instead of vanishing inside it.
  const below = showBelow && showPoints
    ? recordLayer("records-below", points.filter((point) => point.belowSeafloor), {
        getRadius: 3,
        getLineWidth: 1.5,
        getFillColor: [255, 255, 255, 210],
        getLineColor: color,
        parameters: { depthCompare: "always", depthWriteEnabled: false },
      })
    : null;

  const frame = new PathLayer({
    id: "frame",
    data: [
      { path: surface, width: 1.5 },
      { path: floor, width: 1 },
      ...posts.map((path) => ({ path, width: 0.75 })),
      { path: [axis, [axis[0], axis[1], -maxDepth * upm]], width: 2 },
    ],
    getPath: (item) => item.path,
    getWidth: (item) => item.width,
    widthUnits: "pixels",
    getColor: [...LINE, 170],
    billboard: true,
    modelMatrix,
  });

  const labels = new TextLayer({
    id: "labels",
    data: [
      ...ticks.map((tick) => ({ ...tick, anchor: "end", offset: [-8, 0] })),
      { position: [0, north, 0], text: "N ▲", anchor: "middle", offset: [0, -14] },
    ],
    characterSet: "auto",
    fontFamily: FONT,
    getPosition: (item) => item.position,
    getText: (item) => item.text,
    getTextAnchor: (item) => item.anchor,
    getPixelOffset: (item) => item.offset,
    getSize: 13,
    getColor: LINE,
    fontSettings: { sdf: true, fontSize: 64, buffer: 8, radius: 16 },
    outlineWidth: 2,
    outlineColor: [255, 255, 255, 255],
    // Labels stay readable when the terrain is in front of them.
    parameters: { depthCompare: "always" },
  });

  const water = showWater
    ? new SolidPolygonLayer({
        id: "water",
        data: [surface],
        getPolygon: (path) => path,
        getFillColor: [96, 165, 200, 28],
        material: false,
        parameters: { depthWriteEnabled: false },
      })
    : null;

  // Vertical lines from the shallowest to the deepest depth reported for a record.
  const rangeLayer = (id, data, props) =>
    new LineLayer({
      id,
      data,
      getSourcePosition: (point) => [point.position[0], point.position[1], -point.range[0] * upm],
      getTargetPosition: (point) => [point.position[0], point.position[1], -point.range[1] * upm],
      getColor: [...color, 200],
      getWidth: 1.5,
      widthUnits: "pixels",
      modelMatrix,
      pickable: false,
      ...props,
    });

  const withRange = (belowSeafloor) =>
    showPoints && showRanges ? points.filter((point) => point.range && point.belowSeafloor === belowSeafloor) : [];
  const ranges = rangeLayer("ranges", withRange(false));
  const rangesBelow = rangeLayer("ranges-below", showBelow ? withRange(true) : [], {
    parameters: { depthCompare: "always", depthWriteEnabled: false },
  });

  // Translucent layers blend only with what is already drawn, so a see-through
  // seafloor goes after the records.
  const { radius, diskResolution, angle } = cellShape(binOptions.shape, binOptions.cellMeters, upm);
  const binLayer = new ColumnLayer({
    id: "bins",
    data: view === "bins" && bins ? bins.list : [],
    getPosition: (bin) => bin.position,
    getElevation: (bin) => bin.height,
    getFillColor: (bin) => bin.color,
    radius,
    diskResolution,
    angle,
    // A little gap keeps neighbouring cells and slices readable.
    coverage: 0.92,
    elevationScale: 0.96,
    extruded: true,
    flatShading: true,
    opacity: binOpacity,
    material: { ambient: 0.55, diffuse: 0.6, shininess: 16, specularColor: [40, 40, 40] },
    modelMatrix,
    pickable: true,
    autoHighlight: true,
    highlightColor: [255, 190, 11, 200],
  });

  const body =
    view === "bins"
      ? seafloorOpacity >= 1 ? [seafloor, binLayer] : [binLayer, seafloor]
      : seafloorOpacity >= 1 ? [seafloor, rangesBelow, ranges, below, records]
        : [records, below, ranges, rangesBelow, seafloor];
  return [...body, frame, water, labels];
}
