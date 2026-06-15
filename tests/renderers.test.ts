import { describe, expect, it, vi } from 'vitest';
import { INSTANCE_BYTES } from '../src/core/types';
import { encodeIndividualDraws } from '../src/renderers/individual';
import { encodeClassicInstancing } from '../src/renderers/instanced';
import { encodeSsboInstancing } from '../src/renderers/ssbo';
import type { GpuGeometry, RenderEncodingContext, UboBatch } from '../src/renderers/types';
import { encodeUboBatches } from '../src/renderers/ubo';

function gpuValue<T>(label: string): T {
  return { label } as T;
}

function createPass() {
  const calls = {
    setPipeline: vi.fn(),
    setVertexBuffer: vi.fn(),
    setIndexBuffer: vi.fn(),
    setBindGroup: vi.fn(),
    drawIndexed: vi.fn(),
  };
  return {
    calls,
    pass: calls as unknown as GPURenderPassEncoder,
  };
}

function createGeometries(): GpuGeometry[] {
  return [
    {
      name: 'boxes',
      vertexBuffer: gpuValue<GPUBuffer>('box vertices'),
      indexBuffer: gpuValue<GPUBuffer>('box indices'),
      indexCount: 6,
      instanceStart: 0,
      instanceCount: 2,
    },
    {
      name: 'cones',
      vertexBuffer: gpuValue<GPUBuffer>('cone vertices'),
      indexBuffer: gpuValue<GPUBuffer>('cone indices'),
      indexCount: 9,
      instanceStart: 2,
      instanceCount: 1,
    },
  ];
}

function createContext(pass: GPURenderPassEncoder): RenderEncodingContext {
  return {
    pass,
    pipeline: gpuValue<GPURenderPipeline>('pipeline'),
    geometries: createGeometries(),
  };
}

describe('renderer command encoding', () => {
  it('uses aligned dynamic offsets for one individual draw per object', () => {
    const { pass, calls } = createPass();
    const context = createContext(pass);
    context.objectBindGroup = gpuValue<GPUBindGroup>('objects');
    context.uniformStride = 256;

    expect(encodeIndividualDraws(context)).toBe(3);
    expect(calls.setBindGroup.mock.calls.map((call) => call[2])).toEqual([
      [0],
      [256],
      [512],
    ]);
    expect(calls.drawIndexed.mock.calls).toEqual([
      [6, 1],
      [6, 1],
      [9, 1],
    ]);
  });

  it('offsets the instance vertex buffer to each geometry slice', () => {
    const { pass, calls } = createPass();
    const context = createContext(pass);
    const instanceBuffer = gpuValue<GPUBuffer>('instances');
    context.instanceBuffer = instanceBuffer;

    expect(encodeClassicInstancing(context)).toBe(2);
    expect(calls.setVertexBuffer.mock.calls.filter((call) => call[0] === 1)).toEqual([
      [1, instanceBuffer, 0],
      [1, instanceBuffer, 2 * INSTANCE_BYTES],
    ]);
    expect(calls.drawIndexed.mock.calls).toEqual([
      [6, 2],
      [9, 1],
    ]);
  });

  it('uses firstInstance to index SSBO records across geometry slices', () => {
    const { pass, calls } = createPass();
    const context = createContext(pass);
    context.storageBindGroup = gpuValue<GPUBindGroup>('storage');

    expect(encodeSsboInstancing(context)).toBe(2);
    expect(calls.drawIndexed.mock.calls).toEqual([
      [6, 2, 0, 0, 0],
      [9, 1, 0, 0, 2],
    ]);
  });

  it('emits one bind and draw for every device-sized UBO batch', () => {
    const { pass, calls } = createPass();
    const context = createContext(pass);
    const batch = (label: string, instanceCount: number): UboBatch => ({
      bindGroup: gpuValue<GPUBindGroup>(label),
      instanceCount,
    });
    context.uboBatches = new Map([
      ['boxes', [batch('boxes 0', 1), batch('boxes 1', 1)]],
      ['cones', [batch('cones 0', 1)]],
    ]);

    expect(encodeUboBatches(context)).toBe(3);
    expect(calls.setBindGroup).toHaveBeenCalledTimes(3);
    expect(calls.drawIndexed.mock.calls).toEqual([
      [6, 1],
      [6, 1],
      [9, 1],
    ]);
  });
});
