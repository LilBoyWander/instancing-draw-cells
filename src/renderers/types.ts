export interface GpuGeometry {
  name: string;
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexCount: number;
  instanceStart: number;
  instanceCount: number;
}

export interface UboBatch {
  bindGroup: GPUBindGroup;
  instanceCount: number;
}

export interface RenderEncodingContext {
  pass: GPURenderPassEncoder;
  pipeline: GPURenderPipeline;
  geometries: GpuGeometry[];
  objectBindGroup?: GPUBindGroup;
  uniformStride?: number;
  instanceBuffer?: GPUBuffer;
  storageBindGroup?: GPUBindGroup;
  uboBatches?: Map<string, UboBatch[]>;
}
