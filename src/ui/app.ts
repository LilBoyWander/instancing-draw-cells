import {
  Matrix4,
  PerspectiveCamera,
} from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  createCounterbalancedOrders,
  RollingMetric,
  summarizeBenchmark,
} from '../core/metrics';
import { createSceneData } from '../core/scene';
import {
  MODE_LABELS,
  type BenchmarkResult,
  type BenchmarkRunMeasurements,
  type FrameMeasurement,
  type FrameState,
  type GeometryDetail,
  type RenderMode,
  type SceneLayout,
} from '../core/types';
import { WebGpuCaseStudyRenderer } from '../core/webgpu';

interface AppElements {
  canvas: HTMLCanvasElement;
  modeButtons: NodeListOf<HTMLButtonElement>;
  countSlider: HTMLInputElement;
  countValue: HTMLElement;
  layoutSelect: HTMLSelectElement;
  detailSelect: HTMLSelectElement;
  speedSlider: HTMLInputElement;
  speedValue: HTMLElement;
  animateToggle: HTMLInputElement;
  orbitToggle: HTMLInputElement;
  pauseToggle: HTMLInputElement;
  resetButton: HTMLButtonElement;
  stressButton: HTMLButtonElement;
  benchmarkButton: HTMLButtonElement;
  notesButton: HTMLButtonElement;
  closeDialogButton: HTMLButtonElement;
  dialog: HTMLDialogElement;
  capabilityBanner: HTMLElement;
  adapterName: HTMLElement;
  timestampSupport: HTMLElement;
  uboLimit: HTMLElement;
  storageLimit: HTMLElement;
  fps: HTMLElement;
  frameInterval: HTMLElement;
  cpuMedian: HTMLElement;
  cpuP95: HTMLElement;
  submitMedian: HTMLElement;
  gpuTime: HTMLElement;
  drawCalls: HTMLElement;
  triangles: HTMLElement;
  bufferBytes: HTMLElement;
  uploadTime: HTMLElement;
  insightTitle: HTMLElement;
  insightBody: HTMLElement;
  insightWins: HTMLElement;
  insightLoses: HTMLElement;
  insightRead: HTMLElement;
  insightDraws: HTMLElement;
  insightSource: HTMLElement;
  benchmarkStatus: HTMLElement;
  benchmarkResults: HTMLElement;
  canvasMode: HTMLElement;
  canvasObjects: HTMLElement;
  canvasDraws: HTMLElement;
}

const DEFAULT_COUNT = 3_500;
const MAX_COUNT = 15_000;
const BENCHMARK_RUNS = 4;
const BENCHMARK_SAMPLES_PER_RUN = 6;
const BENCHMARK_WARMUPS = 3;
const MODES: RenderMode[] = ['individual', 'classic', 'ubo', 'ssbo'];

const MODE_EDUCATION: Record<RenderMode, {
  title: string;
  body: string;
  wins: string;
  loses: string;
  source: string;
}> = {
  individual: {
    title: 'CPU submission scales directly with object count.',
    body: 'Geometry and pipeline state are reused, but every object still needs a dynamic uniform offset and an indexed draw command.',
    wins: 'A small number of independently changing objects need maximum per-draw flexibility.',
    loses: 'Large homogeneous sets repeat nearly identical CPU-to-GPU submission work.',
    source: 'Dynamic uniform / draw',
  },
  classic: {
    title: 'Per-instance vertex records collapse thousands of objects into three draws.',
    body: 'Transform, color, and motion values advance once per instance through a step-mode instance buffer.',
    wins: 'Instance records are compact, fixed-format, and naturally consumed as vertex attributes.',
    loses: 'Instance payloads become awkward when they grow beyond vertex attribute limits or need random shader access.',
    source: 'Vertex instance buffer',
  },
  ubo: {
    title: 'UBO mode is multi-draw batching, not one instanced submission.',
    body: 'Each draw indexes one fixed-size uniform array. The binding-size limit determines how many records fit before another buffer, bind group, and draw are required.',
    wins: 'Small or medium blocks of frequently accessed read-only parameters fit the uniform memory model.',
    loses: 'Large instance sets cross a hard binding boundary, so draw count grows in steps even though each batch uses instance_index.',
    source: 'Uniform buffer array',
  },
  ssbo: {
    title: 'A storage buffer keeps the full instance set addressable in three draws.',
    body: 'The vertex shader indexes one read-only storage array with instance_index, avoiding UBO batch limits.',
    wins: 'Large structured datasets need flexible indexing, generous capacity, or compute-generated updates.',
    loses: 'Uniform-sized data may receive better cache behavior, and storage access is not universally the cheapest path.',
    source: 'Read-only storage buffer',
  },
};

