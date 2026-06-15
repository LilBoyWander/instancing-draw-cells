export type RenderMode = 'individual' | 'classic' | 'ubo' | 'ssbo';
export type SceneLayout = 'gallery' | 'helix' | 'city';
export type GeometryDetail = 'low' | 'medium' | 'high';

export interface GeometryData {
  name: string;
  vertices: Float32Array;
  indices: Uint32Array;
  instanceStart: number;
  instanceCount: number;
}

export interface SceneData {
  count: number;
  strideFloats: number;
  instances: Float32Array;
  geometries: GeometryData[];
}

export interface FrameMeasurement {
  cpuEncode: number;
  cpuSubmit: number;
  drawCalls: number;
  triangles: number;
  gpuTime: number | null;
}

export interface BenchmarkRunMeasurements {
  samples: FrameMeasurement[];
  queueTimes: number[];
}

export interface BenchmarkResult {
  mode: RenderMode;
  runCount: number;
  sampleCount: number;
  drawCalls: number;
  cpuMedian: number;
  cpuP95: number;
  cpuRunP95: number;
  queueMedian: number;
  queueP95: number;
  queueRunP95: number;
  gpuMedian: number | null;
  gpuP95: number | null;
  gpuRunP95: number | null;
}

export interface RendererCapabilities {
  adapterName: string;
  maxUniformBufferBindingSize: number;
  maxStorageBufferBindingSize: number;
  minUniformBufferOffsetAlignment: number;
  timestampQuery: boolean;
  uboInstancesPerBatch: number;
}

export interface FrameState {
  time: number;
  viewProjection: Float32Array;
  eyePosition: Float32Array;
  animate: boolean;
}

export const INSTANCE_FLOATS = 16;
export const INSTANCE_BYTES = INSTANCE_FLOATS * Float32Array.BYTES_PER_ELEMENT;

export const MODE_LABELS: Record<RenderMode, string> = {
  individual: 'Individual draws',
  classic: 'Vertex instancing',
  ubo: 'UBO batches',
  ssbo: 'SSBO instancing',
};
