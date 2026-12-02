<script>
  import { onMount, untrack } from "svelte";
  import DataView from "./components/DataView.svelte";
  import MapView from "./components/MapView.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import { app, applyCriteria, close3d, criteriaKey, hydrate, toast } from "./lib/state.svelte.js";

  let booted = $state(false);

  // deck.gl is only downloaded when someone opens the 3D view.
  const loadOcean3D = () => import("./components/Ocean3D.svelte");

  $effect(() => {
    criteriaKey(app.criteria);
    if (!booted) return;
    // Layer writes must not retrigger this effect, or each taxon pick loops for several seconds.
    untrack(() => applyCriteria());
  });

  onMount(async () => {
    try {
      await hydrate();
    } catch (error) {
      console.error(error);
      toast("Could not open this link");
    }
    booted = true;
  });
</script>

<div class="shell">
  <MapView />
  <Sidebar ready={booted} />
  {#if !app.mapMode}
    <DataView />
  {/if}
  {#if app.scene}
    {#await loadOcean3D()}
      <p class="scene-loading" role="status">Loading 3D view…</p>
    {:then { default: Ocean3D }}
      <Ocean3D scene={app.scene} />
    {:catch}
      <div class="scene-loading" role="alert">
        Could not load the 3D view.
        <button type="button" onclick={close3d}>Back to map</button>
      </div>
    {/await}
  {/if}
  {#if app.toast}
    <p class="toast" role="status">{app.toast}</p>
  {/if}
</div>
