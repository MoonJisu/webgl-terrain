import { createProgram, vertexSrc, fragmentSrc } from './render/shaders.js';
import { createTerrain } from './render/terrain.js';
import { loadTerrainTiles, loadImagery, fitBounds } from './geo/tiles.js';
import { perspective, multiply, normalize } from './render/mat4.js';
import { createCamera } from './render/camera.js';
import { createMarkers } from './render/markers.js';
import { createRoute } from './render/route.js';
import { shelterStatus, shelterStatusAt, floodMask, floodedAreaKm2, WARNING_MARGIN, REACH_METERS } from './flood.js';

const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl2');
if (!gl) throw new Error('이 브라우저는 WebGL2를 지원하지 않아요');

const program = createProgram(gl, vertexSrc, fragmentSrc);
const EXAGGERATION = 2; // 실제 지형은 너비에 비해 낮아서 높이를 과장 (너무 크면 사진과 어긋나 가짜처럼 보임)

// GPU 버퍼는 한 번만 만들고, 지역을 바꿀 때 내용만 교체
// location 0 = 위치, 1 = 법선, 2 = 위성사진 좌표(uv)
const vao = gl.createVertexArray();
gl.bindVertexArray(vao);
const terrainBuffers = [0, 1, 2].map((loc) => {
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, loc === 2 ? 2 : 3, gl.FLOAT, false, 0, 0);
  return buffer;
});
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); // 인덱스 버퍼는 VAO에 연결됨
gl.bindVertexArray(null);
const markers = createMarkers(gl);
const routeLayer = createRoute(gl);

// 위성사진 텍스처: 못 받으면 회색 한 픽셀로 대신 (지형 모양은 그대로 보임)
const imageryTexture = gl.createTexture();
const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
function setImagery(bitmap) {
  gl.bindTexture(gl.TEXTURE_2D, imageryTexture);
  if (bitmap) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([150, 150, 140, 255]));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  // 비스듬히 볼 때 먼 곳 사진이 뭉개지지 않게
  if (aniso) gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
}

// 대피소를 모두 담는 직사각형만 잘라 냄 (3×3 타일 전체를 쓰면 바다가 너무 넓음)
// 남는 여유 공간은 바다보다 육지 쪽에 두어 지역 모습이 더 많이 보이게
function cropAround(points, heights, n) {
  const pxs = points.map((p) => p.px), pys = points.map((p) => p.py);
  const [minX, maxX, minY, maxY] = [Math.min(...pxs), Math.max(...pxs), Math.min(...pys), Math.max(...pys)];
  const pad = Math.max(48, 0.15 * Math.max(maxX - minX, maxY - minY));
  const w = Math.min(n, Math.ceil(maxX - minX + 2 * pad));
  const d = Math.min(n, Math.ceil(maxY - minY + 2 * pad));
  const centered = (lo, hi, size) => Math.min(n - size, Math.max(0, Math.round((lo + hi - size) / 2)));

  // 한 축의 시작점 고르기: 대피소가 가장자리에서 16px 안쪽에 오는 범위 중 육지가 가장 많은 곳
  // landAt(i) = i번째 줄(열)의 육지 픽셀 수
  function pickStart(lo, hi, size, landAt) {
    const first = Math.max(0, Math.ceil(hi + 16 - size)), last = Math.min(n - size, Math.floor(lo - 16));
    if (first > last) return centered(lo, hi, size);
    const prefix = [0];
    for (let i = 0; i < n; i++) prefix.push(prefix[i] + landAt(i));
    let best = first;
    for (let s = first; s <= last; s++) if (prefix[s + size] - prefix[s] > prefix[best + size] - prefix[best]) best = s;
    return best;
  }
  const isLand = (x, y) => heights[y * n + x] > 0;
  const y0Guess = centered(minY, maxY, d);
  const x0 = pickStart(minX, maxX, w, (x) => {
    let c = 0;
    for (let y = y0Guess; y < y0Guess + d; y++) c += isLand(x, y);
    return c;
  });
  const y0 = pickStart(minY, maxY, d, (y) => {
    let c = 0;
    for (let x = x0; x < x0 + w; x++) c += isLand(x, y);
    return c;
  });
  return { x0, y0, w, d };
}

// 현재 지역의 상태 (loadRegion이 교체)
let heights = new Float32Array(0);
let terrainW = 0, terrainD = 0; // heights의 가로·세로 칸 수
let metersPerPixel = 1;
let indexCount = 0;
let placed = []; // 현재 지역의 대피소 + 메시 좌표
let toMesh = (lon, lat) => ({ x: 0, z: 0 });    // 위경도 → 메시 좌표
let toLonLat = (x, z) => ({ lon: 0, lat: 0 });  // 메시 좌표 → 위경도

