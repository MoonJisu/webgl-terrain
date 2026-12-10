const TILE = 256;
const EARTH_CIRCUMFERENCE = 40075016.686; // 적도 둘레 (m)
const tileUrl = (z, x, y) =>
  `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

// 위경도 → 소수점 타일 좌표 (Web Mercator)
function lonLatToWorld(lon, lat, z) {
    const n = 2 ** z;
    const r = (lat * Math.PI) / 180;
    return {
      x: ((lon + 180) / 360) * n,
      y: ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n,
    };
  }
  
  export function lonLatToTile(lon, lat, z) {
    const w = lonLatToWorld(lon, lat, z);
    return { x: Math.floor(w.x), y: Math.floor(w.y) };
  }

// 위경도 경계가 3×3 타일 안에 모두 들어오는 가장 큰 줌과 그 중심
export function fitBounds(minLon, minLat, maxLon, maxLat, maxZoom = 12) {
  const lon = (minLon + maxLon) / 2, lat = (minLat + maxLat) / 2;
  const margin = 8 / TILE; // 마커가 지형 가장자리에 붙지 않게 8픽셀 여유
  for (let z = maxZoom; z > 0; z--) {
    const c = lonLatToTile(lon, lat, z);
    const nw = lonLatToWorld(minLon, maxLat, z), se = lonLatToWorld(maxLon, minLat, z);
    if (nw.x >= c.x - 1 + margin && nw.y >= c.y - 1 + margin && se.x <= c.x + 2 - margin && se.y <= c.y + 2 - margin)
      return { lon, lat, z };
  }
  return { lon, lat, z: 0 };
}
console.assert(fitBounds(129, 35, 129, 35).z === 12, 'fitBounds: 점 하나는 최대 줌');
console.assert(fitBounds(129.36, 36.64, 129.48, 37.15).z < 11, 'fitBounds: 울진군 범위는 z11 3×3보다 큼');

// 타일 PNG 한 장 → 높이 배열 (미터, 256×256)
async function loadTile(z, x, y) {
  const res = await fetch(tileUrl(z, x, y));
  if (!res.ok) throw new Error(`타일 로딩 실패 ${z}/${x}/${y}: ${res.status}`);
  // 색 보정이 들어가면 높이값이 틀어지므로 끔
  const bitmap = await createImageBitmap(await res.blob(), {
    colorSpaceConversion: 'none',
    premultiplyAlpha: 'none',
  });
  const ctx = new OffscreenCanvas(TILE, TILE).getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  const px = ctx.getImageData(0, 0, TILE, TILE).data;

  const heights = new Float32Array(TILE * TILE);
  for (let i = 0; i < heights.length; i++)
    heights[i] = px[i * 4] * 256 + px[i * 4 + 1] + px[i * 4 + 2] / 256 - 32768; // Terrarium 인코딩
  return heights;
}

// 중심 타일 주변 3×3장을 이어 붙인 높이 배열
export async function loadTerrainTiles(lon, lat, z) {
  const center = lonLatToTile(lon, lat, z);
  const n = TILE * 3;
  const heights = new Float32Array(n * n);

  const jobs = [];
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++)
      jobs.push(
        loadTile(z, center.x + dx, center.y + dy).then((tile) => {
          const ox = (dx + 1) * TILE, oy = (dy + 1) * TILE;
          for (let row = 0; row < TILE; row++)
            heights.set(tile.subarray(row * TILE, (row + 1) * TILE), (oy + row) * n + ox);
        })
      );
  await Promise.all(jobs); // 9장 동시에 요청

  const metersPerPixel = (EARTH_CIRCUMFERENCE * Math.cos((lat * Math.PI) / 180)) / (TILE * 2 ** z);

  // 위경도 → 높이 배열 안의 픽셀 위치(px, py)와 메시 좌표(x, z)
  const originX = (center.x - 1) * TILE; // 3×3 중 왼쪽 위 타일의 시작 픽셀
  const originY = (center.y - 1) * TILE;
  const half = (n - 1) / 2;              // terrain.js와 같은 중앙 정렬
  const project = (lon, lat) => {
    const w = lonLatToWorld(lon, lat, z);
    const px = w.x * TILE - originX;
    const py = w.y * TILE - originY;
    return { px, py, x: px - half, z: py - half };
  };

  // 높이 배열 안의 픽셀 위치 → 위경도 (project의 반대, Web Mercator 역변환)
  const unproject = (px, py) => {
    const tiles = 2 ** z;
    const wx = (px + originX) / TILE, wy = (py + originY) / TILE;
    return {
      lon: (wx / tiles) * 360 - 180,
      lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * wy) / tiles))) * 180) / Math.PI,
    };
  };
  const back = unproject(project(lon, lat).px, project(lon, lat).py);
  console.assert(Math.abs(back.lon - lon) < 1e-9 && Math.abs(back.lat - lat) < 1e-9, 'unproject: project의 반대');

  return { heights, n, metersPerPixel, project, unproject };
}
// 같은 3×3 타일 범위의 위성사진 (한 단계 더 확대한 6×6장 → 1536px, 지형보다 선명하게)
const imageryUrl = (z, x, y) =>
  `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
export async function loadImagery(lon, lat, z) {
  const center = lonLatToTile(lon, lat, z);
  const canvas = new OffscreenCanvas(TILE * 6, TILE * 6);
  const ctx = canvas.getContext('2d');
  const jobs = [];
  for (let dy = 0; dy < 6; dy++)
    for (let dx = 0; dx < 6; dx++) {
      const x = (center.x - 1) * 2 + dx, y = (center.y - 1) * 2 + dy;
      jobs.push(
        fetch(imageryUrl(z + 1, x, y))
          .then((res) => {
            if (!res.ok) throw new Error(`위성사진 로딩 실패 ${z + 1}/${x}/${y}: ${res.status}`);
            return res.blob();
          })
          .then(createImageBitmap)
          .then((bitmap) => ctx.drawImage(bitmap, dx * TILE, dy * TILE))
      );
    }
  await Promise.all(jobs);
  return canvas.transferToImageBitmap();
}