export class InstancingCaseStudyApp {
  private readonly root: HTMLDivElement;
  private elements!: AppElements;
  private renderer: WebGpuCaseStudyRenderer | null = null;
  private readonly camera = new PerspectiveCamera(44, 16 / 9, 0.1, 500);
  private controls: OrbitControls | null = null;
  private readonly viewProjection = new Matrix4();
  private mode: RenderMode = 'classic';
  private layout: SceneLayout = 'gallery';
  private detail: GeometryDetail = 'medium';
  private count = DEFAULT_COUNT;
  private animationSpeed = 1;
  private animateObjects = true;
  private autoOrbit = true;
  private paused = false;
  private lastFrame = performance.now();
  private elapsedTime = 0;
  private frameCount = 0;
  private telemetryElapsed = 0;
  private fpsFrames = 0;
  private fpsElapsed = 0;
  private currentFps = 60;
  private rebuildTimer: number | null = null;
  private uploadDuration = 0;
  private benchmarkResults: BenchmarkResult[] = [];
  private benchmarkRunning = false;
  private lastMeasurement: FrameMeasurement | null = null;
  private readonly frameIntervals = new RollingMetric();
  private readonly cpuEncode = new RollingMetric();
  private readonly cpuSubmit = new RollingMetric();

  constructor(root: HTMLDivElement) {
    this.root = root;
    this.camera.position.set(40, 31, 46);
  }

  async mount(): Promise<void> {
    this.root.innerHTML = this.renderMarkup();
    this.elements = this.captureElements();
    this.bindEvents();
    this.syncControls();

    try {
      this.renderer = await WebGpuCaseStudyRenderer.create(this.elements.canvas);
      this.controls = new OrbitControls(this.camera, this.elements.canvas);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.055;
      this.controls.target.set(0, 0, 0);
      this.controls.autoRotate = this.autoOrbit;
      this.controls.autoRotateSpeed = 0.42;
      this.controls.update();
      this.updateCapabilities();
      this.rebuildScene(true);
      requestAnimationFrame((time) => this.loop(time));
    } catch (error) {
      this.showUnsupported(error instanceof Error ? error.message : 'WebGPU initialization failed.');
    }
  }

  private bindEvents(): void {
    this.elements.modeButtons.forEach((button) => {
      button.addEventListener('click', () => {
        const mode = button.dataset.mode;
        if (mode === 'individual' || mode === 'classic' || mode === 'ubo' || mode === 'ssbo') {
          this.mode = mode;
          this.resetLiveMetrics();
          this.syncControls();
        }
      });
    });
    this.elements.countSlider.addEventListener('input', () => {
      this.count = Number.parseInt(this.elements.countSlider.value, 10);
      this.elements.countValue.textContent = this.count.toLocaleString();
      this.queueRebuild();
    });
    this.elements.layoutSelect.addEventListener('change', () => {
      const layout = this.elements.layoutSelect.value;
      if (layout === 'gallery' || layout === 'helix' || layout === 'city') {
        this.layout = layout;
        this.queueRebuild();
      }
    });
    this.elements.detailSelect.addEventListener('change', () => {
      const detail = this.elements.detailSelect.value;
      if (detail === 'low' || detail === 'medium' || detail === 'high') {
        this.detail = detail;
        this.queueRebuild();
      }
    });
    this.elements.speedSlider.addEventListener('input', () => {
      this.animationSpeed = Number.parseFloat(this.elements.speedSlider.value);
      this.elements.speedValue.textContent = `${this.animationSpeed.toFixed(1)}x`;
    });
    this.elements.animateToggle.addEventListener('change', () => {
      this.animateObjects = this.elements.animateToggle.checked;
    });
    this.elements.orbitToggle.addEventListener('change', () => {
      this.autoOrbit = this.elements.orbitToggle.checked;
      if (this.controls) {
        this.controls.autoRotate = this.autoOrbit;
      }
    });
    this.elements.pauseToggle.addEventListener('change', () => {
      this.paused = this.elements.pauseToggle.checked;
    });
    this.elements.resetButton.addEventListener('click', () => {
      this.mode = 'classic';
      this.layout = 'gallery';
      this.detail = 'medium';
      this.count = DEFAULT_COUNT;
      this.animationSpeed = 1;
      this.animateObjects = true;
      this.autoOrbit = true;
      this.paused = false;
      this.camera.position.set(40, 31, 46);
      this.controls?.target.set(0, 0, 0);
      this.controls?.update();
      this.rebuildScene(true);
      this.syncControls();
    });
    this.elements.stressButton.addEventListener('click', () => {
      this.count = Math.min(MAX_COUNT, this.count + 1_000);
      this.rebuildScene();
      this.syncControls();
    });
    this.elements.benchmarkButton.addEventListener('click', () => void this.runBenchmarkSuite());
    this.elements.notesButton.addEventListener('click', () => this.elements.dialog.showModal());
    this.elements.closeDialogButton.addEventListener('click', () => this.elements.dialog.close());
  }

