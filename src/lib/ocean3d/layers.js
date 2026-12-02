import { PathLayer, ScatterplotLayer, SolidPolygonLayer, TextLayer } from "@deck.gl/layers";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import { formatNumber } from "../format.js";
import { wrapLongitude } from "./geometry.js";

const LINE = [51, 65, 85];
const FONT = '"Open Sans", sans-serif';
// Corner posts are only drawn for simple shapes; more than this is clutter.
const MAX_POSTS = 12;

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
      record,
    });
  }
  return points;
}

// A step of 1, 2 or 5 times a power of ten giving about `count` ticks.
export function depthTicks(maxDepth, count = 5) {
  if (!(maxDepth > 0)) return [0];
  const rough = maxDepth / count;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((value) => value >= rough);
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
  color,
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

  const records = recordLayer("records", points.filter((point) => !point.belowSeafloor), {
    getLineWidth: 0.75,
    getFillColor: color,
    getLineColor: [255, 255, 255, 220],
  });

  // Mostly shallow records where the elevation grid is too coarse. They are drawn
  // as open circles on top of the terrain instead of vanishing inside it.
  const below = showBelow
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

  // Translucent layers blend only with what is already drawn, so a see-through
  // seafloor goes after the records.
  const body = seafloorOpacity >= 1 ? [seafloor, below, records] : [records, below, seafloor];
  return [...body, frame, water, labels];
}
