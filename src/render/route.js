import { createProgram } from './shaders.js';

// 대피 경로: 촘촘한 점을 이어 굵은 선처럼 그리고, 첫 점(출발점)은 크게 그림
const vertexSrc = `#version 300 es
layout(location = 0) in vec3 aPosition;
uniform mat4 uViewProj;
uniform float uSize;
void main() {
  gl_Position = uViewProj * vec4(aPosition, 1.0);
  gl_PointSize = uSize;
}`;

const fragmentSrc = `#version 300 es
precision highp float;
uniform vec3 uColor;
out vec4 outColor;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float r2 = dot(p, p);
  if (r2 > 0.25) discard;
  outColor = vec4(r2 > 0.12 ? vec3(1.0) : uColor, 1.0); // 흰 테두리
}`;

export function createRoute(gl) {
  const program = createProgram(gl, vertexSrc, fragmentSrc);
  const uViewProj = gl.getUniformLocation(program, 'uViewProj');
  const uSize = gl.getUniformLocation(program, 'uSize');
  const uColor = gl.getUniformLocation(program, 'uColor');
  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);
  let count = 0;

  // points: [출발점 x,y,z, 경로 점들...] (메시 좌표), 비우려면 빈 배열
  function setData(points) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.DYNAMIC_DRAW);
    count = points.length / 3;
  }

  function draw(viewProj) {
    if (count === 0) return;
    gl.useProgram(program);
    gl.uniformMatrix4fv(uViewProj, false, viewProj);
    gl.bindVertexArray(vao);
    gl.uniform1f(uSize, 9 * devicePixelRatio);
    gl.uniform3f(uColor, 0.96, 0.45, 0.1); // 주황: 걷는 길
    gl.drawArrays(gl.POINTS, 1, count - 1);
    gl.uniform1f(uSize, 22 * devicePixelRatio);
    gl.uniform3f(uColor, 0.15, 0.39, 0.92); // 파랑: 출발점
    gl.drawArrays(gl.POINTS, 0, 1);
  }

  return { setData, draw };
}
