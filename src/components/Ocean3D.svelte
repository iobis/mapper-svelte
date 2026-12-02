<script>
  import { onMount } from "svelte";
  import { Deck, OrbitView } from "@deck.gl/core";
  import * as api from "../lib/api.js";
  import { formatNumber } from "../lib/format.js";
  import { legendSwatch, pointColor, schemeFor } from "../lib/palettes.js";
  import { createQuery } from "../lib/query.js";
  import { binPoints, niceStep } from "../lib/ocean3d/bins.js";
  import { ELEVATION_SOURCE } from "../lib/ocean3d/elevation.js";
  import { SCENE_SIZE } from "../lib/ocean3d/geometry.js";
  import { buildLayers, toPoints } from "../lib/ocean3d/layers.js";
  import { RECORD_BATCH, hasDepthFilter, loadRecords } from "../lib/ocean3d/records.js";
  import { loadTerrain } from "../lib/ocean3d/terrain.js";
  import { close3d } from "../lib/state.svelte.js";

  let { scene } = $props();

  // Height of the deepest point, in scene units, after the default exaggeration.
  const TARGET_DEPTH = SCENE_SIZE * 0.18;

  const abort = new AbortController();
  // These are large and only ever replaced, so they are not deeply reactive.
  let deck = $state.raw(null);
  let terrain = $state.raw(null);
  let records = $state.raw([]);
  let terrainError = $state(false);
  let recordsError = $state(false);
  let loading = $state(true);
  let finished = $state(false);
  let totalWithDepth = $state(null);
  let totalMatching = $state(null);
  let cursor = null;

  let exaggeration = $state(1);
  let seafloorOpacity = $state(1);
  let showWater = $state(true);
  let showBelow = $state(true);
  let showRanges = $state(false);
  let maxExaggeration = $state(100);

  let view = $state("points");
  let shape = $state("square");
  // Set from the size of the selection once the terrain is known.
  let cellKm = $state(10);
  let binMeters = $state(100);
  let binOpacity = $state(0.9);

  let points = $derived(terrain ? toPoints(records, terrain) : []);
  let deepestRecord = $derived(points.reduce((deepest, point) => Math.max(deepest, point.depth), 0));
  let rangeCount = $derived(points.reduce((sum, point) => sum + (point.range ? 1 : 0), 0));
  let belowCount = $derived(points.reduce((sum, point) => sum + (point.belowSeafloor ? 1 : 0), 0));
  let maxDepth = $derived(terrain ? Math.max(-terrain.minElevation, deepestRecord, 1) : 1);
  let withoutDepth = $derived(
    totalMatching != null && totalWithDepth != null ? Math.max(0, totalMatching - totalWithDepth) : 0,
  );
  // Cleared or half-typed fields fall back to the last sensible size.
  let binOptions = $derived({
    shape,
    cellMeters: (Number(cellKm) > 0 ? Number(cellKm) : 1) * 1000,
    depthMeters: Number(binMeters) > 0 ? Number(binMeters) : 1,
  });
  let palette = $derived(schemeFor(scene.scale).colors.map((hex) => [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16))));
  let bins = $derived(
    view === "bins" && terrain
      ? binPoints(points, { ...binOptions, unitsPerMeter: terrain.projection.unitsPerMeter, palette })
      : null,
  );
  let color = $derived.by(() => {
    const hex = pointColor(scene.scale);
    return [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16));
  });

  let viewState = null;
  let canvasHost = null;

  function setView(next) {
    viewState = next;
    deck?.setProps({ viewState });
  }

  // The opening view: the whole selection, tilted, with north away from the camera.
  function frameScene() {
    const fit = Math.min(canvasHost.clientWidth, canvasHost.clientHeight * 1.3) / (SCENE_SIZE * 1.45);
    setView({
      target: [0, 0, (-maxDepth * terrain.projection.unitsPerMeter * exaggeration) / 2],
      zoom: Math.log2(Math.max(fit, 0.05)),
      rotationX: 28,
      rotationOrbit: -20,
      minZoom: -4,
      maxZoom: 8,
    });
  }

  function createDeck(element) {
    canvasHost = element;
    let device = null;
    let closed = false;
    // finalize() keeps the WebGL context alive. Browsers allow only a few, and drop
    // the oldest (the map's) once there are too many, so release it explicitly.
    const dispose = () => {
      instance.finalize();
      device.loseDevice();
    };
    const instance = new Deck({
      parent: element,
      onDeviceInitialized(initialized) {
        device = initialized;
        // Closed before the device was ready.
        if (closed) queueMicrotask(dispose);
      },
      views: new OrbitView({ orbitAxis: "Z" }),
      controller: { inertia: true },
      viewState: { target: [0, 0, 0], zoom: -1, rotationX: 28, rotationOrbit: -20 },
      onViewStateChange: ({ viewState: next }) => setView(next),
      getCursor: ({ isDragging, isHovering }) => (isDragging ? "grabbing" : isHovering ? "pointer" : "grab"),
      getTooltip: tooltip,
      layers: [],
    });
    deck = instance;
    return () => {
      deck = null;
      closed = true;
      if (device) dispose();
    };
  }

  function tooltip({ object, layer }) {
    if (layer?.id === "bins" && object) {
      const taxa = object.taxa === 1 ? "1 taxon" : `${formatNumber(object.taxa)} taxa`;
      const records = object.count === 1 ? "1 record" : `${formatNumber(object.count)} records`;
      return {
        text: `${records} · ${taxa}\nDepth ${formatNumber(object.from)}–${formatNumber(object.to)} m`,
        className: "scene-tooltip",
      };
    }
    if (!layer?.id.startsWith("records") || !object) return null;
    const { record, depth, belowSeafloor } = object;
    const lines = [record.scientificName || "Unnamed record", `Depth ${formatNumber(depth)} m`];
    const from = record.minimumDepthInMeters;
    const to = record.maximumDepthInMeters;
    if (from != null && to != null && Number(from) !== Number(to)) {
      lines[1] += ` (range ${formatNumber(from)}–${formatNumber(to)} m)`;
    }
    if (record.date_year) lines.push(String(record.date_year));
    if (belowSeafloor) lines.push("Below the modelled seafloor");
    return { text: lines.join("\n"), className: "scene-tooltip" };
  }

  $effect(() => {
    if (!deck || !terrain) return;
    deck.setProps({
      layers: buildLayers({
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
      }),
    });
  });

  async function fetchRecords() {
    loading = true;
    recordsError = false;
    try {
      await loadRecords({
        criteria: scene.criteria,
        after: cursor,
        signal: abort.signal,
        onPage(page) {
          records = records.concat(page.results);
          totalWithDepth = page.total;
          cursor = page.cursor;
          finished = page.done;
        },
      });
    } catch (error) {
      if (abort.signal.aborted) return;
      console.error(error);
      recordsError = true;
    }
    loading = false;
  }

  async function fetchTerrain() {
    terrainError = false;
    try {
      terrain = await loadTerrain(scene.ring, abort.signal);
      // Start with the relief at a readable height, whatever the size of the selection.
      const { minElevation, maxElevation, projection } = terrain;
      const relief = Math.max(maxElevation - minElevation, -minElevation, 1) * projection.unitsPerMeter;
      exaggeration = Math.max(1, Math.min(2000, Math.round(TARGET_DEPTH / Math.max(relief, 1e-6))));
      maxExaggeration = Math.max(20, exaggeration * 4);
      // About 30 cells across and 15 slices deep to start with.
      const extentKm = Math.max(projection.widthM, projection.heightM) / 1000;
      cellKm = niceStep(extentKm / 30);
      binMeters = niceStep(Math.max(-minElevation, 10) / 15);
      frameScene();
    } catch (error) {
      if (abort.signal.aborted) return;
      console.error(error);
      terrainError = true;
    }
  }

  onMount(() => {
    fetchTerrain();
    fetchRecords();
    // A depth filter already excludes records without a depth, so there is nothing to compare.
    if (!hasDepthFilter(scene.criteria)) {
      api.count(scene.criteria, createQuery)
        .then((total) => (totalMatching = total))
        .catch((error) => console.error(error));
    }
    return () => abort.abort();
  });
