export const WARNING_MARGIN = 1; // m

// 대피소 상태: 'flooded' | 'warning' | 'safe'
export function shelterStatus(elevation, level) {
  const margin = elevation - level;
  return margin <= 0 ? 'flooded' : margin <= WARNING_MARGIN ? 'warning' : 'safe';
}

// 바닷물이 대피소 근처까지 올 수 있을 때만 해발고도로 판정, 산에 막혀 물이 못 오면 수위와 상관없이 안전
// reachMask: 수위 + WARNING_MARGIN으로 구한 floodMask, (col, row): 대피소가 있는 칸
// 고도 데이터가 거칠어 해안 절벽처럼 보이기도 하므로, 물이 radius칸 안까지만 와도 해발고도로 판정 (잘못 "안전"이라고 하지 않게 넉넉히)
export const REACH_METERS = 300; // main.js에서 칸 수로 바꿔 radius로 넘김
export function shelterStatusAt(elevation, level, reachMask, w, d, col, row, radius = 2) {
  for (let dz = -radius; dz <= radius; dz++)
    for (let dx = -radius; dx <= radius; dx++) {
      const c = col + dx, r = row + dz;
      if (c >= 0 && r >= 0 && c < w && r < d && reachMask[r * w + c]) return shelterStatus(elevation, level);
    }
  return 'safe';
}

// 물에 잠기는 칸 표시 (1 = 물): 원래 바다(높이 0 이하)에서 출발해, 수위 이하인 칸을 따라 상하좌우로 번져 나감
// 수위보다 낮아도 산으로 막혀 바다와 이어지지 않은 내륙 분지는 잠기지 않음
// heights는 가로 w, 세로 d (z * w + x 순서), levelUnits는 heights와 같은 단위
export function floodMask(heights, w, d, levelUnits) {
  const mask = new Uint8Array(w * d);
  const queue = new Int32Array(w * d);
  let head = 0, tail = 0;
  for (let i = 0; i < heights.length; i++)
    if (heights[i] <= 0) { mask[i] = 1; queue[tail++] = i; }
  while (head < tail) {
    const i = queue[head++];
    const x = i % w;
    for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= mask.length || mask[j] || heights[j] > levelUnits) continue;
      mask[j] = 1;
      queue[tail++] = j;
    }
  }
  fillSpecks(heights, w, d, mask, queue);
  return mask;
}

// 새로 잠긴 땅 한가운데 남은 아주 작은 마른 칸 덩어리는 함께 잠긴 걸로 처리
// 위성 고도 데이터에 건물 높이가 섞여 평야 곳곳이 점처럼 남는 잡음 (바다 속 작은 섬은 그대로 둠)
const MAX_SPECK_CELLS = 6;
function fillSpecks(heights, w, d, mask, queue) {
  const seen = new Uint8Array(w * d);
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] || seen[start]) continue;
    let head = 0, tail = 0, nearSeaOrEdge = false;
    seen[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const i = queue[head++];
      const x = i % w, y = (i - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === d - 1) nearSeaOrEdge = true;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= mask.length) continue;
        if (mask[j]) { if (heights[j] <= 0) nearSeaOrEdge = true; continue; }
        if (seen[j]) continue;
        seen[j] = 1;
        queue[tail++] = j;
      }
    }
    if (tail <= MAX_SPECK_CELLS && !nearSeaOrEdge) for (let k = 0; k < tail; k++) mask[queue[k]] = 1;
  }
}

// 새로 잠긴 땅의 면적 (원래 바다는 제외), metersPerPixel은 픽셀 한 칸의 실제 길이
export function floodedAreaKm2(heights, mask, metersPerPixel) {
  let count = 0;
  for (let i = 0; i < heights.length; i++) if (mask[i] && heights[i] > 0) count++;
  return (count * metersPerPixel ** 2) / 1e6;
}

// self-check
console.assert(shelterStatus(3, 3.5) === 'flooded', 'flooded');
console.assert(shelterStatus(4, 3.5) === 'warning', 'warning');
console.assert(shelterStatus(8, 3.5) === 'safe', 'safe');
// 바다 | 낮은 땅 | 산 | 분지(산 뒤라 수위 아래여도 안 잠김)
const testHeights = new Float32Array([0, 1, 5, 1]);
console.assert(floodMask(testHeights, 4, 1, 2).join('') === '1100', 'floodMask: 산 뒤 분지는 안 잠김');
console.assert(floodMask(testHeights, 4, 1, 6).join('') === '1111', 'floodMask: 산을 넘으면 잠김');
console.assert(floodMask(new Float32Array([0, 1, 1, 1]), 2, 2, 2).join('') === '1111', 'floodMask: 위아래로도 번짐');
// 잠긴 평야 속 한 칸짜리 높은 점은 메움, 바다 속 섬은 그대로
console.assert(floodMask(new Float32Array([0, 1, 1, 1, 0, 1, 9, 1, 0, 1, 1, 1]), 4, 3, 2).join('') === '111111111111', 'floodMask: 평야 속 점 메움');
console.assert(floodMask(new Float32Array([0, 0, 0, 0, 9, 0, 0, 0, 0]), 3, 3, 2).join('') === '111101111', 'floodMask: 바다 속 섬은 남김');
// 분지(5번 칸)의 대피소는 해발이 수위보다 낮아도 물이 못 와서 안전, 바닷가(1번 칸)는 그대로 침수
const reach = floodMask(new Float32Array([0, 0.5, 5, 5, 5, 0.5, 5]), 7, 1, 3);
console.assert(shelterStatusAt(0.5, 2, reach, 7, 1, 1, 0) === 'flooded', 'shelterStatusAt: 바닷가 침수');
console.assert(shelterStatusAt(0.5, 2, reach, 7, 1, 5, 0) === 'safe', 'shelterStatusAt: 산 너머 분지 안전');
console.assert(floodedAreaKm2(testHeights, floodMask(testHeights, 4, 1, 2), 1000) === 1, 'area: 이어진 땅만');