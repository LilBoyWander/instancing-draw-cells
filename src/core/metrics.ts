import type { BenchmarkResult, FrameMeasurement, RenderMode } from './types';

export function percentile(values: number[], fraction: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((first, second) => first - second);
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * fraction));
  return sorted[index];
}

export class RollingMetric {
  private readonly values: number[] = [];
  private readonly capacity: number;

  constructor(capacity = 90) {
    this.capacity = capacity;
  }

  push(value: number): void {
    this.values.push(value);
    if (this.values.length > this.capacity) {
      this.values.shift();
    }
  }

  clear(): void {
    this.values.length = 0;
  }

  get median(): number {
    return percentile(this.values, 0.5);
  }

  get p95(): number {
    return percentile(this.values, 0.95);
  }
}

export function summarizeBenchmark(
  mode: RenderMode,
  samples: FrameMeasurement[],
  queueTimes: number[],
): BenchmarkResult {
  const gpuTimes = samples
    .map((sample) => sample.gpuTime)
    .filter((value): value is number => value !== null);
  return {
    mode,
    sampleCount: samples.length,
    drawCalls: samples[0]?.drawCalls ?? 0,
    cpuMedian: percentile(samples.map((sample) => sample.cpuEncode), 0.5),
    cpuP95: percentile(samples.map((sample) => sample.cpuEncode), 0.95),
    queueMedian: percentile(queueTimes, 0.5),
    queueP95: percentile(queueTimes, 0.95),
    gpuMedian: gpuTimes.length > 0 ? percentile(gpuTimes, 0.5) : null,
    gpuP95: gpuTimes.length > 0 ? percentile(gpuTimes, 0.95) : null,
  };
}