// 백엔드(매일 공공데이터 동기화)에서 받고, 서버가 꺼져 있으면 저장해 둔 파일로 대신
const API_BASE = 'http://localhost:8080';
// shortcut: 직접 띄운 도보 경로 서버(scripts/osrm.sh)의 개발 주소, 배포할 때 공개 주소로 바꿈
const ROUTE_BASE = 'http://localhost:5001';
let apiAvailable = false; // 처음에 API가 응답하지 않았으면 이후 요청도 브라우저에서 직접 계산
async function loadShelters() {
  try {
    const res = await fetch(`${API_BASE}/api/shelters`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    apiAvailable = true;
    return data;
  } catch (err) {
    console.warn('대피소 API에 연결하지 못해 data/shelters.json을 사용해요', err);
    return (await fetch('data/shelters.json')).json();
  }
}
const allShelters = (await loadShelters()).filter((s) => s.region); // 주소가 없어 지역을 모르는 곳은 제외
const regionSelect = document.getElementById('region');
const loadingText = document.getElementById('loading');

// 지역 목록: "경상북도 포항시"는 경상북도 그룹의 "포항시", 광역시는 그대로
const groups = Map.groupBy([...new Set(allShelters.map((s) => s.region))].sort(), (r) => r.split(' ')[0]);
for (const [sido, regions] of groups) {
  const group = document.createElement('optgroup');
  group.label = sido;
  for (const region of regions) {
    const count = allShelters.filter((s) => s.region === region).length;
    group.append(new Option(`${region.split(' ')[1] ?? region} (${count}곳)`, region));
  }
  regionSelect.append(group);
}

let loadId = 0; // 빠르게 연달아 고르면 마지막 선택만 반영
async function loadRegion(region) {
  const id = ++loadId;
  regionSelect.disabled = true;
  loadingText.textContent = '지형을 불러오는 중…';
  loadingText.hidden = false;
  try {
    const list = allShelters.filter((s) => s.region === region);
    const lons = list.map((s) => s.lon), lats = list.map((s) => s.lat);
    const view = fitBounds(Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats));
    const [tiles, imagery] = await Promise.all([
      loadTerrainTiles(view.lon, view.lat, view.z),
      loadImagery(view.lon, view.lat, view.z).catch((err) => (console.warn(err), null)),
    ]);
    if (id !== loadId) return;

    const N = tiles.n;
    for (let i = 0; i < tiles.heights.length; i++) tiles.heights[i] = (tiles.heights[i] / tiles.metersPerPixel) * EXAGGERATION;

    // 대피소: 위경도 → 높이 배열 안의 픽셀 위치 (fitBounds가 지역 전체가 들어오는 줌을 고름)
    const projected = list
      .map((s) => ({ ...s, ...tiles.project(s.lon, s.lat) }))
      .filter((s) => s.px >= 0 && s.py >= 0 && s.px <= N - 1 && s.py <= N - 1);
    console.assert(projected.length === list.length, `${region}: 지형 밖 대피소 ${list.length - projected.length}곳`);

    const { x0, y0, w, d } = cropAround(projected, tiles.heights, N);
    const cropped = new Float32Array(w * d);
    const uvs = new Float32Array(w * d * 2);
    for (let row = 0; row < d; row++) {
      cropped.set(tiles.heights.subarray((y0 + row) * N + x0, (y0 + row) * N + x0 + w), row * w);
      for (let col = 0; col < w; col++) uvs.set([(x0 + col) / N, (y0 + row) / N], (row * w + col) * 2);
    }
    const terrain = createTerrain(cropped, w, d);
    [terrain.positions, terrain.normals, uvs].forEach((data, i) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, terrainBuffers[i]);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    });
    gl.bindVertexArray(vao);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, terrain.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    setImagery(imagery);

    // 잘라 낸 지형의 가운데가 원점 (terrain.js와 같은 중앙 정렬)
    const halfX = (w - 1) / 2, halfZ = (d - 1) / 2;
    placed = projected.map((s) => ({
      ...s,
      x: s.px - x0 - halfX,
      z: s.py - y0 - halfZ,
      y: tiles.heights[Math.round(s.py) * N + Math.round(s.px)] + 2, // 마커는 지면보다 살짝 위
      col: Math.round(s.px) - x0,
      row: Math.round(s.py) - y0,
    }));
    console.assert(placed.every((s) => Math.abs(s.x) <= halfX && Math.abs(s.z) <= halfZ), `${region}: 잘라 낸 지형 밖 대피소`);
    markers.setData(new Float32Array(placed.flatMap((s) => [s.x, s.y, s.z])));

    toMesh = (lon, lat) => {
      const p = tiles.project(lon, lat);
      return { x: p.px - x0 - halfX, z: p.py - y0 - halfZ };
    };
    toLonLat = (x, z) => tiles.unproject(x + halfX + x0, z + halfZ + y0);
    clearRoute();

    heights = cropped;
    terrainW = w;
    terrainD = d;
    metersPerPixel = tiles.metersPerPixel;
    indexCount = terrain.indices.length;
    homeView = fitView(placed);
    resetView();
    document.getElementById('map-title').textContent = region;
    document.getElementById('map-subtitle').textContent = `지진해일 긴급대피장소 ${placed.length}곳`;
    select(-1);
    loadingText.hidden = true;
  } catch (err) {
    console.error(err);
    if (id === loadId) loadingText.textContent = '지형을 불러오지 못했어요. 다시 선택해 주세요.';
  } finally {
    if (id === loadId) regionSelect.disabled = false;
  }
}
regionSelect.addEventListener('change', () => loadRegion(regionSelect.value));

const uViewProj = gl.getUniformLocation(program, 'uViewProj');
const uLightDir = gl.getUniformLocation(program, 'uLightDir');
const uWaterLevel = gl.getUniformLocation(program, 'uWaterLevel');
const uMaskSize = gl.getUniformLocation(program, 'uMaskSize');
const uImagery = gl.getUniformLocation(program, 'uImagery');
const uFloodMask = gl.getUniformLocation(program, 'uFloodMask');
const levelInput = document.getElementById('level');
const levelOutput = document.getElementById('level-value');
const shelterList = document.getElementById('shelter-list');
const STATUS_LABEL = { flooded: '침수', warning: '위험', safe: '안전' };
const popup = document.getElementById('popup');
let selectedIndex = -1; // placed 안에서 선택된 대피소 번호
let statuses = []; // placed와 같은 순서의 상태, 수위가 바뀔 때 updateStats에서 다시 구함

// 남은 높이를 사람이 읽기 쉬운 말로
const marginText = (s, level, status) => {
  const m = s.elevation - level;
  if (status === 'safe' && m <= WARNING_MARGIN) return '바닷물이 닿지 않는 곳'; // 수위보다 낮아도 산에 막힘
  return m > 0 ? `물까지 ${m.toFixed(1)}m 남음` : `${(-m).toFixed(1)}m 잠김`;
};