  private loop(frameStart: number): void {
    if (!this.renderer) {
      return;
    }
    const frameInterval = Math.min(250, frameStart - this.lastFrame);
    this.lastFrame = frameStart;
    if (!this.paused && !this.benchmarkRunning) {
      this.elapsedTime += (frameInterval / 1000) * this.animationSpeed;
    }
    this.controls?.update(frameInterval / 1000);
    this.updateCamera();

    if (!this.benchmarkRunning) {
      const measurement = this.renderer.render(
        this.mode,
        this.createFrameState(),
        this.frameCount % 45 === 0,
      );
      this.lastMeasurement = measurement;
      this.frameIntervals.push(frameInterval);
      this.cpuEncode.push(measurement.cpuEncode);
      this.cpuSubmit.push(measurement.cpuSubmit);
      this.fpsFrames += 1;
      this.fpsElapsed += frameInterval;
      this.telemetryElapsed += frameInterval;
      if (this.fpsElapsed >= 450) {
        this.currentFps = (this.fpsFrames * 1000) / this.fpsElapsed;
        this.fpsFrames = 0;
        this.fpsElapsed = 0;
      }
      if (this.telemetryElapsed >= 180) {
        this.updateTelemetry();
        this.telemetryElapsed = 0;
      }
      this.frameCount += 1;
    }
    requestAnimationFrame((time) => this.loop(time));
  }

  private createFrameState(): FrameState {
    return {
      time: this.elapsedTime,
      viewProjection: new Float32Array(this.viewProjection.elements),
      eyePosition: new Float32Array([
        this.camera.position.x,
        this.camera.position.y,
        this.camera.position.z,
        1,
      ]),
      animate: this.animateObjects,
    };
  }

  private updateCamera(): void {
    const width = Math.max(1, this.elements.canvas.clientWidth);
    const height = Math.max(1, this.elements.canvas.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
    this.viewProjection.multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse,
    );
  }

  private queueRebuild(): void {
    if (this.rebuildTimer !== null) {
      window.clearTimeout(this.rebuildTimer);
    }
    this.rebuildTimer = window.setTimeout(() => {
      this.rebuildScene();
      this.rebuildTimer = null;
    }, 150);
  }

  private rebuildScene(resetCamera = false): void {
    if (!this.renderer) {
      return;
    }
    const startedAt = performance.now();
    const scene = createSceneData(this.count, this.layout, this.detail);
    this.renderer.setScene(scene);
    this.uploadDuration = performance.now() - startedAt;
    this.benchmarkResults = [];
    this.updateBenchmarkResults();
    this.resetLiveMetrics();
    if (resetCamera) {
      this.fitCamera();
    }
    this.syncControls();
  }

  private fitCamera(): void {
    const extent = this.layout === 'helix'
      ? 22
      : Math.ceil(Math.sqrt(this.count)) * 0.78;
    const distance = Math.max(36, Math.min(145, extent * 1.55));
    this.camera.position.set(distance * 0.72, distance * 0.52, distance);
    this.controls?.target.set(0, 0, 0);
    this.controls?.update();
  }

