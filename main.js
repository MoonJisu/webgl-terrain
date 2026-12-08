import { createProgram, vertexSrc, fragmentSrc } from './shaders.js';
import { createTerrain } from './terrain.js';
import { loadTerrainTiles, fitBounds } from './geo/tiles.js';
import { perspective, multiply, normalize } from './mat4.js';
import { createCamera } from './camera.js';
import { createMarkers } from './markers.js';
import { shelterStatus, floodedAreaKm2 } from './flood.js';

const canvas = document.getElementById('c');
const gl = canvas.getContext('webgl2');
if (!gl) throw new Error('이 브라우저는 WebGL2를 지원하지 않아요');

const program = createProgram(gl, vertexSrc, fragmentSrc);
const EXAGGERATION = 3; // 실제 지형은 너비에 비해 낮아서 높이를 과장

// GPU 버퍼는 한 번만 만들고, 지역을 바꿀 때 내용만 교체
// location 0 = 위치, 1 = 법선, 2 = 색
const vao = gl.createVertexArray();
gl.bindVertexArray(vao);
const terrainBuffers = [0, 1, 2].map((loc) => {
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
  return buffer;
});
gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); // 인덱스 버퍼는 VAO에 연결됨
gl.bindVertexArray(null);
const markers = createMarkers(gl);

// 현재 지역의 상태 (loadRegion이 교체)
let heights = new Float32Array(0);
let metersPerPixel = 1;
let indexCount = 0;
let placed = []; // 현재 지역의 대피소 + 메시 좌표

const allShelters = await (await fetch('data/shelters.json')).json();
const regionSelect = document.getElementById('region');
const loadingText = document.getElementById('loading');

// 지역 목록: "경상북도 포항시"는 경상북도 그룹의 "포항시", 광역시는 그대로
const groups = Map.groupBy([...new Set(allShelters.map((s) => s.region))].sort(), (r) => r.split(' ')[0]);
for (const [sido, regions] of groups) {
  const group = document.createElement('optgroup');
  group.label = sido;
  for (const region of regions) group.append(new Option(region.split(' ')[1] ?? region, region));
  regionSelect.append(group);
}

let loadId = 0; // 빠르게 연달아 고르면 마지막 선택만 반영
async function loadRegion(region) {
  const id = ++loadId;
  regionSelect.disabled = true;
  loadingText.textContent = '불러오는 중…';
  loadingText.hidden = false;
  try {
    const list = allShelters.filter((s) => s.region === region);
    const lons = list.map((s) => s.lon), lats = list.map((s) => s.lat);
    const view = fitBounds(Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats));
    const tiles = await loadTerrainTiles(view.lon, view.lat, view.z);
    if (id !== loadId) return;

    const n = tiles.n;
    for (let i = 0; i < tiles.heights.length; i++) tiles.heights[i] = (tiles.heights[i] / tiles.metersPerPixel) * EXAGGERATION;
    const terrain = createTerrain(tiles.heights, n);
    [terrain.positions, terrain.normals, terrain.colors].forEach((data, i) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, terrainBuffers[i]);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    });
    gl.bindVertexArray(vao);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, terrain.indices, gl.STATIC_DRAW);
    gl.bindVertexArray(null);

    // 대피소: 위경도 → 메시 좌표 (fitBounds가 지역 전체가 들어오는 줌을 고름)
    placed = list
      .map((s) => ({ ...s, ...tiles.project(s.lon, s.lat) }))
      .filter((s) => s.px >= 0 && s.py >= 0 && s.px <= n - 1 && s.py <= n - 1);
    console.assert(placed.length === list.length, `${region}: 지형 밖 대피소 ${list.length - placed.length}곳`);
    markers.setData(
      new Float32Array(placed.flatMap((s) => [s.x, tiles.heights[Math.round(s.py) * n + Math.round(s.px)] + 2, s.z])), // 지면보다 살짝 위
      new Float32Array(placed.map((s) => s.elevation))
    );

    heights = tiles.heights;
    metersPerPixel = tiles.metersPerPixel;
    indexCount = terrain.indices.length;
    camera.target[0] = camera.target[2] = 0; // 새 지역의 중앙을 보도록
    selected = null;
    popup.hidden = true;
    updateStats();
    loadingText.hidden = true;
  } catch (err) {
    console.error(err);
    if (id === loadId) loadingText.textContent = '지형을 불러오지 못했어요';
  } finally {
    if (id === loadId) regionSelect.disabled = false;
  }
}
regionSelect.addEventListener('change', () => loadRegion(regionSelect.value));