// 외부 데이터의 이름·주소가 HTML로 해석되지 않게 textContent만 사용
// 실제 지도 앱으로 열기: 네이버는 주소 검색(좌표로 핀을 찍는 공식 URL이 없음), 구글은 좌표로 길찾기
const mapLinks = (s) => [
  // 주소 끝의 "(송정동)" 같은 참고 표기는 검색을 방해해서 뺌
  ['네이버 지도', `https://map.naver.com/p/search/${encodeURIComponent(s.address?.replace(/\s*\(.*\)$/, '') ?? s.name)}`],
  ['구글 지도 길찾기', `https://www.google.com/maps/dir/?api=1&destination=${s.lat},${s.lon}`],
];

// 수위 level에서도 안전한 가장 가까운 대피소 limit곳 (지역 구분 없이, distance: m)
async function findNearestSafe(s, level, limit = 3) {
  if (apiAvailable) {
    try {
      const res = await fetch(`${API_BASE}/api/shelters/nearest?lat=${s.lat}&lon=${s.lon}&level=${level}&limit=${limit}`);
      if (res.ok) return await res.json();
    } catch (err) {
      console.warn('가까운 대피소 API 실패, 브라우저에서 계산해요', err);
    }
  }
  // shortcut: 백엔드 API와 이 대체 계산은 해발고도만 비교 (지도에 안 불러온 지역은 침수 범위를 몰라서), 다른 지역까지 침수 범위를 구하면 바꿈
  return allShelters
    .filter((t) => shelterStatus(t.elevation, level) === 'safe')
    .map((t) => ({ ...t, distance: distanceMeters(s, t) }))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit);
}

// 두 위경도 사이의 거리 (m, 하버사인 공식)
function distanceMeters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
console.assert(Math.abs(distanceMeters({ lat: 35, lon: 129 }, { lat: 36, lon: 129 }) - 111195) < 10, 'distanceMeters: 위도 1도 ≈ 111km');

const formatDistance = (m) => (m < 1000 ? `${Math.round(m)}m` : `${(m / 1000).toFixed(1)}km`);

// 팝업의 "가까운 안전 대피소": 대피소·수위가 바뀔 때만 다시 구하고, 슬라이더를 끄는 동안은 잠깐 기다림
let nearest = null; // null: 필요 없음, 'loading', 또는 결과 배열
let nearestKey = '';
let nearestTimer = 0;
function updateNearest(s, level, status) {
  if (status === 'safe') {
    nearest = null;
    nearestKey = '';
    return;
  }
  const key = `${s.lat},${s.lon}|${level}`;
  if (key === nearestKey) return;
  // 수위만 바뀐 같은 대피소면 새 결과가 올 때까지 이전 목록을 그대로 둠 ("찾는 중…" 깜빡임 방지)
  if (!nearestKey.startsWith(`${s.lat},${s.lon}|`) || !Array.isArray(nearest)) nearest = 'loading';
  nearestKey = key;
  clearTimeout(nearestTimer);
  nearestTimer = setTimeout(async () => {
    const result = await findNearestSafe(s, level);
    if (key !== nearestKey) return; // 그사이 다른 대피소나 수위로 바뀜
    nearest = result;
    if (selectedIndex >= 0) renderPopup(Number(levelInput.value));
  }, 200);
}

// 다른 지역에 있으면 지역을 바꾼 뒤, 그 대피소를 선택하고 카메라를 옮김
async function goToShelter(target) {
  if (target.region && target.region !== regionSelect.value) {
    regionSelect.value = target.region;
    await loadRegion(target.region);
  }
  const i = placed.findIndex((p) => Math.abs(p.lat - target.lat) < 1e-6 && Math.abs(p.lon - target.lon) < 1e-6);
  if (i < 0) return;
  select(i);
  camera.focus(placed[i].x, placed[i].z, 200);
}