  private async runBenchmarkSuite(): Promise<void> {
    if (!this.renderer || this.benchmarkRunning) {
      return;
    }
    this.benchmarkRunning = true;
    this.elements.benchmarkButton.disabled = true;
    this.benchmarkResults = [];
    const previousPaused = this.paused;
    this.paused = true;
    this.elements.pauseToggle.checked = true;

    try {
      const benchmarkFrame = this.createFrameState();
      const runsByMode = new Map<RenderMode, BenchmarkRunMeasurements[]>(
        MODES.map((mode) => [mode, []]),
      );
      const baseRotation = this.frameCount % MODES.length;
      const trialOrders = createCounterbalancedOrders(MODES, BENCHMARK_RUNS, baseRotation);

      for (let runIndex = 0; runIndex < trialOrders.length; runIndex += 1) {
        const orderedModes = trialOrders[runIndex];

        for (let modeIndex = 0; modeIndex < orderedModes.length; modeIndex += 1) {
          const mode = orderedModes[modeIndex];
          this.elements.benchmarkStatus.textContent =
            `Trial ${runIndex + 1} of ${BENCHMARK_RUNS} · ${MODE_LABELS[mode]} · ` +
            `order ${modeIndex + 1} of ${orderedModes.length}`;
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

          for (let warmup = 0; warmup < BENCHMARK_WARMUPS; warmup += 1) {
            this.renderer.render(mode, benchmarkFrame);
          }
          await this.renderer.waitForQueue();

          const samples: FrameMeasurement[] = [];
          const queueTimes: number[] = [];
          for (let sample = 0; sample < BENCHMARK_SAMPLES_PER_RUN; sample += 1) {
            const measurement = this.renderer.render(mode, benchmarkFrame, true);
            const queueTime = await this.renderer.waitForQueue();
            measurement.gpuTime = await this.renderer.waitForGpuTimestamp();
            samples.push(measurement);
            queueTimes.push(queueTime);
          }
          runsByMode.get(mode)!.push({ samples, queueTimes });
          this.benchmarkResults = MODES
            .filter((candidate) => runsByMode.get(candidate)!.length > 0)
            .map((candidate) => summarizeBenchmark(candidate, runsByMode.get(candidate)!));
          this.updateBenchmarkResults();
        }
      }
      this.elements.benchmarkStatus.textContent =
        `${BENCHMARK_RUNS} counterbalanced trials × ${BENCHMARK_SAMPLES_PER_RUN} measured frames ` +
        `per mode after warmup. Camera and animation state were held fixed.`;
    } finally {
      this.paused = previousPaused;
      this.elements.pauseToggle.checked = previousPaused;
      this.elements.benchmarkButton.disabled = false;
      this.benchmarkRunning = false;
    }
  }

  private updateTelemetry(): void {
    if (!this.renderer || !this.lastMeasurement) {
      return;
    }
    this.elements.fps.textContent = `${Math.round(this.currentFps)} FPS`;
    this.elements.frameInterval.textContent = `${this.frameIntervals.median.toFixed(1)} ms`;
    this.elements.cpuMedian.textContent = `${this.cpuEncode.median.toFixed(3)} ms`;
    this.elements.cpuP95.textContent = `${this.cpuEncode.p95.toFixed(3)} ms`;
    this.elements.submitMedian.textContent = `${this.cpuSubmit.median.toFixed(3)} ms`;
    this.elements.gpuTime.textContent = this.lastMeasurement.gpuTime === null
      ? 'Unavailable'
      : `${this.lastMeasurement.gpuTime.toFixed(3)} ms`;
    this.elements.drawCalls.textContent = this.lastMeasurement.drawCalls.toLocaleString();
    this.elements.triangles.textContent = this.formatCount(this.lastMeasurement.triangles);
    this.elements.bufferBytes.textContent = this.formatBytes(
      this.renderer.getModeBufferBytes(this.mode),
    );
    this.elements.uploadTime.textContent = `${this.uploadDuration.toFixed(2)} ms`;
    this.elements.canvasDraws.textContent = this.lastMeasurement.drawCalls.toLocaleString();
  }

  private updateCapabilities(): void {
    if (!this.renderer) {
      return;
    }
    const capabilities = this.renderer.capabilities;
    this.elements.capabilityBanner.textContent =
      'WebGPU active · all four submission modes available';
    this.elements.capabilityBanner.classList.add('is-ready');
    this.elements.adapterName.textContent = capabilities.adapterName;
    this.elements.timestampSupport.textContent = capabilities.timestampQuery
      ? 'Hardware pass timestamps'
      : 'Queue completion fallback';
    this.elements.uboLimit.textContent =
      `${this.formatBytes(capabilities.maxUniformBufferBindingSize)} / ` +
      `${capabilities.uboInstancesPerBatch.toLocaleString()} instances`;
    this.elements.storageLimit.textContent =
      this.formatBytes(capabilities.maxStorageBufferBindingSize);
  }

