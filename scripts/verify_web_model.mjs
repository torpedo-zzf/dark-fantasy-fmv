import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const [filename, ...options] = process.argv.slice(2);
const verifyPbr = options.includes('--pbr-1k');
const glb = readFileSync(filename);
assert.equal(glb.toString('ascii', 0, 4), 'glTF', 'Expected a binary glTF file');
assert.equal(glb.readUInt32LE(4), 2, 'Expected glTF 2.0');
assert.equal(glb.toString('ascii', 16, 20), 'JSON', 'Missing the glTF JSON chunk');
const document = JSON.parse(glb.toString('utf8', 20, 20 + glb.readUInt32LE(12)));
const draco = 'KHR_draco_mesh_compression';
assert(document.extensionsRequired?.includes(draco), 'Expected required Draco compression');

let triangles = 0;
for (const mesh of document.meshes ?? []) {
  for (const primitive of mesh.primitives) {
    assert(primitive.extensions?.[draco], 'Uncompressed mesh primitive');
    assert.equal(primitive.mode ?? 4, 4, 'Expected triangle-list geometry');
    const vertexCount = document.accessors[primitive.indices ?? primitive.attributes.POSITION].count;
    assert.equal(vertexCount % 3, 0, 'Invalid triangle vertex count');
    triangles += vertexCount / 3;
  }
}
assert(triangles > 0 && triangles < 30_000, `Expected fewer than 30,000 triangles, found ${triangles}`);
for (const image of document.images ?? []) {
  assert(image.mimeType === 'image/webp' || image.mimeType === 'image/ktx2', 'Uncompressed model texture');
}

function webpSize(image) {
  assert.equal(image.mimeType, 'image/webp', `${image.name} must be WebP`);
  const binary = 28 + glb.readUInt32LE(12);
  assert.equal(glb.toString('ascii', binary - 4, binary), 'BIN\0', 'Missing binary chunk');
  const view = document.bufferViews[image.bufferView];
  assert(view?.buffer === 0 && !image.uri, `${image.name} must be embedded`);
  const offset = binary + (view.byteOffset ?? 0);
  const data = glb.subarray(offset, offset + view.byteLength);
  assert.equal(data.toString('ascii', 0, 4), 'RIFF', `Invalid WebP container for ${image.name}`);
  assert.equal(data.toString('ascii', 8, 12), 'WEBP', `Invalid WebP signature for ${image.name}`);
  switch (data.toString('ascii', 12, 16)) {
    case 'VP8X':
      return [data.readUIntLE(24, 3) + 1, data.readUIntLE(27, 3) + 1];
    case 'VP8L': {
      const bits = data.readUInt32LE(21);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    case 'VP8 ':
      return [data.readUInt16LE(26) & 0x3fff, data.readUInt16LE(28) & 0x3fff];
    default:
      throw new Error(`Unknown WebP chunk for ${image.name}`);
  }
}

const textureCount = document.images?.length ?? 0;
let details = textureCount ? ` + ${textureCount} compressed textures` : ' + texture-free PBR';
if (verifyPbr) {
  assert(glb.length < 3_000_000, 'Expected a model smaller than 3 MB');
  assert(textureCount >= 4, 'Expected embedded base color, normal, metallic/roughness and emissive images');
  for (const image of document.images) {
    assert.deepEqual(webpSize(image), [1024, 1024], `${image.name} must be 1024×1024`);
  }
  const usedMaterials = new Set();
  for (const mesh of document.meshes) {
    for (const primitive of mesh.primitives) {
      assert(Number.isInteger(primitive.attributes.TEXCOORD_0), 'Missing UV coordinates');
      usedMaterials.add(primitive.material);
    }
  }
  for (const index of usedMaterials) {
    const material = document.materials?.[index];
    assert(material, 'Expected a PBR material on every primitive');
    const maps = [material.pbrMetallicRoughness?.baseColorTexture, material.normalTexture,
      material.pbrMetallicRoughness?.metallicRoughnessTexture, material.emissiveTexture];
    const images = maps.map(info => document.textures?.[info?.index]?.extensions?.EXT_texture_webp?.source);
    assert(images.every(index => Number.isInteger(index) && document.images[index]),
      `${material.name} must bind all four WebP PBR images`);
    assert.equal(new Set(images).size, maps.length, `${material.name} must bind distinct PBR images`);
  }
  details = ` + ${textureCount} embedded 1024×1024 WebP images (base color, normal, metallic/roughness, emissive)`;
}

console.log(`${basename(filename)}: ${glb.length} bytes, ${triangles} triangles, Draco${details}`);
