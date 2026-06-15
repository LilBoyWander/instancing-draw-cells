import { describe, expect, it } from 'vitest';
import { percentile, RollingMetric, summarizeBenchmark } from '../src/core/metrics';
import { calculateDrawCalls, calculateInstanceBufferBytes } from '../src/core/planning';
import { createSceneData } from '../src/core/scene';
import { INSTANCE_BYTES, type FrameMeasurement } from '../src/core/types';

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
  it('reports medians and p95 without blending CPU and queue boundaries', () => {
    const samples: FrameMeasurement[] = Array.from({ length: 10 }, (_, index) => ({
      cpuEncode: index + 1,
      cpuSubmit: index / 10,
      drawCalls: 3,
      triangles: 100,
      gpuTime: index + 0.5,
    }));
    const report = summarizeBenchmark('classic', samples, samples.map((_, index) => 20 - index));

    expect(percentile([4, 1, 3, 2], 0.5)).toBe(3);
    expect(report.cpuMedian).toBe(6);
    expect(report.cpuP95).toBe(10);
    expect(report.drawCalls).toBe(3);
    expect(report.queueMedian).toBe(16);
    expect(report.gpuMedian).toBe(5.5);
  });

  it('clears rolling samples when the workload changes', () => {
    const metric = new RollingMetric();
    metric.push(2);
    metric.push(8);

    expect(metric.median).toBe(8);
    metric.clear();
    expect(metric.median).toBe(0);
    expect(metric.p95).toBe(0);
  });
});