function renderNearest() {
  const box = document.createElement('div');
  box.className = 'popup-nearest';
  const title = document.createElement('div');
  title.className = 'popup-nearest-title';
  title.textContent = '가까운 안전 대피소';
  box.append(title);
  if (nearest === 'loading' || nearest.length === 0) {
    const note = document.createElement('div');
    note.textContent = nearest === 'loading' ? '찾는 중…' : '이 수위에서 안전한 대피소가 없어요';
    box.append(note);
    return box;
  }
  for (const t of nearest) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${t.name} · ${formatDistance(t.distance)}`;
    button.addEventListener('click', () => goToShelter(t));
    box.append(button);
  }
  return box;
}

function renderPopup(level) {
  const s = placed[selectedIndex];
  const status = statuses[selectedIndex];
  updateNearest(s, level, status);
  const text = document.createElement('div');
  text.textContent =
    `${s.name}\n` +
    `${STATUS_LABEL[status]} · ${marginText(s, level, status)}\n` +
    `해발 ${s.elevation}m` + (s.capacity ? ` · 수용 ${s.capacity.toLocaleString()}명` : '') +
    (s.address ? `\n${s.address}` : '');
  const links = document.createElement('div');
  links.className = 'popup-links';
  for (const [label, href] of mapLinks(s)) {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = label;
    links.append(a);
  }
  popup.replaceChildren(text, ...(nearest ? [renderNearest()] : []), links);
}

// 목록: 해발고도가 낮은(먼저 잠기는) 순, 누르면 지도에서 해당 대피소로 이동
function renderList(level) {
  const items = placed
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.elevation - b.s.elevation)
    .map(({ s, i }) => {
      const status = statuses[i];
      const li = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = i === selectedIndex ? 'shelter selected' : 'shelter';
      const badge = document.createElement('span');
      badge.className = `badge ${status}`;
      badge.textContent = STATUS_LABEL[status];
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = s.name;
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent =
        `해발 ${s.elevation}m · ${marginText(s, level, status)}` +
        (s.capacity ? ` · 수용 ${s.capacity.toLocaleString()}명` : '') +
        (s.address ? ` · ${s.address}` : '');
      button.append(badge, name, meta);
      button.addEventListener('click', () => goToShelter(s));
      li.append(button);
      return li;
    });
  shelterList.replaceChildren(...items);
}

// 잠김 여부 텍스처 (텍스처 1번 칸, 위성사진은 0번): 수위가 바뀔 때마다 다시 채움
const floodTexture = gl.createTexture();

// 바다와 이어진 잠김 칸을 구해 GPU에 올리고 그대로 돌려줌
function updateFloodMask(level) {
  const mask = floodMask(heights, terrainW, terrainD, (level / metersPerPixel) * EXAGGERATION);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, floodTexture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); // 한 줄 길이가 4의 배수가 아닐 수 있음
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, terrainW, terrainD, 0, gl.RED, gl.UNSIGNED_BYTE, mask.map((v) => v * 255));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
  return mask;
}

function updateStats() {
  const level = Number(levelInput.value);
  levelOutput.textContent = `${level.toFixed(1)}m`;
  // 위험(1m 이내)까지 판정하려고 수위 + 1m에서 물이 닿는 범위를 따로 구함
  const reach = floodMask(heights, terrainW, terrainD, ((level + WARNING_MARGIN) / metersPerPixel) * EXAGGERATION);
  const radius = Math.max(2, Math.ceil(REACH_METERS / metersPerPixel));
  statuses = placed.map((s) => shelterStatusAt(s.elevation, level, reach, terrainW, terrainD, s.col, s.row, radius));
  markers.setStatus(new Float32Array(statuses.map((t) => ({ flooded: 0, warning: 1, safe: 2 })[t])));
  document.getElementById('stat-area').textContent =
    floodedAreaKm2(heights, updateFloodMask(level), metersPerPixel).toFixed(1);
  document.getElementById('stat-flooded').textContent = statuses.filter((s) => s === 'flooded').length;
  document.getElementById('stat-warning').textContent = statuses.filter((s) => s === 'warning').length;
  document.getElementById('stat-total').textContent = placed.length;
  renderList(level);
  if (selectedIndex >= 0) renderPopup(level);
}

function select(i) {
  selectedIndex = i;
  popup.hidden = i < 0;
  updateStats();
  // 휴대폰 화면에서는 페이지 전체가 스크롤돼서, 목록으로 끌려 내려가 지도가 사라지지 않게 함 (index.html의 760px 기준과 같음)
  if (!matchMedia('(max-width: 760px)').matches) shelterList.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}

// 수위가 바뀌면 안전한 대피소도 달라지므로 경로도 다시 찾음 (슬라이더를 끄는 동안은 기다림)
let rerouteTimer = 0;
function onLevelChange() {
  updateStats();
  if (!route?.start) return;
  clearTimeout(rerouteTimer);
  rerouteTimer = setTimeout(() => routeFrom(route.start), 400);
}
levelInput.addEventListener('input', onLevelChange);
for (const button of document.querySelectorAll('[data-level]')) {
  button.addEventListener('click', () => {
    levelInput.value = button.dataset.level;
    onLevelChange();
  });
}
const lightDir = normalize([0.5, 0.8, 0.3]);
const camera = createCamera(canvas);

let lastViewProj = null; // pick에서 쓰는 마지막 프레임의 행렬

// 첫 시점: 대피소가 모인 곳의 가운데를, 모두 들어오는 거리에서, 남쪽 위에서 내려다보기
let homeView = { x: 0, z: 0, d: 600 };
function fitView(list) {
  const xs = list.map((s) => s.x), zs = list.map((s) => s.z);
  const [minX, maxX, minZ, maxZ] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  return { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2, d: Math.max(200, Math.max(maxX - minX, maxZ - minZ) * 1.2) };
}
const resetView = () => camera.focus(homeView.x, homeView.z, homeView.d, { yaw: Math.PI / 2, pitch: 0.9 });
document.getElementById('zoom-in').addEventListener('click', () => camera.zoom(0.7));
document.getElementById('zoom-out').addEventListener('click', () => camera.zoom(1 / 0.7));
document.getElementById('reset-view').addEventListener('click', resetView);

// 점 위에 커서를 올리면 이름을 띄우고 커서를 손가락 모양으로
const tooltip = document.getElementById('tooltip');
canvas.addEventListener('pointermove', (e) => {
  const i = e.buttons || !lastViewProj
    ? -1
    : markers.pick(lastViewProj, e.offsetX, e.offsetY, canvas.clientWidth, canvas.clientHeight, isVisible);
  canvas.style.cursor = picking ? 'crosshair' : i >= 0 ? 'pointer' : '';
  tooltip.hidden = i < 0 || i === selectedIndex; // 선택된 곳은 팝업이 이미 보임
  if (tooltip.hidden) return;
  tooltip.textContent = placed[i].name;
  tooltip.style.left = `${e.clientX}px`;
  tooltip.style.top = `${e.clientY}px`;
});
canvas.addEventListener('pointerleave', () => { tooltip.hidden = true; });

// 점을 누르면 선택, 빈 곳을 누르면 선택 해제
canvas.addEventListener('click', (e) => {
  if (camera.dragged || !lastViewProj) return; // 드래그로 회전한 경우는 클릭이 아님
  if (picking) {
    const g = pickGround(lastViewProj, e.offsetX, e.offsetY, canvas.clientWidth, canvas.clientHeight);
    if (!g) return;
    setPicking(false);
    routeFrom(toLonLat(g.x, g.z));
    return;
  }
  select(markers.pick(lastViewProj, e.offsetX, e.offsetY, canvas.clientWidth, canvas.clientHeight, isVisible));
  tooltip.hidden = true;
});

// ── 대피 경로 ──────────────────────────────────────────────

// 화면 좌표 아래의 지형 지점 (메시 좌표): 커서 근처에 보이는 격자점 중 카메라에 가장 가까운 것 = 앞쪽 산비탈
function pickGround(m, sx, sy, width, height, radius = 12) {
  const halfX = (terrainW - 1) / 2, halfZ = (terrainD - 1) / 2;
  let best = null, bestW = Infinity;
  for (let row = 0; row < terrainD; row++)
    for (let col = 0; col < terrainW; col++) {
      const x = col - halfX, y = heights[row * terrainW + col], z = row - halfZ;
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (w <= 0 || w >= bestW) continue;
      const px = (((m[0] * x + m[4] * y + m[8] * z + m[12]) / w) * 0.5 + 0.5) * width;
      const py = (0.5 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5) * height;
      if (Math.hypot(px - sx, py - sy) > radius) continue;
      bestW = w;
      best = { x, z };
    }
  return best;
}

// 마커가 산에 가려졌는지: 마커에서 카메라 쪽으로 한 칸씩 가며, 지형이 시선보다 높으면 가려진 것
function isHidden(i) {
  const s = placed[i], eye = camera.position;
  const dx = eye[0] - s.x, dy = eye[1] - s.y, dz = eye[2] - s.z;
  const len = Math.hypot(dx, dz);
  const steps = Math.min(400, Math.ceil(len)); // 멀리 있으면 간격을 넓혀 400번까지만
  for (let k = 3; k < steps; k++) { // 마커 바로 옆 비탈(2~3칸)은 건너뜀
    const t = k / steps;
    const ground = groundY(s.x + dx * t, s.z + dz * t);
    if (ground === null) return false; // 지형 밖으로 나가면 더 가릴 게 없음
    if (ground > s.y + dy * t + 0.5) return true;
  }
  return false;
}
const isVisible = (i) => !isHidden(i);

// 메시 좌표의 지면 높이 (가장 가까운 격자점), 지형 밖이면 null
function groundY(x, z) {
  const col = Math.round(x + (terrainW - 1) / 2), row = Math.round(z + (terrainD - 1) / 2);
  if (col < 0 || row < 0 || col >= terrainW || row >= terrainD) return null;
  return heights[row * terrainW + col];
}

// 두 위경도 사이 도보 경로 (distance: m, duration: 초, path: [[lon, lat], ...]), 길이 없으면 null
async function fetchWalkingRoute(a, b) {
  const res = await fetch(
    `${ROUTE_BASE}/route/v1/foot/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson`
  );
  if (!res.ok) throw new Error(`경로 서버 HTTP ${res.status}`);
  const data = await res.json();
  const r = data.code === 'Ok' ? data.routes?.[0] : null;
  return r ? { distance: r.distance, duration: r.duration, path: r.geometry.coordinates } : null;
}

const routeResult = document.getElementById('route-result');
const routePickButton = document.getElementById('route-pick');
let route = null; // { start, target?, distance?, duration?, message? }
let routeId = 0;
let picking = false;

function setPicking(on) {
  picking = on;
  routePickButton.setAttribute('aria-pressed', String(on));
  canvas.style.cursor = on ? 'crosshair' : '';
  if (on) showRouteMessage('지도에서 출발할 곳을 눌러 주세요.');
}

function showRouteMessage(message, start = route?.start) {
  route = { start, message };
  routeResult.hidden = false;
  routeResult.textContent = message;
}

function clearRoute() {
  routeId++;
  route = null;
  routeResult.hidden = true;
  routeLayer.setData(new Float32Array(0));
}

// 출발점(위경도)에서 직선거리로 가까운 안전 대피소 3곳까지 실제 길을 구해 가장 빨리 걸어가는 곳을 고름
// target을 주면 그 대피소까지만 (AI 도우미가 고른 곳)
async function routeFrom(start, target = null) {
  const id = ++routeId;
  const level = Number(levelInput.value);
  showRouteMessage('대피 경로를 찾는 중…', start);
  drawRoute(start, []);
  try {
    const candidates = target ? [target] : await findNearestSafe(start, level, 5); // 직선거리와 걷는 시간은 순서가 다를 수 있어 넉넉히
    const routes = await Promise.all(
      candidates.map((t) => fetchWalkingRoute(start, t).then((r) => r && { ...r, target: t }, () => null))
    );
    if (id !== routeId) return; // 그사이 다른 출발점·수위·지역으로 바뀜
    const best = routes.filter(Boolean).sort((a, b) => a.duration - b.duration)[0];
    if (!best) {
      showRouteMessage(candidates.length ? '걸어서 갈 수 있는 길을 찾지 못했어요. 잠시 뒤 다시 시도해 주세요.' : '이 수위에서 안전한 대피소가 없어요.', start);
      return;
    }
    route = { start, ...best };
    drawRoute(start, best.path);
    renderRoute(level);
    // 출발점과 대피소가 함께 보이게
    const a = toMesh(start.lon, start.lat), b = toMesh(best.target.lon, best.target.lat);
    camera.focus((a.x + b.x) / 2, (a.z + b.z) / 2, Math.max(150, Math.hypot(a.x - b.x, a.z - b.z) * 1.6));
  } catch (err) {
    console.error(err);
    if (id === routeId) showRouteMessage('경로 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.', start);
  }
}

// 경로를 0.6칸 간격의 점으로 촘촘히 바꿔 지면 위에 올림 (지형 밖 부분은 생략)
function drawRoute(start, path) {
  const s = toMesh(start.lon, start.lat);
  const points = [s.x, (groundY(s.x, s.z) ?? 0) + 3, s.z];
  const mesh = path.map(([lon, lat]) => toMesh(lon, lat));
  for (let i = 1; i < mesh.length; i++) {
    const a = mesh[i - 1], b = mesh[i];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.6));
    for (let k = 0; k < steps; k++) {
      const x = a.x + ((b.x - a.x) * k) / steps, z = a.z + ((b.z - a.z) * k) / steps;
      const y = groundY(x, z);
      if (y !== null) points.push(x, y + 2, z);
    }
  }
  routeLayer.setData(new Float32Array(points));
}

function renderRoute(level) {
  const t = route.target;
  const verdict = alertArrival ? routeVerdict(route.duration, alertArrival) : null;
  const time = document.createElement('span');
  time.className = 'route-time';
  time.textContent = `도보 약 ${Math.max(1, Math.ceil(route.duration / 60))}분 · ${formatDistance(route.distance)}`; // 올림: AI 도우미와 같은 값, 대피 시간은 짧게 잡지 않음
  const dest = document.createElement('div');
  dest.textContent = `→ ${t.name} (해발 ${t.elevation}m, ${marginText(t, level)})`;
  const actions = document.createElement('div');
  actions.className = 'route-actions';
  const show = document.createElement('button');
  show.type = 'button';
  show.textContent = '대피소 보기';
  show.addEventListener('click', () => goToShelter(t));
  const google = document.createElement('a');
  google.href = `https://www.google.com/maps/dir/?api=1&origin=${route.start.lat},${route.start.lon}&destination=${t.lat},${t.lon}&travelmode=walking`;
  google.target = '_blank';
  google.rel = 'noopener noreferrer';
  google.textContent = '구글 지도로 길 안내';
  actions.append(show, google);
  routeResult.hidden = false;
  routeResult.replaceChildren(time, dest, ...(verdict ? [verdict] : []), actions);
}

