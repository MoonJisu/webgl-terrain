// 주의: 백틱 바로 뒤에 #version이 와야 함 (앞에 줄바꿈이 있으면 컴파일 실패)
export const vertexSrc = `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec2 aUV; // 위성사진 좌표

uniform mat4 uViewProj;
uniform ivec2 uMaskSize; // 잠김 텍스처(= 지형 격자)의 가로·세로 칸 수

out vec3 vNormal;
out vec2 vUV;
out float vHeight;
out vec2 vMaskUV;

void main() {
  vNormal = aNormal;
  vUV = aUV;
  // 정점 번호 = 행 * 가로 + 열 → 잠김 텍스처에서 이 정점 칸의 가운데
  vMaskUV = (vec2(gl_VertexID % uMaskSize.x, gl_VertexID / uMaskSize.x) + 0.5) / vec2(uMaskSize);
  vHeight = aPosition.y; 
  gl_Position = uViewProj * vec4(aPosition, 1.0);
}`;

export const fragmentSrc = `#version 300 es
precision highp float;

in vec3 vNormal;
in vec2 vUV;
in float vHeight;
in vec2 vMaskUV;

uniform vec3 uLightDir;
uniform float uWaterLevel; // 메시 단위로 변환된 수위
uniform sampler2D uImagery; // 위성사진
uniform sampler2D uFloodMask; // 잠김 여부 (flood.js floodMask), 선형 보간으로 경계를 매끈하게

out vec4 outColor;

const vec3 FLOOD = vec3(0.3, 0.7, 0.95); // 새로 잠긴 땅

void main() {
  // 사진에 이미 그림자가 있어서 조명은 산의 입체감만 살짝 더함
  float diffuse = max(dot(normalize(vNormal), uLightDir), 0.0);
  vec3 color = texture(uImagery, vUV).rgb * (0.7 + 0.45 * diffuse);

  // 원래 바다(해발 0m 이하)는 사진 그대로, 바다와 이어져 새로 잠긴 땅만 물색으로
  float depth = max(uWaterLevel - vHeight, 0.0);
  // 0/1 칸 값을 픽셀마다 보간한 뒤 0.5 근처에서 잘라, 격자 계단 대신 둥근 경계가 되게
  float flooded = smoothstep(0.4, 0.6, texture(uFloodMask, vMaskUV).r);
  if (vHeight > 0.0) {
    vec3 water = mix(color, FLOOD, clamp(0.55 + depth * 0.05, 0.55, 0.9)); // 깊을수록 진하게
    color = mix(color, water, flooded);
  }
  outColor = vec4(color, 1.0);
}`;

export function createProgram(gl, vsSrc, fsSrc) {
  const program = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vsSrc], [gl.FRAGMENT_SHADER, fsSrc]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  return program;
}