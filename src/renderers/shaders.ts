import type { RenderMode } from '../core/types';

const SHARED = `
struct FrameData {
  viewProjection: mat4x4f,
  eyePosition: vec4f,
  params: vec4f,
};

struct InstanceData {
  positionScale: vec4f,
  rotationPhase: vec4f,
  colorMaterial: vec4f,
  motion: vec4f,
};

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) normal: vec3f,
  @location(1) worldPosition: vec3f,
  @location(2) color: vec4f,
};

@group(0) @binding(0) var<uniform> frame: FrameData;

fn rotateEuler(value: vec3f, rotation: vec3f) -> vec3f {
  let cx = cos(rotation.x);
  let sx = sin(rotation.x);
  let cy = cos(rotation.y);
  let sy = sin(rotation.y);
  let cz = cos(rotation.z);
  let sz = sin(rotation.z);
  let xRotated = vec3f(value.x, value.y * cx - value.z * sx, value.y * sx + value.z * cx);
  let yRotated = vec3f(xRotated.x * cy + xRotated.z * sy, xRotated.y, -xRotated.x * sy + xRotated.z * cy);
  return vec3f(yRotated.x * cz - yRotated.y * sz, yRotated.x * sz + yRotated.y * cz, yRotated.z);
}

fn buildVertex(position: vec3f, normal: vec3f, instance: InstanceData) -> VertexOutput {
  let animation = frame.params.y;
  let time = frame.params.x;
  let phase = instance.rotationPhase.w;
  let speed = instance.motion.x;
  let pulse = 1.0 + sin(time * speed + phase) * 0.08 * animation;
  let bob = sin(time * speed * 0.72 + phase) * 0.22 * animation;
  let rotation = instance.rotationPhase.xyz + vec3f(
    sin(phase) * 0.12,
    time * 0.24 * speed * animation,
    cos(phase) * 0.08
  );
  let scale = instance.positionScale.w * pulse;
  let localPosition = rotateEuler(position * scale, rotation);
  let worldPosition = localPosition + instance.positionScale.xyz + vec3f(0.0, bob, 0.0);
  var output: VertexOutput;
  output.position = frame.viewProjection * vec4f(worldPosition, 1.0);
  output.normal = normalize(rotateEuler(normal, rotation));
  output.worldPosition = worldPosition;
  output.color = instance.colorMaterial;
  return output;
}

@fragment
fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
  let lightDirection = normalize(vec3f(0.42, 0.86, 0.34));
  let viewDirection = normalize(frame.eyePosition.xyz - input.worldPosition);
  let diffuse = max(dot(input.normal, lightDirection), 0.0);
  let halfVector = normalize(lightDirection + viewDirection);
  let specularPower = mix(12.0, 64.0, 1.0 - input.color.a);
  let specular = pow(max(dot(input.normal, halfVector), 0.0), specularPower);
  let rim = pow(1.0 - max(dot(input.normal, viewDirection), 0.0), 2.2);
  let lit = input.color.rgb * (0.2 + diffuse * 0.78) + specular * 0.35 + rim * input.color.rgb * 0.2;
  let distanceFog = smoothstep(28.0, 92.0, length(frame.eyePosition.xyz - input.worldPosition));
  let fogColor = vec3f(0.025, 0.055, 0.075);
  return vec4f(mix(lit, fogColor, distanceFog * 0.72), 1.0);
}
`;

const MESH_INPUT = `
@location(0) position: vec3f,
@location(1) normal: vec3f,
`;

export function createShader(mode: RenderMode, uboCapacity: number): string {
  if (mode === 'classic') {
    return `${SHARED}
@vertex
fn vertexMain(
  ${MESH_INPUT}
  @location(2) positionScale: vec4f,
  @location(3) rotationPhase: vec4f,
  @location(4) colorMaterial: vec4f,
  @location(5) motion: vec4f,
) -> VertexOutput {
  return buildVertex(position, normal, InstanceData(positionScale, rotationPhase, colorMaterial, motion));
}`;
  }

  if (mode === 'ssbo') {
    return `${SHARED}
@group(1) @binding(0) var<storage, read> instances: array<InstanceData>;

@vertex
fn vertexMain(${MESH_INPUT} @builtin(instance_index) instanceIndex: u32) -> VertexOutput {
  return buildVertex(position, normal, instances[instanceIndex]);
}`;
  }

  if (mode === 'ubo') {
    return `${SHARED}
struct InstanceBlock {
  values: array<InstanceData, ${uboCapacity}>,
};
@group(1) @binding(0) var<uniform> block: InstanceBlock;

@vertex
fn vertexMain(${MESH_INPUT} @builtin(instance_index) instanceIndex: u32) -> VertexOutput {
  return buildVertex(position, normal, block.values[instanceIndex]);
}`;
  }

  return `${SHARED}
@group(1) @binding(0) var<uniform> instance: InstanceData;

@vertex
fn vertexMain(${MESH_INPUT}) -> VertexOutput {
  return buildVertex(position, normal, instance);
}`;
}