// 지금 지도 안의 위치인지
function insideTerrain(p) {
  const m = toMesh(p.lon, p.lat);
  return Math.abs(m.x) <= (terrainW - 1) / 2 && Math.abs(m.z) <= (terrainD - 1) / 2;
}

// 내 위치: 지금 지역 밖이면 가장 가까운 대피소가 있는 지역으로 바꾼 뒤 경로 찾기
const NEAR_COAST_METERS = 20000;
function locateMe() {
  setPicking(false);
  if (!navigator.geolocation) return showRouteMessage('이 브라우저는 위치 확인을 지원하지 않아요. 지도에서 골라 주세요.');
  showRouteMessage('현재 위치를 확인하는 중…', null);
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const start = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      if (!insideTerrain(start)) {
        const nearestShelter = allShelters.reduce((a, b) => (distanceMeters(start, a) <= distanceMeters(start, b) ? a : b));
        if (distanceMeters(start, nearestShelter) > NEAR_COAST_METERS) {
          return showRouteMessage('현재 위치 근처(20km 안)에 지진해일 대피소 정보가 없어요. 지도에서 출발점을 골라 주세요.', null);
        }
        regionSelect.value = nearestShelter.region;
        await loadRegion(nearestShelter.region);
        if (!insideTerrain(start)) return showRouteMessage('현재 위치가 지도 범위 밖이에요. 지도에서 출발점을 골라 주세요.', null);
      }
      routeFrom(start);
    },
    (err) => showRouteMessage(
      err.code === err.PERMISSION_DENIED ? '위치 권한이 거부됐어요. 브라우저 설정에서 허용하거나 지도에서 골라 주세요.' : '위치를 확인하지 못했어요. 지도에서 골라 주세요.',
      null
    ),
    { enableHighAccuracy: true, timeout: 10000 }
  );
}
document.getElementById('route-locate').addEventListener('click', locateMe);

