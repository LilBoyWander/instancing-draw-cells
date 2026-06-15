import { estimateSceneTriangles } from './scene';
import { calculateDrawCalls } from './planning';
import {
  INSTANCE_BYTES,
  type FrameMeasurement,
  type FrameState,
  type RenderMode,
  type RendererCapabilities,
  type SceneData,
} from './types';
import { encodeClassicInstancing } from '../renderers/instanced';
import { encodeIndividualDraws } from '../renderers/individual';
import { createShader } from '../renderers/shaders';
import { encodeSsboInstancing } from '../renderers/ssbo';
import type { GpuGeometry, RenderEncodingContext, UboBatch } from '../renderers/types';
import { encodeUboBatches } from '../renderers/ubo';

interface ModeResources {
  pipeline: GPURenderPipeline;
  objectBindGroup?: GPUBindGroup;
  uniformStride?: number;
  instanceBuffer?: GPUBuffer;
  storageBindGroup?: GPUBindGroup;
  uboBatches?: Map<string, UboBatch[]>;
  ownedBuffers: GPUBuffer[];
  bufferBytes: number;
}

const FRAME_UNIFORM_BYTES = 96;
const DEPTH_FORMAT: GPUTextureFormat = 'depth24plus';

function alignTo(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}

function createBuffer(
  device: GPUDevice,
  data: ArrayBufferView,
  usage: GPUBufferUsageFlags,
  label: string,
): GPUBuffer {
  const size = alignTo(data.byteLength, 4);
  const buffer = device.createBuffer({
    label,
    size,
    usage,
    mappedAtCreation: true,
  });
  const mapped = new Uint8Array(buffer.getMappedRange());
  mapped.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  buffer.unmap();
  return buffer;
}

export class WebGpuCaseStudyRenderer {
  readonly capabilities: RendererCapabilities;

  private readonly canvas: HTMLCanvasElement;
  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private readonly format: GPUTextureFormat;
  private readonly frameBuffer: GPUBuffer;
  private readonly frameBindGroup: GPUBindGroup;
  private readonly frameBindGroupLayout: GPUBindGroupLayout;
  private readonly modeResources = new Map<RenderMode, ModeResources>();
  private geometries: GpuGeometry[] = [];
  private geometryBuffers: GPUBuffer[] = [];
  private scene: SceneData | null = null;
  private depthTexture: GPUTexture | null = null;
  private depthView: GPUTextureView | null = null;
  private timestampQuerySet: GPUQuerySet | null = null;
  private timestampResolveBuffer: GPUBuffer | null = null;
  private timestampReadBuffer: GPUBuffer | null = null;
  private timestampPending = false;
  private lastGpuTime: number | null = null;
  private frameCounter = 0;

