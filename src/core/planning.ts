import {
  INSTANCE_BYTES,
  type RenderMode,
  type SceneData,
} from './types';

export function calculateDrawCalls(
  scene: SceneData,
  mode: RenderMode,
  uboCapacity: number,
): number {
  if (mode === 'individual') {
    return scene.count;
  }
  if (mode === 'ubo') {
    return scene.geometries.reduce(
      (total, geometry) => total + Math.ceil(geometry.instanceCount / uboCapacity),
      0,
    );
  }
  return scene.geometries.length;
}

export function calculateInstanceBufferBytes(
  scene: SceneData,
  mode: RenderMode,
  uniformAlignment: number,
  uboCapacity: number,
): number {
  if (mode === 'individual') {
    const stride = Math.ceil(INSTANCE_BYTES / uniformAlignment) * uniformAlignment;
    return stride * scene.count;
  }
  if (mode === 'ubo') {
    return scene.geometries.reduce(
      (total, geometry) =>
        total + Math.ceil(geometry.instanceCount / uboCapacity) * uboCapacity * INSTANCE_BYTES,
      0,
    );
  }
  return scene.count * INSTANCE_BYTES;
}
