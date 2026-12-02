# OBIS Mapper

Svelte and MapLibre interface for filtering and mapping OBIS occurrences.

```bash
npm install
npm run dev
```

## 3D view

Draw a polygon (or use the current viewport), then press **View in 3D**. Layers with a polygon also have a **3D** button. The view is built with [deck.gl](https://deck.gl/) and shows the seafloor inside the polygon with the matching records placed at their `depth`. Records without a depth are counted but not drawn.

Elevation comes from the [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/), where ocean depths are mainly ETOPO1 ([attribution](https://github.com/tilezen/joerd/blob/master/docs/attribution.md)). GEBCO is planned: replace `loadElevation` in `src/lib/ocean3d/elevation.js`.
