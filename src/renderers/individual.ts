import type { RenderEncodingContext } from './types';

/**
 * The baseline changes one dynamic uniform offset and submits one indexed draw per object.
 * Geometry and pipeline state are still reused, so the measured difference is submission count.
 */
export function encodeIndividualDraws(context: RenderEncodingContext): number {
  const { pass, pipeline, geometries, objectBindGroup, uniformStride } = context;
  if (!objectBindGroup || !uniformStride) {
    throw new Error('Individual draw resources are incomplete.');
  }

  pass.setPipeline(pipeline);
  let drawCalls = 0;
  for (const geometry of geometries) {
    pass.setVertexBuffer(0, geometry.vertexBuffer);
    pass.setIndexBuffer(geometry.indexBuffer, 'uint32');
    for (let localIndex = 0; localIndex < geometry.instanceCount; localIndex += 1) {
      const instanceIndex = geometry.instanceStart + localIndex;
      pass.setBindGroup(1, objectBindGroup, [instanceIndex * uniformStride]);
      pass.drawIndexed(geometry.indexCount, 1);
      drawCalls += 1;
    }
  }
  return drawCalls;
}