// ── 재난문자 해석 (백엔드가 Claude로 지역·예상 높이·도달 시각을 뽑아 줌) ──

let alertArrival = null; // 해일 도달 예상 시각 (Date), 모르면 null

// "14:32" → 오늘 그 시각 (자정 넘어가는 문자는 고려 안 함)
// "HH:mm"을 지금과 가장 가까운 날짜의 시각으로: 23:50에 받은 "00:15"는 내일, 00:05에 받은 "23:58"은 어제
function todayAt(hhmm, now = new Date()) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  const half = 12 * 3600000;
  if (d - now < -half) d.setDate(d.getDate() + 1);
  else if (d - now > half) d.setDate(d.getDate() - 1);
  return d;
}
{
  const late = new Date(2026, 0, 1, 23, 50), early = new Date(2026, 0, 2, 0, 5);
  console.assert(todayAt('00:15', late).getDate() === 2, 'todayAt: 자정 넘으면 내일');
  console.assert(todayAt('23:58', early).getDate() === 1, 'todayAt: 방금 지난 시각은 어제');
  console.assert(todayAt('14:30', new Date(2026, 0, 1, 14, 0)).getHours() === 14, 'todayAt: 같은 날');
}

// 도보 시간(초)과 도달 시각을 비교해 판정 문구
function routeVerdict(durationSec, arrival, now = new Date()) {
  const left = (arrival - now) / 60000, walk = durationSec / 60;
  const el = document.createElement('span');
  el.className = 'route-verdict';
  if (left <= 0) {
    el.classList.add('late');
    el.textContent = '⚠️ 해일 도달 예상 시각이 지났어요. 지금 바로 가까운 튼튼한 건물 3층 이상으로 올라가세요.';
  } else if (walk <= left) {
    el.classList.add('ok');
    el.textContent = `✅ 해일 도달(${Math.floor(left)}분 남음) 전에 도착할 수 있어요. 지금 출발하세요.`;
  } else {
    el.classList.add('late');
    el.textContent = `⚠️ 해일 도달(${Math.floor(left)}분 남음) 전에 걸어서 도착하기 어려워요. 가까운 튼튼한 건물 3층 이상으로 수직 대피하세요.`;
  }
  return el;
}
{
  const at = new Date(2026, 0, 1, 14, 0);
  console.assert(routeVerdict(600, new Date(at.getTime() + 20 * 60000), at).classList.contains('ok'), 'routeVerdict: 10분 걸음 < 20분 남음');
  console.assert(routeVerdict(1800, new Date(at.getTime() + 20 * 60000), at).classList.contains('late'), 'routeVerdict: 30분 걸음 > 20분 남음');
}

