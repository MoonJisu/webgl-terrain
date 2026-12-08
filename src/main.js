import { createProgram, vertexSrc, fragmentSrc } from './render/shaders.js';
import { createTerrain } from './render/terrain.js';
import { loadTerrainTiles, fitBounds } from './geo/tiles.js';
import { perspective, multiply, normalize } from './render/mat4.js';
import { createCamera } from './render/camera.js';
import { createMarkers } from './render/markers.js';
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

// 백엔드(매일 공공데이터 동기화)에서 받고, 서버가 꺼져 있으면 저장해 둔 파일로 대신
const API_BASE = 'http://localhost:8080';
async function loadShelters() {
  try {
    const res = await fetch(`${API_BASE}/api/shelters`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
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
    camera.focus(0, 0, 600); // 새 지역 전체가 보이도록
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
const levelInput = document.getElementById('level');
const levelOutput = document.getElementById('level-value');
const shelterList = document.getElementById('shelter-list');
const STATUS_LABEL = { flooded: '침수', warning: '위험', safe: '안전' };
const popup = document.getElementById('popup');
let selectedIndex = -1; // placed 안에서 선택된 대피소 번호

// 남은 높이를 사람이 읽기 쉬운 말로
const marginText = (s, level) => {
  const m = s.elevation - level;
  return m > 0 ? `물까지 ${m.toFixed(1)}m 남음` : `${(-m).toFixed(1)}m 잠김`;
};

// 외부 데이터의 이름·주소가 HTML로 해석되지 않게 textContent만 사용
function renderPopup(level) {
  const s = placed[selectedIndex];
  popup.textContent =
    `${s.name}\n` +
    `${STATUS_LABEL[shelterStatus(s.elevation, level)]} · ${marginText(s, level)}\n` +
    `해발 ${s.elevation}m` + (s.capacity ? ` · 수용 ${s.capacity.toLocaleString()}명` : '') +
    (s.address ? `\n${s.address}` : '');
}

// 목록: 해발고도가 낮은(먼저 잠기는) 순, 누르면 지도에서 해당 대피소로 이동
function renderList(level) {
  const items = placed
    .map((s, i) => ({ s, i }))
    .sort((a, b) => a.s.elevation - b.s.elevation)
    .map(({ s, i }) => {
      const status = shelterStatus(s.elevation, level);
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
        `해발 ${s.elevation}m · ${marginText(s, level)}` +
        (s.capacity ? ` · 수용 ${s.capacity.toLocaleString()}명` : '') +
        (s.address ? ` · ${s.address}` : '');
      button.append(badge, name, meta);
      button.addEventListener('click', () => {
        select(i);
        camera.focus(s.x, s.z, 200);
      });
      li.append(button);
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
  if (selectedIndex >= 0) renderPopup(level);
}

function select(i) {
  selectedIndex = i;
  popup.hidden = i < 0;
  updateStats();
  shelterList.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
}

levelInput.addEventListener('input', updateStats);
for (const button of document.querySelectorAll('[data-level]')) {
  button.addEventListener('click', () => {
    levelInput.value = button.dataset.level;
    updateStats();
  });
}
const lightDir = normalize([0.5, 0.8, 0.3]);
const camera = createCamera(canvas);

let lastViewProj = null; // pick에서 쓰는 마지막 프레임의 행렬

// 점을 누르면 선택, 빈 곳을 누르면 선택 해제
canvas.addEventListener('click', (e) => {
  if (camera.dragged || !lastViewProj) return; // 드래그로 회전한 경우는 클릭이 아님
  select(markers.pick(lastViewProj, e.offsetX, e.offsetY, canvas.clientWidth, canvas.clientHeight));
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

  markers.draw(viewProj, levelMeters, selectedIndex);

  // 팝업이 선택한 마커를 따라다니게, 카메라 뒤로 가면 숨김
  if (selectedIndex >= 0) {
    const p = markers.screenPosition(viewProj, selectedIndex, canvas.clientWidth, canvas.clientHeight);
    popup.hidden = !p;
    if (p) {
      const rect = canvas.getBoundingClientRect();
      popup.style.left = `${rect.left + p.x}px`;
      popup.style.top = `${rect.top + p.y}px`;
    }
  }

  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
