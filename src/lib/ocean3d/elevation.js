// Elevation provider backed by the AWS Terrain Tiles (Terrarium PNG encoding).
// Ocean depths in these tiles come mainly from ETOPO1.
// https://registry.opendata.aws/terrain-tiles/
//
// To move to GEBCO, provide another loadElevation() with the same signature and
// result: { sample(lng, lat) } returning metres, negative below sea level.

export const ELEVATION_SOURCE = {
  name: "ETOPO1 via AWS Terrain Tiles",
  url: "https://registry.opendata.aws/terrain-tiles/",
  attributionUrl: "https://github.com/tilezen/joerd/blob/master/docs/attribution.md",
};

const TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
const TILE_SIZE = 256;
// ETOPO1 is a one arc-minute grid, so deeper zooms add downloads but no detail offshore.
const MAX_ZOOM = 10;
const MAX_TILES = 64;
const MAX_LATITUDE = 85.0511;

export function decodeTerrarium(r, g, b) {
  return r * 256 + g + b / 256 - 32768;
}

// Web Mercator position in pixels from the top-left of the world at a zoom level.
export function worldPixel(lng, lat, zoom) {
  const size = TILE_SIZE * 2 ** zoom;
  const clamped = Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, lat));
  const sin = Math.sin((clamped * Math.PI) / 180);
  return [
    ((lng + 180) / 360) * size,
    (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  ];
}

export function tileRange([west, south, east, north], zoom) {
  const [left, top] = worldPixel(west, north, zoom);
  const [right, bottom] = worldPixel(east, south, zoom);
  const lastRow = 2 ** zoom - 1;
  const row = (pixel) => Math.max(0, Math.min(lastRow, Math.floor(pixel / TILE_SIZE)));
  return {
    x0: Math.floor(left / TILE_SIZE),
    x1: Math.floor(right / TILE_SIZE),
    y0: row(top),
    y1: row(bottom),
  };
}

// The coarsest zoom whose pixels are at least as fine as the requested spacing.
export function chooseZoom(bounds, spacingDegrees) {
  let zoom = Math.ceil(Math.log2(360 / (TILE_SIZE * spacingDegrees)));
  zoom = Math.max(0, Math.min(MAX_ZOOM, zoom));
  const count = (z) => {
    const range = tileRange(bounds, z);
    return (range.x1 - range.x0 + 1) * (range.y1 - range.y0 + 1);
  };
  while (zoom > 0 && count(zoom) > MAX_TILES) zoom -= 1;
  return zoom;
}

async function tilePixels(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Elevation tile ${response.status}`);
  // Colour management would alter the encoded values.
  const bitmap = await createImageBitmap(await response.blob(), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const canvas = new OffscreenCanvas(TILE_SIZE, TILE_SIZE);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  return context.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
}

export async function loadElevation(bounds, spacingDegrees, signal) {
  const zoom = chooseZoom(bounds, spacingDegrees);
  const { x0, x1, y0, y1 } = tileRange(bounds, zoom);
  const columns = (x1 - x0 + 1) * TILE_SIZE;
  const rows = (y1 - y0 + 1) * TILE_SIZE;
  const values = new Float32Array(columns * rows);
  const tilesAround = 2 ** zoom;

  const jobs = [];
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      const wrapped = ((x % tilesAround) + tilesAround) % tilesAround;
      const url = TILE_URL.replace("{z}", zoom).replace("{x}", wrapped).replace("{y}", y);
      jobs.push(
        tilePixels(url, signal).then((pixels) => {
          for (let row = 0; row < TILE_SIZE; row += 1) {
            const start = ((y - y0) * TILE_SIZE + row) * columns + (x - x0) * TILE_SIZE;
            for (let column = 0; column < TILE_SIZE; column += 1) {
              const i = (row * TILE_SIZE + column) * 4;
              values[start + column] = decodeTerrarium(pixels[i], pixels[i + 1], pixels[i + 2]);
            }
          }
        }),
      );
    }
  }
  await Promise.all(jobs);

  const at = (column, row) => values[row * columns + column];

  return {
    zoom,
    // Bilinear interpolation between pixel centres.
    sample(lng, lat) {
      const [worldX, worldY] = worldPixel(lng, lat, zoom);
      const x = Math.max(0, Math.min(columns - 1, worldX - x0 * TILE_SIZE - 0.5));
      const y = Math.max(0, Math.min(rows - 1, worldY - y0 * TILE_SIZE - 0.5));
      const left = Math.floor(x);
      const top = Math.floor(y);
      const right = Math.min(columns - 1, left + 1);
      const bottom = Math.min(rows - 1, top + 1);
      const fx = x - left;
      const fy = y - top;
      const upper = at(left, top) * (1 - fx) + at(right, top) * fx;
      const lower = at(left, bottom) * (1 - fx) + at(right, bottom) * fx;
      return upper * (1 - fy) + lower * fy;
    },
  };
}
