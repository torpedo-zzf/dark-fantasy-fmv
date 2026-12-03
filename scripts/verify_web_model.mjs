import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const filename = process.argv[2];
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

console.log(`${basename(filename)}: ${glb.length} bytes, ${triangles} triangles, Draco` +
  ((document.images?.length ?? 0) ? ' + compressed textures' : ' + texture-free PBR'));