  private updateInsight(): void {
    if (!this.renderer) {
      return;
    }
    const education = MODE_EDUCATION[this.mode];
    const draws = this.renderer.getExpectedDrawCalls(this.mode);
    this.elements.insightTitle.textContent = education.title;
    this.elements.insightBody.textContent = education.body;
    this.elements.insightWins.textContent = education.wins;
    this.elements.insightLoses.textContent = education.loses;
    this.elements.insightDraws.textContent = draws.toLocaleString();
    this.elements.insightSource.textContent = education.source;
    const uboSuffix = this.mode === 'ubo'
      ? ` Device capacity is ${this.renderer.capabilities.uboInstancesPerBatch.toLocaleString()} records per batch.`
      : '';
    this.elements.insightRead.textContent =
      `${this.count.toLocaleString()} objects across three geometry families produce ${draws.toLocaleString()} indexed draws.${uboSuffix}`;
  }

  private updateBenchmarkResults(): void {
    if (this.benchmarkResults.length === 0) {
      this.elements.benchmarkStatus.textContent =
        'Run all modes with fixed camera, scene data, geometry, and animation state.';
      this.elements.benchmarkResults.innerHTML =
        '<div class="benchmark-empty">No controlled benchmark yet.</div>';
      return;
    }
    const byCpu = [...this.benchmarkResults].sort((first, second) => first.cpuMedian - second.cpuMedian);
    const winner = byCpu[0]?.mode;
    this.elements.benchmarkResults.innerHTML = MODES.map((mode) => {
      const result = this.benchmarkResults.find((entry) => entry.mode === mode);
      if (!result) {
        return `
          <article class="benchmark-card">
            <span>${MODE_LABELS[mode]}</span>
            <strong>Pending</strong>
          </article>
        `;
      }
      return `
        <article class="benchmark-card ${winner === mode ? 'is-winner' : ''}">
          <div><span>${MODE_LABELS[mode]}</span><b>${result.drawCalls.toLocaleString()} draws</b></div>
          <strong>${result.cpuMedian.toFixed(3)} ms</strong>
          <small>${result.cpuP95.toFixed(3)} ms CPU frame p95</small>
          <dl>
            <dt>Queue med / p95</dt><dd>${result.queueMedian.toFixed(3)} / ${result.queueP95.toFixed(3)} ms</dd>
            <dt>CPU trial p95</dt><dd>${result.cpuRunP95.toFixed(3)} ms</dd>
            <dt>Queue trial p95</dt><dd>${result.queueRunP95.toFixed(3)} ms</dd>
            <dt>GPU med / p95</dt><dd>${result.gpuMedian === null || result.gpuP95 === null ? 'N/A' : `${result.gpuMedian.toFixed(3)} / ${result.gpuP95.toFixed(3)} ms`}</dd>
            <dt>Trials / frames</dt><dd>${result.runCount} / ${result.sampleCount}</dd>
          </dl>
        </article>
      `;
    }).join('');
  }

