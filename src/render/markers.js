import { createProgram } from './shaders.js';

const vertexSrc = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in float aElevation; // 대피소 해발고도 (m)

uniform mat4 uViewProj;
uniform float uWaterLevel; // 수위 (m)
uniform int uSelected;     // 선택된 마커 번호, 없으면 -1
uniform float uPixelRatio; // 레티나에서도 같은 크기로 보이게

out vec3 vColor;

void main() {
  float margin = aElevation - uWaterLevel; // 물이 닿기까지 남은 높이
  vColor = margin <= 0.0 ? vec3(0.9, 0.2, 0.2)    // 침수
         : margin <= 1.0 ? vec3(0.95, 0.8, 0.2)   // 위험 (1m 이내)
         :                 vec3(0.2, 0.8, 0.3);   // 안전
  gl_Position = uViewProj * vec4(aPosition, 1.0);
  gl_PointSize = (gl_VertexID == uSelected ? 26.0 : 16.0) * uPixelRatio;
}`;

const fragmentSrc = `#version 300 es
precision highp float;

in vec3 vColor;
out vec4 outColor;

void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r2 = dot(p, p);
  if (r2 > 0.25) discard; // 사각형 점을 원으로 깎기
  outColor = vec4(r2 > 0.16 ? vec3(1.0) : vColor, 1.0); // 흰 테두리로 지형 위에서 잘 보이게
}`;

export function createMarkers(gl) {
  const program = createProgram(gl, vertexSrc, fragmentSrc);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buffers = [3, 1].map((size, loc) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
    return buffer;
  });
  gl.bindVertexArray(null);

  const uViewProj = gl.getUniformLocation(program, 'uViewProj');
  const uWaterLevel = gl.getUniformLocation(program, 'uWaterLevel');
  const uSelected = gl.getUniformLocation(program, 'uSelected');
  const uPixelRatio = gl.getUniformLocation(program, 'uPixelRatio');
  let positions = new Float32Array(0);
  let count = 0;

  // 지역이 바뀔 때 마커 위치(메시 좌표)와 해발고도(m)를 교체
  function setData(newPositions, elevations) {
    positions = newPositions;
    count = elevations.length;
    [newPositions, elevations].forEach((data, i) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffers[i]);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    });
  }

  function draw(viewProj, waterLevelMeters, selected = -1) {
    gl.useProgram(program);
    gl.uniformMatrix4fv(uViewProj, false, viewProj);
    gl.uniform1f(uWaterLevel, waterLevelMeters);
    gl.uniform1i(uSelected, selected);
    gl.uniform1f(uPixelRatio, devicePixelRatio);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.POINTS, 0, count);
  }

  // i번째 마커의 화면 좌표 (캔버스 기준 CSS 픽셀), 카메라 뒤쪽이면 null
  function screenPosition(viewProj, i, width, height) {
    const m = viewProj;
    const [px, py, pz] = positions.subarray(i * 3, i * 3 + 3);
    const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
    if (w <= 0) return null;
    return {
      x: (((m[0] * px + m[4] * py + m[8] * pz + m[12]) / w) * 0.5 + 0.5) * width,
      y: (0.5 - ((m[1] * px + m[5] * py + m[9] * pz + m[13]) / w) * 0.5) * height,
    };
  }

  // 화면 좌표(x, y)에서 radius 픽셀 안의 가장 가까운 마커 번호, 없으면 -1
  // shortcut: 산에 가려진 마커도 선택됨, 마커가 많아지면 깊이까지 비교
  function pick(viewProj, x, y, width, height, radius = 15) {
    let best = -1, bestDist = radius;
    for (let i = 0; i < count; i++) {
      const p = screenPosition(viewProj, i, width, height);
      if (!p) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestDist) { bestDist = d; best = i; }
    }
    return best;
  }

  return { setData, draw, pick, screenPosition };
}