import { createProgram } from './shaders.js';

const vertexSrc = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in float aStatus; // 0 침수, 1 위험, 2 안전 (flood.js의 판정 결과)

uniform mat4 uViewProj;
uniform int uSelected;     // 선택된 마커 번호, 없으면 -1
uniform float uPointSize;  // 마커 크기 (화면 픽셀)

out vec3 vColor;

void main() {
  vColor = aStatus < 0.5 ? vec3(0.9, 0.2, 0.2)    // 침수
         : aStatus < 1.5 ? vec3(0.95, 0.8, 0.2)   // 위험 (1m 이내)
         :                 vec3(0.2, 0.8, 0.3);   // 안전
  gl_Position = uViewProj * vec4(aPosition, 1.0);
  gl_PointSize = (gl_VertexID == uSelected ? 1.6 : 1.0) * uPointSize;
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
  const uSelected = gl.getUniformLocation(program, 'uSelected');
  const uPointSize = gl.getUniformLocation(program, 'uPointSize');
  // 손가락으로 누르는 화면은 마커와 누르는 범위를 키움
  const touch = matchMedia('(pointer: coarse)');
  const sizeCss = () => (touch.matches ? 24 : 16);
  let positions = new Float32Array(0);
  let count = 0;

  // 지역이 바뀔 때 마커 위치(메시 좌표)를 교체
  function setData(newPositions) {
    positions = newPositions;
    count = newPositions.length / 3;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers[0]);
    gl.bufferData(gl.ARRAY_BUFFER, newPositions, gl.STATIC_DRAW);
  }

  // 수위가 바뀔 때 마커별 상태(0 침수, 1 위험, 2 안전)를 교체
  function setStatus(statuses) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers[1]);
    gl.bufferData(gl.ARRAY_BUFFER, statuses, gl.DYNAMIC_DRAW);
  }

  function draw(viewProj, selected = -1) {
    gl.useProgram(program);
    gl.uniformMatrix4fv(uViewProj, false, viewProj);
    gl.uniform1i(uSelected, selected);
    gl.uniform1f(uPointSize, sizeCss() * devicePixelRatio);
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

  // 화면 좌표(x, y)에서 마커 크기만큼 안의 가장 가까운 마커 번호, 없으면 -1 (visible(i)가 false인 가려진 마커는 제외)
  function pick(viewProj, x, y, width, height, visible = () => true) {
    let best = -1, bestDist = sizeCss() * 0.6 + 6; // 마커 반지름보다 조금 넉넉하게
    for (let i = 0; i < count; i++) {
      const p = screenPosition(viewProj, i, width, height);
      if (!p) continue;
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < bestDist && visible(i)) { bestDist = d; best = i; } // 가림 검사는 가까운 후보만 (비용이 큼)
    }
    return best;
  }

  return { setData, setStatus, draw, pick, screenPosition };
}