const alertText = document.getElementById('alert-text');
const alertResult = document.getElementById('alert-result');
const alertButton = document.getElementById('alert-parse');

const hhmmOf = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

document.getElementById('alert-example').addEventListener('click', () => {
  const hhmm = hhmmOf(new Date(Date.now() + 25 * 60000)); // 데모용: 25분 뒤 도달
  alertText.value =
    `[행정안전부] 일본 서쪽 해역 규모 7.6 지진 발생. 부산 동해안 지진해일 경보 발령, 예상 높이 2~3m, ` +
    `최초 도달 예상 ${hhmm}. 해안가 주민은 즉시 높은 곳으로 대피 바랍니다.`;
});

alertButton.addEventListener('click', async () => {
  const text = alertText.value.trim();
  if (!text) return showAlertResult('재난문자 내용을 붙여 넣어 주세요.');
  if (!apiAvailable) return showAlertResult('백엔드 서버가 꺼져 있어 재난문자 해석을 쓸 수 없어요.');
  alertButton.disabled = true;
  showAlertResult('AI가 재난문자를 읽는 중…');
  try {
    const res = await fetch(`${API_BASE}/api/alerts/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    const data = await res.json();
    if (!res.ok) return showAlertResult(data.message || '재난문자를 해석하지 못했어요.');
    await applyAlert(data);
  } catch (err) {
    console.error(err);
    showAlertResult('서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
  } finally {
    alertButton.disabled = false;
  }
});

function showAlertResult(message) {
  alertResult.hidden = false;
  alertResult.textContent = message;
}

// 해석 결과를 지도에 반영: 지역 이동 → 수위 설정 → 도달 시각 기억
async function applyAlert(a) {
  const lines = [`${a.alertType || '재난문자'}: ${a.summary}`];
  if (a.regions.length && !a.regions.includes(regionSelect.value)) {
    regionSelect.value = a.regions[0];
    await loadRegion(a.regions[0]);
  }
  if (a.regions.length) lines.push(`지역: ${a.regions.join(', ')}`);
  if (a.waveHeightMeters > 0) {
    // shortcut: 예상 해일 높이를 그대로 수위로 씀, 실제로는 해안 지형에 따라 더 높이 밀려 올라올 수 있음
    levelInput.value = Math.min(Number(levelInput.max), a.waveHeightMeters);
    onLevelChange();
    lines.push(`예상 높이 ${a.waveHeightMeters}m → 수위 ${Number(levelInput.value).toFixed(1)}m로 설정`);
  }
  alertArrival = a.arrivalTime ? todayAt(a.arrivalTime) : null;
  if (alertArrival) lines.push(`도달 예상 ${a.arrivalTime} (${Math.max(0, Math.floor((alertArrival - new Date()) / 60000))}분 남음)`);
  if (a.regions.length || a.waveHeightMeters > 0 || alertArrival) lines.push('아래 4번에서 출발 위치를 정하면 제때 도착할 수 있는지 알려 드려요.');
  else lines.push('지도에 반영할 지역·높이·시각이 없어요.');
  showAlertResult(lines.join('\n'));
  if (route?.target) renderRoute(Number(levelInput.value));
}

// ── AI 대피 도우미 (백엔드에서 Claude가 장소 검색·대피소 조회·도보 경로 도구를 골라 씀) ──

const assistLog = document.getElementById('assist-log');
const assistInput = document.getElementById('assist-input');
const assistSend = document.getElementById('assist-send');
let assistTurns = []; // 서버에 보내는 대화 {role: 'user' | 'assistant', text}

const assistPanel = document.getElementById('assist-panel');
const assistToggle = document.getElementById('assist-toggle');
const assistIntro = assistLog.firstElementChild; // 처음 안내 문구 (새 대화 때 다시 보여 줌)

function setAssistOpen(open) {
  assistPanel.hidden = !open;
  assistToggle.setAttribute('aria-expanded', String(open));
  (open ? assistInput : assistToggle).focus();
}
assistToggle.addEventListener('click', () => setAssistOpen(true));
assistLog.addEventListener('click', () => assistPanel.classList.remove('peek')); // 줄어든 창을 누르면 다시 키움
document.getElementById('assist-close').addEventListener('click', () => setAssistOpen(false));
assistPanel.addEventListener('keydown', (e) => { if (e.key === 'Escape') setAssistOpen(false); });

function addAssistBubble(role, text) {
  const div = document.createElement('div');
  div.className = `assist-msg ${role}`;
  div.textContent = text.replaceAll('**', ''); // 굵게 표시(마크다운)는 글자로 보이지 않게 뺌
  assistLog.append(div);
  assistLog.scrollTop = assistLog.scrollHeight; // 채팅창 안에서만 스크롤 (페이지는 그대로)
  return div;
}

document.getElementById('assist-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = assistInput.value.trim();
  if (!text || assistSend.disabled) return;
  if (!apiAvailable) return void addAssistBubble('note', '백엔드 서버가 꺼져 있어 AI 도우미를 쓸 수 없어요.');
  assistTurns.push({ role: 'user', text });
  addAssistBubble('user', text);
  assistInput.value = '';
  assistSend.disabled = true;
  const waiting = addAssistBubble('note', '🤔 질문을 읽는 중…');
  waiting.classList.add('progress');
  try {
    const res = await fetch(`${API_BASE}/api/assist/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: assistTurns,
        context: {
          lat: route?.start?.lat ?? null,
          lon: route?.start?.lon ?? null,
          level: Number(levelInput.value),
          arrivalTime: alertArrival ? hhmmOf(alertArrival) : '',
          now: hhmmOf(new Date()),
        },
      }),
    });
    // 잘못된 요청·호출 제한은 스트림이 아니라 보통 JSON 오류로 옴
    const result = res.ok ? await readAssistStream(res, (text) => { waiting.textContent = text; }) : { error: (await res.json()).message };
    waiting.remove();
    if (!result.done) {
      assistTurns.pop(); // 실패한 질문은 대화에서 빼서 다시 보낼 수 있게
      addAssistBubble('note', result.error || 'AI 도우미가 답하지 못했어요.');
      return;
    }
    assistTurns.push({ role: 'assistant', text: result.done.reply });
    const answer = addAssistBubble('assistant', result.done.reply);
    if (result.done.map) {
      await showAssistMap(result.done.map);
      assistPanel.classList.add('peek'); // 휴대폰: 창을 줄여 지도에 그린 경로가 보이게 (CSS는 좁은 화면에서만)
      assistLog.scrollTop = answer.offsetTop - assistLog.offsetTop; // 답의 첫 줄부터 보이게
    }
  } catch (err) {
    console.error(err);
    waiting.remove();
    assistTurns.pop();
    addAssistBubble('note', '서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
  } finally {
    assistSend.disabled = false;
  }
});