</script>

<svelte:window onkeydown={(event) => { if (event.key === "Escape") close3d(); }} />

<section class="scene" aria-label="3D ocean view">
  <aside class="scene-panel">
    <button type="button" class="primary" onclick={close3d}>Back to map</button>
    <h2>3D ocean view</h2>
    {#if scene.title}<p class="muted">{scene.title}</p>{/if}

    <div role="status">
      {#if totalWithDepth != null}
        <p>
          <strong>{formatNumber(points.length)}</strong>
          {#if points.length < totalWithDepth}of {formatNumber(totalWithDepth)}{/if}
          records with depth shown
        </p>
        {#if totalWithDepth === 0}
          <p class="warning">No records in this selection have a depth.</p>
        {/if}
      {/if}
      {#if withoutDepth > 0}
        <p class="muted">{formatNumber(withoutDepth)} records without a depth are not shown.</p>
      {/if}
      {#if loading}<p class="muted">Loading records…</p>{/if}
      {#if !terrain && !terrainError}<p class="muted">Loading seafloor…</p>{/if}
    </div>

    {#if recordsError}
      <p class="warning" role="alert">Could not load records.</p>
      <button type="button" onclick={fetchRecords}>Try again</button>
    {:else if !loading && !finished && points.length < totalWithDepth}
      <button type="button" onclick={fetchRecords}>Load {formatNumber(RECORD_BATCH)} more</button>
    {/if}
    {#if terrainError}
      <p class="warning" role="alert">Could not load the seafloor.</p>
      <button type="button" onclick={fetchTerrain}>Try again</button>
    {/if}

    {#if terrain}
      <div class="segments" role="group" aria-label="Show records as">
        <button type="button" class:active={view === "points"} aria-pressed={view === "points"} onclick={() => (view = "points")}>Points</button>
        <button type="button" class:active={view === "bins"} aria-pressed={view === "bins"} onclick={() => (view = "bins")}>Bins</button>
      </div>
      {#if view === "bins"}
        <div class="segments" role="group" aria-label="Cell shape">
          <button type="button" class:active={shape === "square"} aria-pressed={shape === "square"} onclick={() => (shape = "square")}>Squares</button>
          <button type="button" class:active={shape === "hexagon"} aria-pressed={shape === "hexagon"} onclick={() => (shape = "hexagon")}>Hexagons</button>
        </div>
        <div class="pair">
          <label>Cell width (km)
            <input type="number" min="0" step="any" bind:value={cellKm} />
          </label>
          <label>Depth slice (m)
            <input type="number" min="0" step="any" bind:value={binMeters} />
          </label>
        </div>
        <label>
          <span class="opacity-head"><span>Bin opacity</span><span>{Math.round(binOpacity * 100)}%</span></span>
          <input
            class="opacity-slider"
            type="range"
            min="0.2"
            max="1"
            step="0.05"
            bind:value={binOpacity}
            style:--slider-progress={`${((binOpacity - 0.2) / 0.8) * 100}%`}
          />
        </label>
        {#if bins && bins.max > 0}
          <div class="bin-legend">
            <div class="legend-bar">
              {#each palette as rgb}<i style:background={`rgb(${rgb.join(",")})`}></i>{/each}
            </div>
            <div class="legend-labels"><span>1</span><span>{formatNumber(bins.max)} records per bin</span></div>
            <p class="muted">{formatNumber(bins.list.length)} bins from {formatNumber(points.length)} loaded records. Colour is on a log scale.</p>
          </div>
        {/if}
      {/if}
      <label>
        <span class="opacity-head"><span>Vertical exaggeration</span><span>{exaggeration}×</span></span>
        <input
          class="opacity-slider"
          type="range"
          min="1"
          max={maxExaggeration}
          step="1"
          bind:value={exaggeration}
          style:--slider-progress={`${((exaggeration - 1) / (maxExaggeration - 1)) * 100}%`}
        />
      </label>
      <label>
        <span class="opacity-head"><span>Seafloor opacity</span><span>{Math.round(seafloorOpacity * 100)}%</span></span>
        <input
          class="opacity-slider"
          type="range"
          min="0.1"
          max="1"
          step="0.05"
          bind:value={seafloorOpacity}
          style:--slider-progress={`${((seafloorOpacity - 0.1) / 0.9) * 100}%`}
        />
      </label>
      <label class="check"><input type="checkbox" bind:checked={showWater} /> Water surface</label>
      {#if view === "points"}
        <label class="check">
          <input type="checkbox" bind:checked={showRanges} disabled={rangeCount === 0} /> Depth ranges
        </label>
        {#if showRanges || rangeCount === 0}
          <p class="muted">
            {rangeCount === 0
              ? "None of the loaded records report a minimum and maximum depth."
              : `Lines show the minimum to maximum depth for ${formatNumber(rangeCount)} of ${formatNumber(points.length)} records.`}
          </p>
        {/if}
      {/if}
      {#if belowCount > 0 && view === "bins"}
        <p class="muted">
          {formatNumber(belowCount)} records are deeper than the modelled seafloor, so some bins may be hidden. Lower the
          seafloor opacity to see them.
        </p>
      {/if}
      {#if belowCount > 0 && view === "points"}
        <label class="check"><input type="checkbox" bind:checked={showBelow} /> Records below the seafloor</label>
        <p class="muted">
          Open circles: {formatNumber(belowCount)} records deeper than the modelled seafloor, often because it is too
          coarse near coasts and steep slopes.
        </p>
      {/if}
      <button type="button" onclick={frameScene}>Reset view</button>
    {/if}

    <p class="muted scene-help">Drag to rotate, Shift-drag to move, scroll to zoom.</p>
    <p class="muted">
      Seafloor: <a href={ELEVATION_SOURCE.url} target="_blank" rel="noopener noreferrer">{ELEVATION_SOURCE.name}</a>
      (<a href={ELEVATION_SOURCE.attributionUrl} target="_blank" rel="noopener noreferrer">attribution</a>).
      Not for navigation.
    </p>
  </aside>
  <div class="scene-canvas" {@attach createDeck}></div>
</section>

<style>
  .scene {
    position: absolute;
    inset: 0;
    z-index: 4;
    display: flex;
    background: #eef3f6;
  }

  .scene-panel {
    width: 300px;
    flex: none;
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 14px;
    overflow: auto;
    background: #fff;
    border-right: 1px solid var(--line);
  }

  .scene-panel > * { flex: none; }

  .scene-panel h2 { margin: 6px 0 0; font-size: 14px; font-weight: 600; }

  .scene-panel p { margin: 0; }

  .scene-panel label { margin: 0; }

  .scene-panel .opacity-head { margin: 0; }

  .scene-help { margin-top: auto !important; }

  .segments { display: flex; }

  .segments button {
    flex: 1;
    justify-content: center;
    border-radius: 0;
  }

  .segments button:first-child { border-radius: 4px 0 0 4px; }

  .segments button:last-child { border-radius: 0 4px 4px 0; margin-left: -1px; }

  .segments button.active { background: var(--accent); border-color: var(--accent); color: #fff; }

  .bin-legend { display: grid; gap: 3px; }

  .scene-canvas {
    position: relative;
    flex: 1;
    min-width: 0;
  }

  .scene-canvas :global(.scene-tooltip) {
    white-space: pre-line;
    font-family: "Open Sans", sans-serif;
    font-size: 12px !important;
    border-radius: 4px;
  }

  @media (max-width: 700px) {
    .scene { flex-direction: column-reverse; }
    .scene-panel { width: auto; max-height: 45%; border-right: 0; border-top: 1px solid var(--line); }
  }
</style>
