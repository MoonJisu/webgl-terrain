// heights: 가로 w, 세로 d개의 높이 배열 (z * w + x 순서), 가운데가 원점
export function createTerrain(heights, w, d = w, scale = 1) {
  const halfX = ((w - 1) * scale) / 2;
  const halfZ = ((d - 1) * scale) / 2;

  const h = (x, z) => heights[Math.min(d - 1, Math.max(0, z)) * w + Math.min(w - 1, Math.max(0, x))];

  const positions = new Float32Array(w * d * 3);
  const normals = new Float32Array(w * d * 3);

  for (let z = 0; z < d; z++)
    for (let x = 0; x < w; x++) {
      const i = (z * w + x) * 3;
      positions.set([x * scale - halfX, h(x, z), z * scale - halfZ], i);

      // 이웃 높이 차로 법선 계산 (중앙 차분)
      const nx = h(x - 1, z) - h(x + 1, z);
      const ny = 2 * scale;
      const nz = h(x, z - 1) - h(x, z + 1);
      const len = Math.hypot(nx, ny, nz);
      normals.set([nx / len, ny / len, nz / len], i);
    }

  const indices = new Uint32Array((w - 1) * (d - 1) * 6);
  let k = 0;
  for (let z = 0; z < d - 1; z++)
    for (let x = 0; x < w - 1; x++) {
      const a = z * w + x, b = a + 1, c = a + w, e = c + 1;
      indices.set([a, c, b, b, c, e], k); // 사각형 하나 = 삼각형 두 개
      k += 6;
    }

  return { positions, normals, indices };
}