const uViewProj = gl.getUniformLocation(program, 'uViewProj');
const uLightDir = gl.getUniformLocation(program, 'uLightDir');
const uWaterLevel = gl.getUniformLocation(program, 'uWaterLevel');
const levelInput = document.getElementById('level');
const levelOutput = document.getElementById('level-value');
const shelterList = document.getElementById('shelter-list');
const STATUS_LABEL = { flooded: '🔴 침수', warning: '🟡 위험', safe: '🟢 안전' };
const popup = document.getElementById('popup');
let selected = null; // 팝업에 표시 중인 대피소

function renderPopup() {
  const level = Number(levelInput.value);
  // 외부 데이터의 이름이 HTML로 해석되지 않게 textContent 사용
  popup.textContent =
    `${selected.name}\n` +
    `해발고도 ${selected.elevation}m\n` +
    `${STATUS_LABEL[shelterStatus(selected.elevation, level)]} · 남은 높이 ${(selected.elevation - level).toFixed(1)}m`;
}

// 오른쪽 목록: 해발고도가 낮은(먼저 잠기는) 순
function renderList(level) {
  const items = [...placed]
    .sort((a, b) => a.elevation - b.elevation)
    .map((s) => {
      const li = document.createElement('li');
      const title = document.createElement('div');
      title.textContent = `${STATUS_LABEL[shelterStatus(s.elevation, level)].split(' ')[0]} ${s.name}`;
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent =
        `해발 ${s.elevation}m · 남은 높이 ${(s.elevation - level).toFixed(1)}m` +
        (s.capacity ? ` · 수용 ${s.capacity.toLocaleString()}명` : '') +
        (s.address ? `\n${s.address}` : '');
      li.append(title, meta);
      return li;
    });
  shelterList.replaceChildren(...items);
}

function updateStats() {
  const level = Number(levelInput.value);
  levelOutput.textContent = `${level.toFixed(1)}m`;
  const statuses = placed.map((s) => shelterStatus(s.elevation, level));
  document.getElementById('stat-area').textContent =
    floodedAreaKm2(heights, (level / metersPerPixel) * EXAGGERATION, metersPerPixel).toFixed(1);
  document.getElementById('stat-flooded').textContent = statuses.filter((s) => s === 'flooded').length;
  document.getElementById('stat-warning').textContent = statuses.filter((s) => s === 'warning').length;
  document.getElementById('stat-total').textContent = placed.length;
  renderList(level);
  if (selected) renderPopup();
}
levelInput.addEventListener('input', updateStats);
const lightDir = normalize([0.5, 0.8, 0.3]);
const camera = createCamera(canvas);

let lastViewProj = null; // pick에서 쓰는 마지막 프레임의 행렬

// 회전을 시작하면 팝업이 마커와 어긋나므로 닫기
canvas.addEventListener('pointerdown', () => {
  selected = null;
  popup.hidden = true;
});

canvas.addEventListener('click', (e) => {
  if (camera.dragged) return; // 드래그로 회전한 경우는 클릭이 아님
  const i = lastViewProj
    ? markers.pick(lastViewProj, e.offsetX, e.offsetY, canvas.clientWidth, canvas.clientHeight)
    : -1;
  if (i < 0) return;
  selected = placed[i];
  popup.style.left = `${e.clientX}px`;
  popup.style.top = `${e.clientY}px`;
  renderPopup();
  popup.hidden = false;
});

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
  gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);

  markers.draw(viewProj, levelMeters);

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