  private syncControls(): void {
    this.elements.modeButtons.forEach((button) => {
      const active = button.dataset.mode === this.mode;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    this.elements.countSlider.value = String(this.count);
    this.elements.countValue.textContent = this.count.toLocaleString();
    this.elements.layoutSelect.value = this.layout;
    this.elements.detailSelect.value = this.detail;
    this.elements.speedSlider.value = String(this.animationSpeed);
    this.elements.speedValue.textContent = `${this.animationSpeed.toFixed(1)}x`;
    this.elements.animateToggle.checked = this.animateObjects;
    this.elements.orbitToggle.checked = this.autoOrbit;
    this.elements.pauseToggle.checked = this.paused;
    this.elements.stressButton.disabled = this.count >= MAX_COUNT;
    this.elements.canvasMode.textContent = MODE_LABELS[this.mode];
    this.elements.canvasObjects.textContent = this.count.toLocaleString();
    if (this.renderer) {
      this.elements.canvasDraws.textContent =
        this.renderer.getExpectedDrawCalls(this.mode).toLocaleString();
      this.updateInsight();
      this.updateTelemetry();
    }
  }

  private resetLiveMetrics(): void {
    this.lastMeasurement = null;
    this.frameIntervals.clear();
    this.cpuEncode.clear();
    this.cpuSubmit.clear();
  }

  private showUnsupported(message: string): void {
    this.elements.capabilityBanner.textContent = `WebGPU unavailable · ${message}`;
    this.elements.capabilityBanner.classList.add('is-error');
    this.elements.canvas.parentElement?.classList.add('is-unsupported');
    this.elements.benchmarkButton.disabled = true;
  }

  private formatBytes(value: number): string {
    if (value >= 1024 * 1024) {
      return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
    }
    return `${(value / 1024).toFixed(1)} KiB`;
  }

  private formatCount(value: number): string {
    return value >= 1_000_000
      ? `${(value / 1_000_000).toFixed(2)}M`
      : value >= 1_000
        ? `${(value / 1_000).toFixed(1)}K`
        : value.toFixed(0);
  }

  private captureElements(): AppElements {
    const get = <T extends Element>(selector: string): T => {
      const element = this.root.querySelector<T>(selector);
      if (!element) {
        throw new Error(`Expected element ${selector}.`);
      }
      return element;
    };
    return {
      canvas: get<HTMLCanvasElement>('#gpu-canvas'),
      modeButtons: this.root.querySelectorAll<HTMLButtonElement>('[data-mode]'),
      countSlider: get<HTMLInputElement>('#count-slider'),
      countValue: get<HTMLElement>('#count-value'),
      layoutSelect: get<HTMLSelectElement>('#layout-select'),
      detailSelect: get<HTMLSelectElement>('#detail-select'),
      speedSlider: get<HTMLInputElement>('#speed-slider'),
      speedValue: get<HTMLElement>('#speed-value'),
      animateToggle: get<HTMLInputElement>('#animate-objects'),
      orbitToggle: get<HTMLInputElement>('#auto-orbit'),
      pauseToggle: get<HTMLInputElement>('#pause-rendering'),
      resetButton: get<HTMLButtonElement>('#reset-demo'),
      stressButton: get<HTMLButtonElement>('#stress-demo'),
      benchmarkButton: get<HTMLButtonElement>('#run-benchmark'),
      notesButton: get<HTMLButtonElement>('#study-notes'),
      closeDialogButton: get<HTMLButtonElement>('#close-dialog'),
      dialog: get<HTMLDialogElement>('#study-dialog'),
      capabilityBanner: get<HTMLElement>('#capability-banner'),
      adapterName: get<HTMLElement>('#adapter-name'),
      timestampSupport: get<HTMLElement>('#timestamp-support'),
      uboLimit: get<HTMLElement>('#ubo-limit'),
      storageLimit: get<HTMLElement>('#storage-limit'),
      fps: get<HTMLElement>('#fps'),
      frameInterval: get<HTMLElement>('#frame-interval'),
      cpuMedian: get<HTMLElement>('#cpu-median'),
      cpuP95: get<HTMLElement>('#cpu-p95'),
      submitMedian: get<HTMLElement>('#submit-median'),
      gpuTime: get<HTMLElement>('#gpu-time'),
      drawCalls: get<HTMLElement>('#draw-calls'),
      triangles: get<HTMLElement>('#triangles'),
      bufferBytes: get<HTMLElement>('#buffer-bytes'),
      uploadTime: get<HTMLElement>('#upload-time'),
      insightTitle: get<HTMLElement>('#insight-title'),
      insightBody: get<HTMLElement>('#insight-body'),
      insightWins: get<HTMLElement>('#insight-wins'),
      insightLoses: get<HTMLElement>('#insight-loses'),
      insightRead: get<HTMLElement>('#insight-read'),
      insightDraws: get<HTMLElement>('#insight-draws'),
      insightSource: get<HTMLElement>('#insight-source'),
      benchmarkStatus: get<HTMLElement>('#benchmark-status'),
      benchmarkResults: get<HTMLElement>('#benchmark-results'),
      canvasMode: get<HTMLElement>('#canvas-mode'),
      canvasObjects: get<HTMLElement>('#canvas-objects'),
      canvasDraws: get<HTMLElement>('#canvas-draws'),
    };
  }

  private renderMarkup(): string {
    return `
      <main class="shell">
        <header class="hero">
          <div class="hero__copy">
            <div class="case-mark">05</div>
            <div>
              <div class="eyebrow">GPU architecture / Case study 005</div>
              <h1>Instancing <span>vs Draw Calls</span></h1>
              <div class="hero__subtitle">One scene. Four submission strategies. Device limits exposed.</div>
              <p>A rigorous WebGPU study of CPU submission pressure, instance-data delivery, uniform-buffer batching, and storage-buffer scale.</p>
              <div class="hero__proof"><span>WebGPU</span><span>Three.js camera + geometry</span><span>WGSL</span><span>GPU timestamps</span></div>
            </div>
          </div>
          <div class="hero__actions">
            <button class="button button--primary" id="run-benchmark" type="button">Run benchmark suite</button>
            <button class="button" id="study-notes" type="button">Study notes</button>
          </div>
        </header>

        <div class="capability-banner" id="capability-banner">Requesting a high-performance WebGPU adapter...</div>

        <section class="workspace">
          <section class="stage">
            <div class="stage__toolbar">
              <div><div class="stage__path">demo / gpu-submission-pipeline</div><h2>Live object gallery</h2><p>Orbit, zoom, stress the scene, and compare the same packed records.</p></div>
              <div class="stage__actions"><button class="button" id="reset-demo" type="button">Reset</button><button class="button button--accent" id="stress-demo" type="button">Stress +1K</button></div>
            </div>

            <div class="mode-switch">
              <button data-mode="individual" type="button"><b>Individual draws</b><small>Dynamic uniform + draw/object</small></button>
              <button class="is-active" data-mode="classic" type="button"><b>Vertex instancing</b><small>stepMode: instance</small></button>
              <button data-mode="ubo" type="button"><b>UBO batches</b><small>Uniform array / limited capacity</small></button>
              <button data-mode="ssbo" type="button"><b>SSBO instancing</b><small>Read-only storage array</small></button>
            </div>

            <section class="insight">
              <div class="insight__main"><div class="panel__kicker">Key insight / current mode</div><h3 id="insight-title"></h3><p id="insight-body"></p></div>
              <div class="insight__signal"><span>Encoded draws</span><strong id="insight-draws">-</strong></div>
              <div class="insight__signal"><span>Instance source</span><strong id="insight-source">-</strong></div>
              <div class="lesson-strip"><div><span>Wins when</span><p id="insight-wins"></p></div><div><span>Loses when</span><p id="insight-loses"></p></div><div class="lesson-strip__read"><span>Read this scene</span><p id="insight-read"></p></div></div>
            </section>

            <div class="canvas-shell">
              <canvas id="gpu-canvas" aria-label="WebGPU instancing comparison"></canvas>
              <div class="canvas-hud">
                <div><span>Mode</span><strong id="canvas-mode">Vertex instancing</strong></div>
                <i></i><div><span>Objects</span><strong id="canvas-objects">${DEFAULT_COUNT.toLocaleString()}</strong></div>
                <i></i><div><span>Draws</span><strong id="canvas-draws">3</strong></div>
              </div>
              <div class="unsupported-copy"><strong>WebGPU required</strong><span>This case study needs a current WebGPU-capable browser and adapter.</span></div>
            </div>
            <div class="stage-foot"><span><b>Camera</b> drag to orbit · wheel to zoom · right-drag to pan</span><span>Animation is shader-driven and identical across modes</span></div>
          </section>

          <aside class="sidebar">
            <section class="panel panel--telemetry">
              <div class="panel__header"><div><div class="panel__kicker">Live telemetry</div><h3>Submission health</h3></div><output id="fps">60 FPS</output></div>
              <div class="metric metric--wide"><span>Frame interval median</span><strong id="frame-interval">-</strong></div>
              <div class="metric-grid"><div class="metric"><span>CPU encode median</span><strong id="cpu-median">-</strong></div><div class="metric"><span>CPU encode p95</span><strong id="cpu-p95">-</strong></div><div class="metric"><span>queue.submit call</span><strong id="submit-median">-</strong></div><div class="metric"><span>GPU pass timestamp</span><strong id="gpu-time">-</strong></div></div>
            </section>

            <section class="panel">
              <div class="panel__header"><div><div class="panel__kicker">Workload</div><h3>Scene complexity</h3></div></div>
              <div class="control-stack">
                <label class="range-row"><span><b>Object count</b><small>Same records consumed by every mode</small></span><output id="count-value">${DEFAULT_COUNT.toLocaleString()}</output><input id="count-slider" type="range" min="250" max="${MAX_COUNT}" step="250" value="${DEFAULT_COUNT}" /></label>
                <label class="select-row"><span><b>Formation</b><small>Changes spatial distribution, not renderer semantics</small></span><select id="layout-select"><option value="gallery">Wave gallery</option><option value="helix">Vertical helix</option><option value="city">Dense city</option></select></label>
                <label class="select-row"><span><b>Geometry detail</b><small>Changes triangle pressure independently of draw count</small></span><select id="detail-select"><option value="low">Low</option><option value="medium" selected>Medium</option><option value="high">High</option></select></label>
                <label class="range-row"><span><b>Animation speed</b><small>Runs in the shared vertex shader</small></span><output id="speed-value">1.0x</output><input id="speed-slider" type="range" min="0.2" max="2.5" step="0.1" value="1" /></label>
              </div>
            </section>

            <section class="panel">
              <div class="panel__header"><div><div class="panel__kicker">Current frame</div><h3>Work submitted</h3></div></div>
              <dl class="stats-grid"><dt>Draw calls</dt><dd id="draw-calls">-</dd><dt>Triangles</dt><dd id="triangles">-</dd><dt>Mode buffers</dt><dd id="buffer-bytes">-</dd><dt>Scene rebuild + upload</dt><dd id="upload-time">-</dd></dl>
            </section>

            <section class="panel">
              <div class="panel__header"><div><div class="panel__kicker">Device reality</div><h3>Adapter limits</h3></div></div>
              <dl class="stats-grid stats-grid--wrap"><dt>Adapter</dt><dd id="adapter-name">-</dd><dt>GPU timing</dt><dd id="timestamp-support">-</dd><dt>UBO binding / batch</dt><dd id="ubo-limit">-</dd><dt>Storage binding</dt><dd id="storage-limit">-</dd></dl>
            </section>
          </aside>
        </section>

        <section class="inspect-bar">
          <div><div class="panel__kicker">Inspect</div><h3>Motion and camera</h3><p>These affect presentation, not the packed scene or benchmark mode contract.</p></div>
          <label class="compact-toggle"><span><b>Object animation</b><small>Shader rotation + bob</small></span><span class="switch"><input id="animate-objects" type="checkbox" checked /><i></i></span></label>
          <label class="compact-toggle"><span><b>Auto orbit</b><small>Three.js OrbitControls</small></span><span class="switch"><input id="auto-orbit" type="checkbox" checked /><i></i></span></label>
          <label class="compact-toggle"><span><b>Pause timeline</b><small>Rendering and camera remain live</small></span><span class="switch"><input id="pause-rendering" type="checkbox" /><i></i></span></label>
        </section>

        <section class="benchmark">
          <div class="benchmark__intro"><div class="eyebrow">Controlled method race</div><h2>Measure submission, then wait for the queue.</h2><p id="benchmark-status">Run all modes with fixed camera, scene data, geometry, and animation state.</p><div class="audit-note"><b>Measurement boundary</b><span>Four trials rotate mode order so every strategy occupies every order position once. Each mode warms up before sampling. CPU encode measures command creation through encoder.finish; queue completion and GPU timestamps remain separate boundaries.</span></div></div>
          <div class="benchmark-grid" id="benchmark-results"><div class="benchmark-empty">No controlled benchmark yet.</div></div>
        </section>

        <section class="terms">
          <div><div class="eyebrow">Terms in the pipeline</div><h2>Same pixels, different data paths.</h2></div>
          <article><span>Draw call</span><p>One encoded command describing geometry, instances, and pipeline state. Thousands of tiny draws can pressure CPU submission before GPU arithmetic becomes difficult.</p></article>
          <article><span>Vertex instancing</span><p>Per-instance vertex records advance once per instance. In WebGL this is configured with vertexAttribDivisor; WebGPU expresses it as stepMode "instance".</p></article>
          <article><span>UBO</span><p>A uniform buffer block optimized for small read-only parameter sets. This mode is multi-draw batching: binding-size limits force another buffer, binding, and draw for each full block.</p></article>
          <article><span>SSBO</span><p>OpenGL terminology for shader storage. This WebGPU implementation uses the equivalent read-only storage-buffer address space.</p></article>
        </section>

        <footer class="footer"><span>Case study 005 · GPU submission and instance-data architecture</span><span>WebGPU required for an honest first-class storage-buffer comparison</span></footer>

        <dialog class="dialog" id="study-dialog">
          <div class="dialog__body"><div class="panel__kicker">Study notes</div><h3>What is and is not being compared</h3><p>All modes use one WebGPU device, identical WGSL lighting, the same camera matrices, the same geometry buffers, and the same 64-byte instance records.</p><ul><li>The baseline still reuses pipelines, geometry, and one dynamic uniform allocation; it is naive in draw count, not intentionally sabotaged.</li><li>Classic instancing uses a per-instance vertex buffer, the WebGPU equivalent of divisor-based attributes.</li><li>UBO mode is uniform-array batching across real device-sized buffers, bind groups, and draws; it is not presented as a one-draw instancing technique.</li><li>SSBO mode uses a true read-only storage buffer, not a texture pretending to be one.</li><li>The benchmark snapshots one camera and animation state for every trial, then rotates mode order across four trials.</li><li>Queue-completion time is a synchronization measurement, not pure GPU execution time.</li><li>GPU timestamps may be unavailable for privacy, implementation, or adapter reasons.</li></ul></div>
          <div class="dialog__actions"><button class="button" id="close-dialog" type="button">Close</button></div>
        </dialog>
      </main>
    `;
  }
}
