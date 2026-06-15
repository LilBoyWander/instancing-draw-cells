import {
  BoxGeometry,
  Color,
  ConeGeometry,
  IcosahedronGeometry,
  type BufferGeometry,
} from 'three';
import {
  INSTANCE_FLOATS,
  type GeometryData,
  type GeometryDetail,
  type SceneData,
  type SceneLayout,
} from './types';

interface ShapeSource {
  name: string;
  geometry: BufferGeometry;
}

function createRandom(seed: number): () => number {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let result = value;
    result = Math.imul(result ^ (result >>> 15), result | 1);
    result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function detailValue(detail: GeometryDetail): number {
  return detail === 'low' ? 0 : detail === 'medium' ? 1 : 2;
}

function createShapeSources(detail: GeometryDetail): ShapeSource[] {
  const level = detailValue(detail);
  return [
    { name: 'Cubes', geometry: new BoxGeometry(1, 1, 1, 1 + level, 1 + level, 1 + level) },
    { name: 'Crystals', geometry: new IcosahedronGeometry(0.72, level) },
    { name: 'Spindles', geometry: new ConeGeometry(0.62, 1.45, 6 + level * 4, 1 + level) },
  ];
}

function extractGeometry(source: ShapeSource): Omit<GeometryData, 'instanceStart' | 'instanceCount'> {
  const geometry = source.geometry.toNonIndexed();
  geometry.computeVertexNormals();
  const positions = geometry.getAttribute('position');
  const normals = geometry.getAttribute('normal');
  const vertices = new Float32Array(positions.count * 6);
  const indices = new Uint32Array(positions.count);

  for (let index = 0; index < positions.count; index += 1) {
    const target = index * 6;
    vertices[target] = positions.getX(index);
    vertices[target + 1] = positions.getY(index);
    vertices[target + 2] = positions.getZ(index);
    vertices[target + 3] = normals.getX(index);
    vertices[target + 4] = normals.getY(index);
    vertices[target + 5] = normals.getZ(index);
    indices[index] = index;
  }
  source.geometry.dispose();
  geometry.dispose();
  return { name: source.name, vertices, indices };
}

function writeTransform(
  target: Float32Array,
  instanceIndex: number,
  position: [number, number, number],
  scale: number,
  rotation: [number, number, number],
  color: Color,
  random: () => number,
): void {
  const offset = instanceIndex * INSTANCE_FLOATS;
  target.set([position[0], position[1], position[2], scale], offset);
  target.set([rotation[0], rotation[1], rotation[2], random() * Math.PI * 2], offset + 4);
  target.set([color.r, color.g, color.b, 0.24 + random() * 0.72], offset + 8);
  target.set([0.35 + random() * 1.6, 0.2 + random() * 0.8, random(), random()], offset + 12);
}

function getPosition(
  layout: SceneLayout,
  index: number,
  count: number,
  random: () => number,
): [number, number, number] {
  if (layout === 'helix') {
    const turns = 14;
    const angle = (index / Math.max(1, count - 1)) * Math.PI * 2 * turns;
    const radius = 7 + (index % 7) * 0.34;
    return [
      Math.cos(angle) * radius,
      (index / Math.max(1, count - 1) - 0.5) * 24,
      Math.sin(angle) * radius,
    ];
  }

  if (layout === 'city') {
    const side = Math.ceil(Math.sqrt(count));
    const column = index % side;
    const row = Math.floor(index / side);
    const height = 0.5 + random() * 5.5;
    return [
      (column - side * 0.5) * 1.35,
      height * 0.45 - 1.3,
      (row - side * 0.5) * 1.35,
    ];
  }

  const side = Math.ceil(Math.sqrt(count));
  const column = index % side;
  const row = Math.floor(index / side);
  const wave = Math.sin(column * 0.42) * 1.25 + Math.cos(row * 0.37) * 1.1;
  return [
    (column - side * 0.5) * 1.45,
    wave + (random() - 0.5) * 0.35,
    (row - side * 0.5) * 1.45,
  ];
}

export function createSceneData(
  count: number,
  layout: SceneLayout,
  detail: GeometryDetail,
): SceneData {
  const random = createRandom(5005 + count * 17 + layout.length * 97 + detail.length * 193);
  const palette = [
    new Color('#68e0cf'),
    new Color('#8da7ff'),
    new Color('#ff9366'),
    new Color('#d8f28a'),
    new Color('#d59cff'),
  ];
  const instances = new Float32Array(count * INSTANCE_FLOATS);
  const shapes = createShapeSources(detail).map(extractGeometry);
  const geometries: GeometryData[] = [];

  let cursor = 0;
  for (let shapeIndex = 0; shapeIndex < shapes.length; shapeIndex += 1) {
    const remaining = count - cursor;
    const shapeCount = shapeIndex === shapes.length - 1
      ? remaining
      : Math.floor(count / shapes.length);
    const source = shapes[shapeIndex];
    geometries.push({
      ...source,
      instanceStart: cursor,
      instanceCount: shapeCount,
    });

    for (let localIndex = 0; localIndex < shapeCount; localIndex += 1) {
      const index = cursor + localIndex;
      const position = getPosition(layout, index, count, random);
      const layoutScale = layout === 'city'
        ? 0.52 + random() * 0.42
        : 0.34 + random() * 0.62;
      writeTransform(
        instances,
        index,
        position,
        layoutScale,
        [random() * Math.PI, random() * Math.PI, random() * Math.PI],
        palette[(index + shapeIndex) % palette.length],
        random,
      );
    }
    cursor += shapeCount;
  }

  return {
    count,
    strideFloats: INSTANCE_FLOATS,
    instances,
    geometries,
  };
}

export function estimateSceneTriangles(scene: SceneData): number {
  return scene.geometries.reduce(
    (total, geometry) => total + (geometry.indices.length / 3) * geometry.instanceCount,
    0,
  );
}
