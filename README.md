<div align="center">
  <img src="./public/favicon.svg" width="76" height="76" alt="Instancing vs Draw Calls logo" />

  <sub>CASE STUDY 005 · GPU SUBMISSION ARCHITECTURE</sub>

  # Instancing vs Draw Calls

  **One scene. Four data paths. Device limits exposed.**

  An audited WebGPU case study comparing individual draws, vertex instancing,
  uniform-buffer batching, and storage-buffer instancing on the same animated
  3D workload.

  [![WebGPU](https://img.shields.io/badge/WebGPU-Raw_API-005A9C?style=flat-square&logo=webgpu&logoColor=white)](https://www.w3.org/TR/webgpu/)
  [![WGSL](https://img.shields.io/badge/WGSL-Vertex_+_Fragment-243B53?style=flat-square)](https://www.w3.org/TR/WGSL/)
  [![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
  [![Three.js](https://img.shields.io/badge/Three.js-Geometry_+_Camera-000000?style=flat-square&logo=threedotjs&logoColor=white)](https://threejs.org/)
  [![Vite](https://img.shields.io/badge/Vite-8.x-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
  [![Vitest](https://img.shields.io/badge/Vitest-11_tests-6E9F18?style=flat-square&logo=vitest&logoColor=white)](https://vitest.dev/)
  [![Node](https://img.shields.io/badge/Node-%E2%89%A520-339933?style=flat-square&logo=nodedotjs&logoColor=white)](https://nodejs.org/)

  [Overview](#why-this-study-exists) · [Strategies](#the-four-strategies) · [Benchmark](#benchmark-method) · [Architecture](#architecture) · [Run locally](#run-locally)
</div>

---

## The Question

**When thousands of objects share geometry and shaders, how much does the
instance-data path change CPU submission cost, draw count, memory use, and GPU
work?**

The application answers that question interactively with raw WebGPU command
encoding, deterministic scene generation, adapter-aware limits, live telemetry,
and a counterbalanced benchmark suite.

## At a Glance

| | |
| --- | --- |
| **Rendering API** | WebGPU |
| **Compared strategies** | Individual draws, vertex instancing, UBO batches, SSBO instancing |
| **Workload** | 250-15,000 animated boxes, spheres, and cones |
| **Controlled variables** | Device, scene, geometry, shaders, camera, lighting, animation state |
| **Primary measurements** | CPU encode, submit call, queue completion, GPU timestamp, draw count, buffer memory |
| **Benchmark design** | 4 counterbalanced trials, 3 warm-ups per mode, 24 measured frames per mode |
| **Validation** | Unit, aggregation, UI-shell, and renderer command-contract tests |

## Why This Study Exists

Instancing is often summarized as "fewer draw calls," but that leaves out the
architectural choice behind those calls. Per-object data can arrive as dynamic
uniforms, instance-rate vertex attributes, bounded uniform arrays, or
runtime-sized storage arrays. Each path has different limits and submission
behavior.

This case study keeps the visible workload constant and changes only that data
delivery strategy.

```mermaid
flowchart LR
    Scene["Deterministic scene<br/>64-byte records"]
    Frame["Shared frame state<br/>camera + time + lighting"]
    Mode{"Submission strategy"}

    Scene --> Mode
    Frame --> Mode
    Mode --> Individual["Dynamic uniform<br/>one draw per object"]
    Mode --> Vertex["Instance vertex buffer<br/>one draw per geometry"]
    Mode --> UBO["Uniform-array batches<br/>device-limited draws"]
    Mode --> SSBO["Read-only storage array<br/>one draw per geometry"]

    Individual --> Pass["Shared WGSL shading<br/>shared render target"]
    Vertex --> Pass
    UBO --> Pass
    SSBO --> Pass
```

## The Four Strategies

| Mode | WebGPU mechanism | Draw shape | Best fit | Main constraint |
| --- | --- | ---: | --- | --- |
| **Individual draws** | Dynamic uniform offset plus one indexed draw per object | Object count | Small or highly irregular sets | CPU command encoding scales directly with object count |
| **Vertex instancing** | Vertex buffer with `stepMode: "instance"` | Geometry-family count | Compact, fixed-format records | Vertex attribute count, stride, and layout flexibility |
| **UBO batches** | Fixed-size uniform array split into device-sized buffers | Geometry batches | Small, frequently read parameter blocks | `maxUniformBufferBindingSize` forces more buffers, bindings, and draws |
| **SSBO instancing** | Read-only runtime-sized storage-buffer array | Geometry-family count | Large structured datasets and flexible indexing | Storage access is not automatically the fastest path on every device |

### Individual Draws

The baseline is intentionally realistic rather than artificially slow. It
reuses pipelines, geometry buffers, bind groups, and one aligned uniform
allocation. The expensive part is inherent to the method: JavaScript records
one dynamic offset and one indexed draw for every object.

### Vertex Instancing

Each object contributes one 64-byte record through an instance-rate vertex
buffer. Every geometry family is submitted once, making this the direct WebGPU
equivalent of divisor-based vertex attributes.

### UBO Batches

Each draw indexes a fixed-size uniform array. The array capacity comes from the
adapter's real `maxUniformBufferBindingSize`, with an educational cap of 1,024
records.

This is deliberately presented as **multi-draw uniform batching**, not as a
single-draw instancing technique. Crossing a batch boundary requires another
buffer, bind group, and draw command.

### SSBO Instancing

All instance records live in one read-only storage buffer. The vertex shader
uses `instance_index`, while `firstInstance` selects each geometry family's
contiguous record range. The result is one draw per geometry family without UBO
batch boundaries.

## Fair-Comparison Contract

> [!IMPORTANT]
> The benchmark changes the instance-data delivery strategy. It does not change
> the scene, shading workload, camera, geometry, or device between modes.

Every mode uses:

- The same WebGPU adapter, device, canvas, color target, and depth target
- The same boxes, low-poly spheres, cones, index buffers, and triangle counts
- The same deterministic object transforms, colors, and animation parameters
- The same frame uniforms, camera matrices, lighting, and WGSL shading logic
- The same packed 64-byte instance schema

Three.js is limited to geometry generation, camera math, color utilities, and
`OrbitControls`. It does **not** submit the measured draw calls.

### Instance Record

| Field | Type | Purpose |
| --- | --- | --- |
| `positionScale` | `vec4f` | World position and uniform scale |
| `rotationPhase` | `vec4f` | Euler rotation and animation phase |
| `colorMaterial` | `vec4f` | Base color and material response |
| `motion` | `vec4f` | Bob, spin, and pulse parameters |

The four `vec4f` fields total 16 floats, or 64 bytes per object.

## Benchmark Method

The live dashboard is useful for exploration. The controlled suite is designed
for comparison.

1. Snapshot one camera matrix, animation time, and scene state.
2. Run four trials.
3. Rotate mode order each trial so every strategy occupies every order position.
4. Execute three unmeasured warm-up frames before sampling each mode.
5. Record six synchronized samples per mode per trial.
6. Report pooled frame statistics and per-trial stability.

That produces **24 measured frames per mode** without allowing the camera or
animation state to drift between strategies.

> [!NOTE]
> Queue completion deliberately synchronizes each sample. That makes modes
> easier to compare, but it is not representative of a normal asynchronous
> render loop.

### Measurement Boundaries

| Metric | Boundary |
| --- | --- |
| **Draw calls** | Indexed draw commands encoded for the selected strategy |
| **CPU encode** | Command encoder creation through render-pass recording and `encoder.finish()` |
| **Submit call** | Synchronous duration of `device.queue.submit()` |
| **Queue completion** | Submission until `queue.onSubmittedWorkDone()` resolves |
| **GPU timestamp** | Render-pass start/end timestamp delta when the adapter exposes `timestamp-query` |
| **Mode buffers** | Geometry, frame, and strategy-specific GPU buffer allocation |

Result cards show:

- Median and p95 across all measured frames
- P95 of per-trial medians to expose run-to-run instability
- Draw count, sample count, and available GPU timing

Percentiles use linear interpolation.

## Reading the Results

The benchmark is intended to reveal trends, not manufacture a universal
winner.

- High **CPU encode** time usually exposes command-submission pressure.
- High **queue completion** can include synchronization and outstanding work; it
  is not a pure GPU execution measurement.
- **GPU timestamps** cover the render pass, not presentation, compositing, or
  end-to-end frame latency.
- UBO draw count changes in steps as geometry groups cross device-sized batch
  boundaries.
- SSBO scale and flexibility do not guarantee lower latency than vertex
  attributes on every architecture.
- Sub-millisecond browser measurements are noisy. Prefer larger scenes,
  medians, p95, and repeated suites.

Results describe the current browser, adapter, driver, power state, and
workload. They are evidence for reasoning, not portable hardware rankings.

> [!TIP]
> Start with a larger object count, run the full suite more than once, and read
> CPU encode, queue completion, GPU time, and draw count together. A single
> fastest number rarely explains why a strategy won.

## Interactive Controls

- Scale the scene from 250 to 15,000 objects
- Switch among gallery, helix, and city layouts
- Change geometry detail independently of object count
- Toggle shader-driven object animation and camera orbit
- Inspect live draw count, triangle count, buffer allocation, and timing
- Run the controlled benchmark without changing the current scene
- Inspect the adapter's UBO capacity, storage limit, and timestamp support

## Architecture

```text
src/
|-- core/
|   |-- metrics.ts       # rolling metrics, percentiles, trial aggregation
|   |-- planning.ts      # draw-count and allocation calculations
|   |-- scene.ts         # deterministic geometry and instance generation
|   |-- types.ts         # shared benchmark and renderer contracts
|   `-- webgpu.ts        # device, resources, pipelines, and measurement
|-- renderers/
|   |-- individual.ts    # one dynamic-uniform draw per object
|   |-- instanced.ts     # instance-rate vertex records
|   |-- ubo.ts           # device-limited uniform-array batches
|   |-- ssbo.ts          # runtime-sized read-only storage array
|   |-- shaders.ts       # mode-specific access with shared shading
|   `-- types.ts         # command-encoding contracts
|-- ui/
|   `-- app.ts           # controls, telemetry, education, benchmark suite
|-- main.ts
`-- style.css
```

The renderer-specific modules only encode their submission strategy. Device
setup, frame state, geometry resources, pipelines, and measurement boundaries
remain centralized so the comparison cannot silently diverge.

## Run Locally

### Requirements

- Node.js 20 or newer
- A current browser with WebGPU enabled
- A compatible GPU adapter

```bash
npm install
npm run dev
```

Open the local URL printed by Vite.

### Quality Checks

```bash
npm test
npm run check
npm run build
```

| Command | Purpose |
| --- | --- |
| `npm test` | Run the Vitest suite |
| `npm run check` | Type-check without emitting files |
| `npm run build` | Type-check and produce the Vite production bundle |
| `npm run preview` | Serve the production build locally |

## Test Coverage

> [!NOTE]
> The tests validate scene determinism, statistical aggregation, and the
> encoded WebGPU command contract. They do not substitute for cross-adapter
> pixel validation.

The automated suite verifies:

- Deterministic scene generation and contiguous geometry ranges
- One 64-byte record per generated object
- Draw-count and buffer-allocation planning for every mode
- Counterbalanced trial ordering
- Interpolated percentile and multi-trial aggregation behavior
- Dynamic uniform offsets for individual draws
- Vertex-buffer offsets for classic instancing
- `firstInstance` ranges for storage-buffer instancing
- Bind and draw count for every UBO batch
- A readable unsupported-browser state when WebGPU is unavailable

These tests validate the benchmark's data and command contracts. They do not
claim pixel-perfect GPU output validation across browsers or adapters.

## Known Limits

- Browser and driver internals remain outside the JavaScript measurement
  boundary.
- GPU timestamp queries may be unavailable because of browser, privacy, or
  adapter policy.
- Queue completion deliberately synchronizes the benchmark and should not be
  interpreted as normal frame-loop behavior.
- The study compares static instance data delivery. It does not yet benchmark
  per-frame instance uploads, compute-generated records, culling, indirect
  draws, or bindless resource strategies.

## Terminology

WebGL 2 supports divisor-based vertex instancing and uniform buffers, but it
does not expose native shader storage buffers. Using one WebGPU backend avoids
mixing submission strategy with API and driver differences.

| Study term | WebGPU implementation | OpenGL/WebGL analogue |
| --- | --- | --- |
| Individual draws | Dynamic uniform offset | Per-object uniforms |
| Vertex instancing | `stepMode: "instance"` | `vertexAttribDivisor` |
| UBO batches | Uniform-buffer array | Uniform buffer object |
| SSBO instancing | `var<storage, read>` array | Shader storage buffer object |

---

**Case Study 005** focuses on GPU submission architecture: same scene, same
shading, different paths from object data to draw commands.
