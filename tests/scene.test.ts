import { describe, expect, it } from 'vitest';
import {
  createCounterbalancedOrders,
  percentile,
  RollingMetric,
  summarizeBenchmark,
} from '../src/core/metrics';
import { calculateDrawCalls, calculateInstanceBufferBytes } from '../src/core/planning';
import { createSceneData } from '../src/core/scene';
import {
  INSTANCE_BYTES,
  type BenchmarkRunMeasurements,
  type FrameMeasurement,
} from '../src/core/types';

describe('shared instance scene', () => {
  it('is deterministic, contiguous, and uses one 64-byte record per object', () => {
    const first = createSceneData(3_500, 'gallery', 'medium');
    const second = createSceneData(3_500, 'gallery', 'medium');

    expect(first.instances).toEqual(second.instances);
    expect(first.instances.byteLength).toBe(3_500 * INSTANCE_BYTES);
    expect(first.geometries).toHaveLength(3);
    expect(first.geometries[0].instanceStart).toBe(0);
    expect(first.geometries[1].instanceStart).toBe(first.geometries[0].instanceCount);
    expect(
      first.geometries.reduce((total, geometry) => total + geometry.instanceCount, 0),
    ).toBe(3_500);
  });

  it('makes each submission strategy expose its real draw and memory shape', () => {
    const scene = createSceneData(3_500, 'helix', 'low');
    const capacity = 1_024;

    expect(calculateDrawCalls(scene, 'individual', capacity)).toBe(3_500);
    expect(calculateDrawCalls(scene, 'classic', capacity)).toBe(3);
    expect(calculateDrawCalls(scene, 'ssbo', capacity)).toBe(3);
    expect(calculateDrawCalls(scene, 'ubo', capacity)).toBe(6);
    expect(calculateInstanceBufferBytes(scene, 'classic', 256, capacity))
      .toBe(3_500 * INSTANCE_BYTES);
    expect(calculateInstanceBufferBytes(scene, 'individual', 256, capacity))
      .toBe(3_500 * 256);
    expect(calculateInstanceBufferBytes(scene, 'ubo', 256, capacity))
      .toBe(6 * capacity * INSTANCE_BYTES);
  });
});

describe('measurement summaries', () => {
  it('counterbalances every mode across every execution-order position', () => {
    const modes = ['individual', 'classic', 'ubo', 'ssbo'] as const;
    const orders = createCounterbalancedOrders(modes, modes.length, 2);

    expect(orders).toHaveLength(4);
    for (const mode of modes) {
      const positions = orders.map((order) => order.indexOf(mode)).sort();
      expect(positions).toEqual([0, 1, 2, 3]);
    }
  });

  it('reports interpolated medians and p95 without blending CPU and queue boundaries', () => {
    const samples: FrameMeasurement[] = Array.from({ length: 10 }, (_, index) => ({
      cpuEncode: index + 1,
      cpuSubmit: index / 10,
      drawCalls: 3,
      triangles: 100,
      gpuTime: index + 0.5,
    }));
    const runs: BenchmarkRunMeasurements[] = [{
      samples,
      queueTimes: samples.map((_, index) => 20 - index),
    }];
    const report = summarizeBenchmark('classic', runs);

    expect(percentile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(report.cpuMedian).toBe(5.5);
    expect(report.cpuP95).toBeCloseTo(9.55);
    expect(report.cpuRunP95).toBe(5.5);
    expect(report.drawCalls).toBe(3);
    expect(report.queueMedian).toBe(15.5);
    expect(report.gpuMedian).toBe(5);
  });

  it('exposes p95 of trial medians separately from pooled frame tails', () => {
    const createSamples = (values: number[]): FrameMeasurement[] => values.map((value) => ({
      cpuEncode: value,
      cpuSubmit: 0.1,
      drawCalls: 3,
      triangles: 100,
      gpuTime: value / 2,
    }));
    const report = summarizeBenchmark('ssbo', [
      { samples: createSamples([1, 2, 3, 4]), queueTimes: [2, 3, 4, 5] },
      { samples: createSamples([10, 20, 30, 40]), queueTimes: [4, 6, 8, 10] },
    ]);

    expect(report.runCount).toBe(2);
    expect(report.sampleCount).toBe(8);
    expect(report.cpuMedian).toBe(7);
    expect(report.cpuP95).toBeCloseTo(36.5);
    expect(report.cpuRunP95).toBeCloseTo(23.875);
    expect(report.queueRunP95).toBeCloseTo(6.825);
  });

  it('clears rolling samples when the workload changes', () => {
    const metric = new RollingMetric();
    metric.push(2);
    metric.push(8);

    expect(metric.median).toBe(5);
    metric.clear();
    expect(metric.median).toBe(0);
    expect(metric.p95).toBe(0);
  });
});
