import { INSTANCE_BYTES } from '../core/types';
import type { RenderEncodingContext } from './types';

/**
 * Per-instance records are consumed as a vertex buffer with stepMode "instance", the WebGPU
 * equivalent of configuring vertexAttribDivisor(1) before draw*Instanced in WebGL.
 */
export function encodeClassicInstancing(context: RenderEncodingContext): number {
  const { pass, pipeline, geometries, instanceBuffer } = context;
  if (!instanceBuffer) {
    throw new Error('Classic instance buffer is missing.');
  }

  pass.setPipeline(pipeline);
  for (const geometry of geometries) {
    pass.setVertexBuffer(0, geometry.vertexBuffer);
    pass.setVertexBuffer(1, instanceBuffer, geometry.instanceStart * INSTANCE_BYTES);
    pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
    pass.drawIndexed(geometry.indexCount, geometry.instanceCount);
  }
  return geometries.length;
}
