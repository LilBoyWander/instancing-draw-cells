import type { RenderEncodingContext } from './types';

/**
 * Uniform buffers are fast, widely cached, and size-limited. Each geometry is split into
 * device-sized batches, making the extra draw calls an explicit part of the technique.
 */
export function encodeUboBatches(context: RenderEncodingContext): number {
  const { pass, pipeline, geometries, uboBatches } = context;
  if (!uboBatches) {
    throw new Error('UBO batch resources are missing.');
  }

  pass.setPipeline(pipeline);
  let drawCalls = 0;
  for (const geometry of geometries) {
    pass.setVertexBuffer(0, geometry.vertexBuffer);
    pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
    const batches = uboBatches.get(geometry.name) ?? [];
    for (const batch of batches) {
      pass.setBindGroup(1, batch.bindGroup);
      pass.drawIndexed(geometry.indexCount, batch.instanceCount);
      drawCalls += 1;
    }
  }
  return drawCalls;
}
