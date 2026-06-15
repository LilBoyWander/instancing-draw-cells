import type {
  BenchmarkResult,
  BenchmarkRunMeasurements,
  RenderMode,
} from './types';

export function createCounterbalancedOrders<T>(
  values: readonly T[],
  runCount: number,
  startRotation = 0,
): T[][] {
  if (values.length === 0) {
    return [];
  }
  return Array.from({ length: runCount }, (_, runIndex) => {
    const rotation = (startRotation + runIndex) % values.length;
    return [...values.slice(rotation), ...values.slice(0, rotation)];
  });
}

export function percentile(values: number[], fraction: number): number {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((first, second) => first - second);
  const clampedFraction = Math.min(1, Math.max(0, fraction));
  const position = (sorted.length - 1) * clampedFraction;
  const lowerIndex = Math.floor(position);
  const upperIndex = Math.ceil(position);
  const weight = position - lowerIndex;
  return sorted[lowerIndex] * (1 - weight) + sorted[upperIndex] * weight;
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
  runs: BenchmarkRunMeasurements[],
): BenchmarkResult {
  const samples = runs.flatMap((run) => run.samples);
  const queueTimes = runs.flatMap((run) => run.queueTimes);
  const gpuTimes = samples
    .map((sample) => sample.gpuTime)
    .filter((value): value is number => value !== null);
  const cpuRunMedians = runs
    .filter((run) => run.samples.length > 0)
    .map((run) => percentile(run.samples.map((sample) => sample.cpuEncode), 0.5));
  const queueRunMedians = runs
    .filter((run) => run.queueTimes.length > 0)
    .map((run) => percentile(run.queueTimes, 0.5));
  const gpuRunMedians = runs
    .map((run) => run.samples
      .map((sample) => sample.gpuTime)
      .filter((value): value is number => value !== null))
    .filter((values) => values.length > 0)
    .map((values) => percentile(values, 0.5));

  return {
    mode,
    runCount: runs.length,
    sampleCount: samples.length,
    drawCalls: samples[0]?.drawCalls ?? 0,
    cpuMedian: percentile(samples.map((sample) => sample.cpuEncode), 0.5),
    cpuP95: percentile(samples.map((sample) => sample.cpuEncode), 0.95),
    cpuRunP95: percentile(cpuRunMedians, 0.95),
    queueMedian: percentile(queueTimes, 0.5),
    queueP95: percentile(queueTimes, 0.95),
    queueRunP95: percentile(queueRunMedians, 0.95),
    gpuMedian: gpuTimes.length > 0 ? percentile(gpuTimes, 0.5) : null,
    gpuP95: gpuTimes.length > 0 ? percentile(gpuTimes, 0.95) : null,
    gpuRunP95: gpuRunMedians.length > 0 ? percentile(gpuRunMedians, 0.95) : null,
  };
}