// 서버가 보내는 이벤트 스트림(event: progress | done | error, data: JSON)을 읽어 진행 상황을 알려 주고 결과를 돌려줌
async function readAssistStream(res, onProgress) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return { error: '답을 받는 중에 연결이 끊겼어요.' };
    buffer += value;
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) { // 이벤트는 빈 줄로 나뉨
      const lines = buffer.slice(0, end).split('\n');
      buffer = buffer.slice(end + 2);
      const name = lines.find((l) => l.startsWith('event:'))?.slice(6).trim();
      const data = JSON.parse(lines.filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n') || 'null');
      if (name === 'progress') onProgress(data.text);
      else if (name === 'done') return { done: data };
      else if (name === 'error') return { error: data.message };
    }
  }
}

// Enter로 보내기, Shift+Enter는 줄바꿈 (한글 조합 중 Enter는 무시)
assistInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    document.getElementById('assist-form').requestSubmit();
  }
});

document.getElementById('assist-reset').addEventListener('click', () => {
  assistTurns = [];
  assistLog.replaceChildren(assistIntro);
  assistInput.focus();
});

// AI가 고른 결과를 지도에: 지역 이동 → 수위 → 출발점에서 그 대피소까지 경로
async function showAssistMap(m) {
  if (m.shelter.region !== regionSelect.value) {
    regionSelect.value = m.shelter.region;
    await loadRegion(m.shelter.region);
  }
  clearTimeout(rerouteTimer); // 수위 변경으로 예약된 '가장 빠른 곳' 재계산이 AI의 선택을 덮지 않게
  levelInput.value = m.level;
  updateStats();
  await routeFrom(m.start, m.shelter);
}
routePickButton.addEventListener('click', () => setPicking(!picking));

gl.enable(gl.DEPTH_TEST);
gl.clearColor(0.6, 0.75, 0.9, 1); // 하늘색

regionSelect.value = '부산광역시';
await loadRegion(regionSelect.value);

let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1); // 탭 전환 후 순간이동 방지
  last = now;

  const w = Math.round(canvas.clientWidth * devicePixelRatio);
  const h = Math.round(canvas.clientHeight * devicePixelRatio);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  gl.viewport(0, 0, w, h);

  camera.update(dt);

  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.useProgram(program);
  const viewProj = multiply(perspective(Math.PI / 3, w / h, 0.1, 2000), camera.viewMatrix());
  lastViewProj = viewProj;
  const levelMeters = Number(levelInput.value);
  gl.uniformMatrix4fv(uViewProj, false, viewProj);
  gl.uniform3fv(uLightDir, lightDir);
  // 미터 → 메시 단위 (높이와 같은 변환)
  gl.uniform1f(uWaterLevel, (levelMeters / metersPerPixel) * EXAGGERATION);
  gl.bindVertexArray(vao);
  gl.uniform2i(uMaskSize, terrainW, terrainD);
  gl.uniform1i(uImagery, 0);
  gl.uniform1i(uFloodMask, 1);
  gl.bindTexture(gl.TEXTURE_2D, imageryTexture);
  gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);

  markers.draw(viewProj, selectedIndex);
  routeLayer.draw(viewProj);

  // 팝업이 선택한 마커를 따라다니게, 카메라 뒤로 가거나 산에 가려지면 숨김
  if (selectedIndex >= 0) {
    const p = markers.screenPosition(viewProj, selectedIndex, canvas.clientWidth, canvas.clientHeight);
    popup.hidden = !p || isHidden(selectedIndex);
    if (!popup.hidden) placePopup(p);
  }

  requestAnimationFrame(frame);
}

// 위에 자리가 없으면 마커 아래로, 좌우는 지도 밖으로 나가지 않게 (CSS #popup.below와 짝)
function placePopup(p) {
  const rect = canvas.getBoundingClientRect();
  const half = popup.offsetWidth / 2, gap = 18, pad = 8;
  const below = p.y - popup.offsetHeight - gap < pad && rect.height - p.y > p.y;
  popup.classList.toggle('below', below);
  const x = Math.min(Math.max(p.x, half + pad), rect.width - half - pad);
  popup.style.left = `${rect.left + x}px`;
  popup.style.top = `${rect.top + p.y}px`;
}
requestAnimationFrame(frame);
