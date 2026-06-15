# Case Study 005: Instancing vs Draw Calls

An audited WebGPU comparison of four ways to submit the same varied 3D scene:

1. Individual indexed draw calls
2. Per-instance vertex attributes
3. Uniform-buffer object (UBO) batches
4. Shader-storage buffer object (SSBO) instancing

The study holds the device, camera, geometry, shaders, lighting, object records,
and animation state constant. The variable under study is how instance data
reaches the shader and how many commands the CPU must encode.

## Why WebGPU

WebGL 2 supports uniform buffers and divisor-based vertex instancing, but it
does not expose native shader storage buffers. Comparing a WebGL baseline
against a separate WebGPU storage-buffer implementation would mix submission
strategy with API and driver differences.

This case study therefore uses one raw WebGPU backend for every mode. Three.js
provides camera controls, matrix math, color utilities, and geometry generation;
it does not submit the measured draw calls.

The terminology maps as follows:

| Study label | Concrete WebGPU mechanism | Closest OpenGL/WebGL term |
| --- | --- | --- |
| Individual draws | Dynamic uniform offset plus one indexed draw per object | Per-object uniforms |
| Vertex instancing | Vertex buffer with `stepMode: "instance"` | `vertexAttribDivisor` |
| UBO batches | Fixed-size uniform-buffer array, split at the device limit | Uniform buffer object |
| SSBO instancing | Read-only runtime-sized storage-buffer array | Shader storage buffer object |

## What Each Mode Proves

### Individual draws

The baseline reuses pipelines, geometry buffers, bind groups, and a single
aligned uniform allocation. It is intentionally expensive only where the
method is inherently expensive: JavaScript records one indexed draw command
per object.

It wins when object count is low, state is highly irregular, or implementation
simplicity matters more than submission throughput. It loses when thousands of
otherwise compatible objects force the CPU to repeat nearly identical work.

### Vertex instancing

Each 64-byte instance record is supplied through an instance-rate vertex
buffer. The renderer issues one draw per geometry family.

It is often the most portable and direct choice for compact per-instance data.
Its practical limits are vertex attribute count, stride, and layouts that become
awkward when instance records grow or vary substantially.

### UBO batches

Instance records live in actual uniform buffers. The generated WGSL array size
and batch size derive from the adapter's `maxUniformBufferBindingSize`, capped
at 1,024 records so the educational workload remains reasonable.

UBOs are useful for small, frequently read, uniformly structured data. They
lose scale because binding sizes are limited, forcing additional buffers,
bind groups, and draw calls as the scene grows. This mode is deliberately
described as multi-draw uniform batching, not as a one-draw instancing
technique. `instance_index` selects a record inside each batch, but crossing a
batch boundary still requires another submission command.

### SSBO instancing

All records live in one read-only storage buffer. The shader indexes the
runtime-sized array with `instance_index`, and the renderer submits one draw per
geometry family.

Storage buffers scale to larger datasets and avoid UBO batch boundaries. They
are not automatically fastest: storage access, hardware, data locality, and
the surrounding workload still determine the result.

## Scene Contract

Every generated object has one packed 64-byte record:

| Field | Contents |
| --- | --- |
| `positionScale` | World position and uniform scale |
| `rotationPhase` | Euler rotation and animation phase |
| `colorMaterial` | Base color and material response |
| `motion` | Bob, spin, and pulse parameters |

The scene includes boxes, low-poly spheres, and cones. Gallery, helix, and city
layouts use deterministic generation so changing submission mode never changes
the workload. Geometry detail and object count are explicit controls.

## Measurement Contract

Live telemetry uses rolling windows. The controlled benchmark snapshots one
camera and animation state, then runs four trials. Mode order rotates once per
trial, so every strategy occupies every execution-order position exactly once.
Each mode performs three warm-up frames and records six samples per trial, for
24 measured frames per mode.

| Metric | Exact boundary |
| --- | --- |
| Draw calls | Indexed draw commands encoded for the selected mode |
| CPU encode | `performance.now()` around command encoder creation, render-pass recording, and `encoder.finish()` |
| Submit call | Synchronous duration of `device.queue.submit()` |
| Queue completion | Time from submission until `queue.onSubmittedWorkDone()` resolves |
| GPU timestamp | Difference between render-pass start/end timestamp queries, when supported |
| Buffer memory | Bytes allocated for mode-specific instance delivery |

Result cards report the median and p95 across all measured frames, plus the p95
of per-trial medians. The latter makes run-to-run instability visible instead
of hiding it inside one pooled sample set. Percentiles use linear interpolation.

Important limitations:

- CPU encode is browser-side JavaScript and WebGPU command creation. It cannot
  isolate hidden browser, validation, driver, or operating-system work.
- `queue.submit()` duration is not GPU execution time.
- Queue completion includes outstanding queue work and synchronization cost.
- GPU timestamps measure the render pass, not display, compositing, or total
  end-to-end latency.
- Browser privacy and adapter policy may make timestamp queries unavailable.
- Small sub-millisecond values are noisy. Prefer medians, p95, larger scenes,
  and repeated runs over a single frame.
- Results describe the current browser, adapter, driver, power state, and scene.
  They are evidence, not universal rankings.

## Architecture

```text
src/
├── core/
│   ├── metrics.ts       # rolling metrics and benchmark summaries
│   ├── planning.ts      # independently testable draw/memory calculations
│   ├── scene.ts         # deterministic geometry and instance generation
│   ├── types.ts         # shared contracts
│   └── webgpu.ts        # device, resources, pipelines, and measurement
├── renderers/
│   ├── individual.ts    # one draw per object
│   ├── instanced.ts     # instance-rate vertex records
│   ├── ubo.ts           # uniform-buffer batching
│   ├── ssbo.ts          # storage-buffer instancing
│   └── shaders.ts       # mode-specific WGSL data access, shared shading
├── ui/
│   └── app.ts           # controls, telemetry, insights, benchmark race
├── main.ts
└── style.css
```

## Run It

Requirements:

- Node.js 20 or newer
- A current browser with WebGPU enabled
- A compatible GPU adapter

```bash
npm install
npm run dev
```

Quality checks:

```bash
npm test
npm run check
npm run build
```

## Audit Notes

- The controlled comparison uses the same WebGPU device and render pipeline
  structure for every mode.
- Scene generation is deterministic and tested.
- Geometry groups are contiguous, allowing every mode to draw identical ranges.
- Draw-call and allocation calculations are unit tested independently of a GPU.
- Renderer command tests verify bind offsets, geometry ranges, instance ranges,
  and draw counts for all four submission strategies.
- The unsupported-browser state remains readable and explains why WebGPU is
  required rather than silently substituting a weaker implementation.
