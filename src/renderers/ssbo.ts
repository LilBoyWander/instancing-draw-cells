import type { RenderEncodingContext } from './types';

/**
 * One read-only storage buffer holds the complete instance set. firstInstance offsets the
 * shader's instance_index into each shape's contiguous slice, preserving three geometry draws.
 */
export function encodeSsboInstancing(context: RenderEncodingContext): number {
  const { pass, pipeline, geometries, storageBindGroup } = context;
  if (!storageBindGroup) {
    throw new Error('SSBO bind group is missing.');
  }

  pass.setPipeline(pipeline);
  pass.setBindGroup(1, storageBindGroup);
  for (const geometry of geometries) {
    pass.setVertexBuffer(0, geometry.vertexBuffer);
    pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
    pass.drawIndexed(
      geometry.indexCount,
      geometry.instanceCount,
      0,
      0,
      geometry.instanceStart,
    );
  }
  return geometries.length;
}