  private constructor(
    canvas: HTMLCanvasElement,
    adapter: GPUAdapter,
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat,
  ) {
    this.canvas = canvas;
    this.device = device;
    this.context = context;
    this.format = format;

    const uboInstancesPerBatch = Math.max(
      1,
      Math.min(1024, Math.floor(device.limits.maxUniformBufferBindingSize / INSTANCE_BYTES)),
    );
    this.capabilities = {
      adapterName: adapter.info?.description || adapter.info?.device || 'WebGPU adapter',
      maxUniformBufferBindingSize: device.limits.maxUniformBufferBindingSize,
      maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize,
      minUniformBufferOffsetAlignment: device.limits.minUniformBufferOffsetAlignment,
      timestampQuery: device.features.has('timestamp-query'),
      uboInstancesPerBatch,
    };

    this.frameBindGroupLayout = device.createBindGroupLayout({
      label: 'Frame bind group layout',
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', minBindingSize: FRAME_UNIFORM_BYTES },
      }],
    });
    this.frameBuffer = device.createBuffer({
      label: 'Frame uniforms',
      size: FRAME_UNIFORM_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    this.frameBindGroup = device.createBindGroup({
      label: 'Frame bind group',
      layout: this.frameBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: this.frameBuffer } }],
    });

    if (this.capabilities.timestampQuery) {
      this.timestampQuerySet = device.createQuerySet({
        label: 'Frame GPU timestamps',
        type: 'timestamp',
        count: 2,
      });
      this.timestampResolveBuffer = device.createBuffer({
        label: 'Timestamp resolve',
        size: 16,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      this.timestampReadBuffer = device.createBuffer({
        label: 'Timestamp readback',
        size: 16,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
    }
  }

  static async create(canvas: HTMLCanvasElement): Promise<WebGpuCaseStudyRenderer> {
    if (!navigator.gpu) {
      throw new Error('WebGPU is unavailable in this browser.');
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) {
      throw new Error('No WebGPU adapter was available.');
    }
    const requiredFeatures: GPUFeatureName[] = adapter.features.has('timestamp-query')
      ? ['timestamp-query']
      : [];
    const device = await adapter.requestDevice({ requiredFeatures });
    const context = canvas.getContext('webgpu');
    if (!context) {
      throw new Error('Could not create a WebGPU canvas context.');
    }
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({
      device,
      format,
      alphaMode: 'opaque',
    });
    return new WebGpuCaseStudyRenderer(canvas, adapter, device, context, format);
  }

  setScene(scene: SceneData): void {
    this.scene = scene;
    this.destroySceneResources();
    this.geometries = scene.geometries.map((geometry) => {
      const vertexBuffer = createBuffer(
        this.device,
        geometry.vertices,
        GPUBufferUsage.VERTEX,
        `${geometry.name} vertices`,
      );
      const indexBuffer = createBuffer(
        this.device,
        geometry.indices,
        GPUBufferUsage.INDEX,
        `${geometry.name} indices`,
      );
      this.geometryBuffers.push(vertexBuffer, indexBuffer);
      return {
        name: geometry.name,
        vertexBuffer,
        indexBuffer,
        indexCount: geometry.indices.length,
        instanceStart: geometry.instanceStart,
        instanceCount: geometry.instanceCount,
      };
    });

    this.createModeResources(scene);
  }

  render(mode: RenderMode, frame: FrameState, requestGpuTimestamp = false): FrameMeasurement {
    if (!this.scene) {
      throw new Error('Scene data has not been uploaded.');
    }
    this.resize();
    const resources = this.modeResources.get(mode);
    if (!resources || !this.depthView) {
      throw new Error(`Renderer resources for ${mode} are unavailable.`);
    }

    const frameData = new Float32Array(FRAME_UNIFORM_BYTES / Float32Array.BYTES_PER_ELEMENT);
    frameData.set(frame.viewProjection, 0);
    frameData.set(frame.eyePosition, 16);
    frameData.set([frame.time, frame.animate ? 1 : 0, 0, 0], 20);
    this.device.queue.writeBuffer(this.frameBuffer, 0, frameData);

    const captureTimestamp = Boolean(
      requestGpuTimestamp &&
      this.timestampQuerySet &&
      this.timestampResolveBuffer &&
      this.timestampReadBuffer &&
      !this.timestampPending,
    );
    const encodeStartedAt = performance.now();
    const encoder = this.device.createCommandEncoder({ label: `${mode} frame encoder` });
    const pass = encoder.beginRenderPass({
      label: `${mode} render pass`,
      colorAttachments: [{
        view: this.context.getCurrentTexture().createView(),
        clearValue: { r: 0.018, g: 0.04, b: 0.058, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
      depthStencilAttachment: {
        view: this.depthView,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      timestampWrites: captureTimestamp
        ? {
            querySet: this.timestampQuerySet!,
            beginningOfPassWriteIndex: 0,
            endOfPassWriteIndex: 1,
          }
        : undefined,
    });
    pass.setBindGroup(0, this.frameBindGroup);
    const encodingContext: RenderEncodingContext = {
      pass,
      pipeline: resources.pipeline,
      geometries: this.geometries,
      objectBindGroup: resources.objectBindGroup,
      uniformStride: resources.uniformStride,
      instanceBuffer: resources.instanceBuffer,
      storageBindGroup: resources.storageBindGroup,
      uboBatches: resources.uboBatches,
    };
    const drawCalls = mode === 'individual'
      ? encodeIndividualDraws(encodingContext)
      : mode === 'classic'
        ? encodeClassicInstancing(encodingContext)
        : mode === 'ubo'
          ? encodeUboBatches(encodingContext)
          : encodeSsboInstancing(encodingContext);
    pass.end();

    if (captureTimestamp) {
      encoder.resolveQuerySet(this.timestampQuerySet!, 0, 2, this.timestampResolveBuffer!, 0);
      encoder.copyBufferToBuffer(
        this.timestampResolveBuffer!,
        0,
        this.timestampReadBuffer!,
        0,
        16,
      );
    }
    const commandBuffer = encoder.finish();
    const cpuEncode = performance.now() - encodeStartedAt;
    const submitStartedAt = performance.now();
    this.device.queue.submit([commandBuffer]);
    const cpuSubmit = performance.now() - submitStartedAt;
    this.frameCounter += 1;

    if (captureTimestamp) {
      this.readTimestampAfterSubmission();
    }

    return {
      cpuEncode,
      cpuSubmit,
      drawCalls,
      triangles: estimateSceneTriangles(this.scene),
      gpuTime: this.lastGpuTime,
    };
  }

  async waitForQueue(): Promise<number> {
    const startedAt = performance.now();
    await this.device.queue.onSubmittedWorkDone();
    return performance.now() - startedAt;
  }

  async waitForGpuTimestamp(): Promise<number | null> {
    await this.device.queue.onSubmittedWorkDone();
    while (this.timestampPending) {
      await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
    }
    return this.lastGpuTime;
  }

  getModeBufferBytes(mode: RenderMode): number {
    const geometryBytes = this.scene?.geometries.reduce(
      (total, geometry) => total + geometry.vertices.byteLength + geometry.indices.byteLength,
      0,
    ) ?? 0;
    return geometryBytes + (this.modeResources.get(mode)?.bufferBytes ?? 0) + FRAME_UNIFORM_BYTES;
  }

  getExpectedDrawCalls(mode: RenderMode): number {
    if (!this.scene) {
      return 0;
    }
    return calculateDrawCalls(
      this.scene,
      mode,
      this.capabilities.uboInstancesPerBatch,
    );
  }

  destroy(): void {
    this.destroySceneResources();
    this.frameBuffer.destroy();
    this.depthTexture?.destroy();
    this.timestampQuerySet?.destroy();
    this.timestampResolveBuffer?.destroy();
    this.timestampReadBuffer?.destroy();
    this.device.destroy();
  }

  private resize(): void {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor(this.canvas.clientWidth * ratio));
    const height = Math.max(1, Math.floor(this.canvas.clientHeight * ratio));
    if (this.canvas.width === width && this.canvas.height === height && this.depthView) {
      return;
    }
    this.canvas.width = width;
    this.canvas.height = height;
    this.depthTexture?.destroy();
    this.depthTexture = this.device.createTexture({
      label: 'Depth texture',
      size: [width, height],
      format: DEPTH_FORMAT,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    this.depthView = this.depthTexture.createView();
  }

  private createModeResources(scene: SceneData): void {
    const individualLayout = this.device.createBindGroupLayout({
      label: 'Individual object layout',
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: INSTANCE_BYTES },
      }],
    });
    const uboLayout = this.device.createBindGroupLayout({
      label: 'UBO block layout',
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: {
          type: 'uniform',
          minBindingSize: this.capabilities.uboInstancesPerBatch * INSTANCE_BYTES,
        },
      }],
    });
    const ssboLayout = this.device.createBindGroupLayout({
      label: 'SSBO instance layout',
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: 'read-only-storage', minBindingSize: INSTANCE_BYTES },
      }],
    });

    const individualStride = alignTo(
      INSTANCE_BYTES,
      this.capabilities.minUniformBufferOffsetAlignment,
    );
    const individualData = new Uint8Array(individualStride * scene.count);
    const sourceBytes = new Uint8Array(scene.instances.buffer);
    for (let index = 0; index < scene.count; index += 1) {
      individualData.set(
        sourceBytes.subarray(index * INSTANCE_BYTES, (index + 1) * INSTANCE_BYTES),
        index * individualStride,
      );
    }
    const individualBuffer = createBuffer(
      this.device,
      individualData,
      GPUBufferUsage.UNIFORM,
      'Individual dynamic uniforms',
    );
    const individualBindGroup = this.device.createBindGroup({
      layout: individualLayout,
      entries: [{
        binding: 0,
        resource: { buffer: individualBuffer, size: INSTANCE_BYTES },
      }],
    });
    this.modeResources.set('individual', {
      pipeline: this.createPipeline('individual', individualLayout),
      objectBindGroup: individualBindGroup,
      uniformStride: individualStride,
      ownedBuffers: [individualBuffer],
      bufferBytes: individualBuffer.size,
    });

    const classicBuffer = createBuffer(
      this.device,
      scene.instances,
      GPUBufferUsage.VERTEX,
      'Classic instance attributes',
    );
    this.modeResources.set('classic', {
      pipeline: this.createPipeline('classic'),
      instanceBuffer: classicBuffer,
      ownedBuffers: [classicBuffer],
      bufferBytes: classicBuffer.size,
    });

    const uboBatches = new Map<string, UboBatch[]>();
    const uboBuffers: GPUBuffer[] = [];
    const capacity = this.capabilities.uboInstancesPerBatch;
    for (const geometry of scene.geometries) {
      const batches: UboBatch[] = [];
      for (let localStart = 0; localStart < geometry.instanceCount; localStart += capacity) {
        const instanceCount = Math.min(capacity, geometry.instanceCount - localStart);
        const blockData = new Float32Array(capacity * scene.strideFloats);
        const sourceStart = (geometry.instanceStart + localStart) * scene.strideFloats;
        blockData.set(scene.instances.subarray(
          sourceStart,
          sourceStart + instanceCount * scene.strideFloats,
        ));
        const buffer = createBuffer(
          this.device,
          blockData,
          GPUBufferUsage.UNIFORM,
          `${geometry.name} UBO batch`,
        );
        uboBuffers.push(buffer);
        batches.push({
          instanceCount,
          bindGroup: this.device.createBindGroup({
            layout: uboLayout,
            entries: [{ binding: 0, resource: { buffer } }],
          }),
        });
      }
      uboBatches.set(geometry.name, batches);
    }
    this.modeResources.set('ubo', {
      pipeline: this.createPipeline('ubo', uboLayout),
      uboBatches,
      ownedBuffers: uboBuffers,
      bufferBytes: uboBuffers.reduce((total, buffer) => total + buffer.size, 0),
    });

    const storageBuffer = createBuffer(
      this.device,
      scene.instances,
      GPUBufferUsage.STORAGE,
      'SSBO instance records',
    );
    const storageBindGroup = this.device.createBindGroup({
      layout: ssboLayout,
      entries: [{ binding: 0, resource: { buffer: storageBuffer } }],
    });
    this.modeResources.set('ssbo', {
      pipeline: this.createPipeline('ssbo', ssboLayout),
      storageBindGroup,
      ownedBuffers: [storageBuffer],
      bufferBytes: storageBuffer.size,
    });
  }

  private createPipeline(mode: RenderMode, objectLayout?: GPUBindGroupLayout): GPURenderPipeline {
    const shader = this.device.createShaderModule({
      label: `${mode} shader`,
      code: createShader(mode, this.capabilities.uboInstancesPerBatch),
    });
    const buffers: GPUVertexBufferLayout[] = [{
      arrayStride: 24,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
      ],
    }];
    if (mode === 'classic') {
      buffers.push({
        arrayStride: INSTANCE_BYTES,
        stepMode: 'instance',
        attributes: [
          { shaderLocation: 2, offset: 0, format: 'float32x4' },
          { shaderLocation: 3, offset: 16, format: 'float32x4' },
          { shaderLocation: 4, offset: 32, format: 'float32x4' },
          { shaderLocation: 5, offset: 48, format: 'float32x4' },
        ],
      });
    }
    const bindGroupLayouts = objectLayout
      ? [this.frameBindGroupLayout, objectLayout]
      : [this.frameBindGroupLayout];
    return this.device.createRenderPipeline({
      label: `${mode} pipeline`,
      layout: this.device.createPipelineLayout({ bindGroupLayouts }),
      vertex: { module: shader, entryPoint: 'vertexMain', buffers },
      fragment: {
        module: shader,
        entryPoint: 'fragmentMain',
        targets: [{ format: this.format }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: {
        format: DEPTH_FORMAT,
        depthWriteEnabled: true,
        depthCompare: 'less',
      },
    });
  }

  private readTimestampAfterSubmission(): void {
    if (!this.timestampReadBuffer) {
      return;
    }
    this.timestampPending = true;
    void this.device.queue.onSubmittedWorkDone().then(async () => {
      if (!this.timestampReadBuffer) {
        return;
      }
      await this.timestampReadBuffer.mapAsync(GPUMapMode.READ);
      const values = new BigUint64Array(this.timestampReadBuffer.getMappedRange().slice(0));
      this.timestampReadBuffer.unmap();
      this.lastGpuTime = Number(values[1] - values[0]) / 1_000_000;
      this.timestampPending = false;
    }).catch(() => {
      this.timestampPending = false;
    });
  }

  private destroySceneResources(): void {
    for (const buffer of this.geometryBuffers) {
      buffer.destroy();
    }
    this.geometryBuffers = [];
    for (const resources of this.modeResources.values()) {
      for (const buffer of resources.ownedBuffers) {
        buffer.destroy();
      }
    }
    this.modeResources.clear();
    this.geometries = [];
  }
}
