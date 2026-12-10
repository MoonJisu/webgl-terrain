import { lookAt } from './mat4.js';

const UP = [0, 1, 0];
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

// 오빗 카메라: target을 중심으로 yaw(좌우)·pitch(위아래)·distance(거리)로 위치 결정
export function createCamera(canvas) {
  const target = [0, 0, 0];   // 바라보는 중심점
  const position = [0, 0, 0];
  let yaw = Math.PI / 2;      // 남쪽에서 북쪽을 바라봄
  let pitch = 0.5;            // 내려다보는 각도 (라디안)
  let distance = 600;
  let panning = false;        // 오른쪽 버튼(또는 Shift) 드래그는 회전 대신 이동
  let moved = 0;              // 이번 드래그에서 움직인 거리 (클릭과 구분용)
  const keys = new Set();
  // 화면에 닿은 손가락(마우스) 위치: 한 개면 회전·이동, 두 개면 벌리고 오므려 확대 + 함께 끌어 이동
  // (터치는 movementX가 브라우저마다 0일 수 있어 위치 차이를 직접 계산)
  const pointers = new Map();

  // 화면에서 (dx, dy)픽셀 끈 만큼 땅이 따라오게, 멀리서 볼수록 크게
  function pan(dx, dy) {
    const k = (1.15 * distance) / canvas.clientHeight; // 시야각 60°에서 화면 1픽셀 ≈ 땅 위 거리
    const my = dy / Math.max(Math.sin(pitch), 0.3); // 비스듬히 볼수록 앞뒤가 눌려 보이는 만큼 보정
    const fx = -Math.cos(yaw), fz = -Math.sin(yaw); // 화면 위쪽 = 지면 위 앞쪽
    target[0] += (fz * dx + fx * my) * k;
    target[2] += (-fx * dx + fz * my) * k;
  }
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (pointers.size === 0) moved = 0;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    panning = e.button === 2 || e.shiftKey;
    canvas.setPointerCapture(e.pointerId); // 캔버스 밖으로 나가도 드래그 유지
  });
  const release = (e) => pointers.delete(e.pointerId);
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('contextmenu', (e) => e.preventDefault()); // 오른쪽 드래그 때 메뉴가 뜨지 않게
  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const before = pointers.size === 2 ? spread() : null;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    moved += Math.abs(dx) + Math.abs(dy);
    if (before) {
      const after = spread();
      if (after.d > 0 && before.d > 0) distance = clamp((distance * before.d) / after.d, 50, 1500);
      pan(after.x - before.x, after.y - before.y);
      return;
    }
    if (pointers.size > 2) return;
    if (panning) return pan(dx, dy);
    yaw -= dx * 0.005;
    pitch = clamp(pitch + dy * 0.005, 0.05, 1.5); // 땅 밑으로, 수직 넘어로 가지 않게
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault(); // 페이지 스크롤 막기
    distance = clamp(distance * Math.exp(e.deltaY * 0.001), 50, 1500);
  }, { passive: false });

  // 글자를 입력하는 칸(챗봇·재난문자 등)에서 누른 키는 지도 이동으로 쓰지 않음
  const typing = (el) => el instanceof Element && (el.closest('input, textarea, select, [contenteditable]') !== null);
  addEventListener('keydown', (e) => { if (!typing(e.target)) keys.add(e.code); });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('focusin', (e) => { if (typing(e.target)) keys.clear(); }); // 누른 채로 입력칸에 들어가도 멈추게
  addEventListener('blur', () => keys.clear()); // 창을 벗어나면 keyup을 못 받아 계속 움직이는 것 방지

  function update(dt) {
    // WASD: 화면 기준 앞·옆으로 중심점 이동 (멀리서 볼수록 빠르게)
    const speed = distance * dt;
    const fx = -Math.cos(yaw), fz = -Math.sin(yaw); // 지면 위 앞쪽 방향
    if (keys.has('KeyW')) { target[0] += fx * speed; target[2] += fz * speed; }
    if (keys.has('KeyS')) { target[0] -= fx * speed; target[2] -= fz * speed; }
    if (keys.has('KeyD')) { target[0] -= fz * speed; target[2] += fx * speed; }
    if (keys.has('KeyA')) { target[0] += fz * speed; target[2] -= fx * speed; }

    position[0] = target[0] + distance * Math.cos(pitch) * Math.cos(yaw);
    position[1] = target[1] + distance * Math.sin(pitch);
    position[2] = target[2] + distance * Math.cos(pitch) * Math.sin(yaw);
  }

  return {
    update,
    viewMatrix: () => lookAt(position, target, UP),
    position,
    // 지도의 (x, z) 지점을 d 거리에서 바라보기, 각도를 주면 그 방향으로
    focus(x, z, d, angles = {}) {
      target[0] = x;
      target[2] = z;
      distance = clamp(d, 50, 1500);
      yaw = angles.yaw ?? yaw;
      pitch = angles.pitch ?? pitch;
    },
    zoom(factor) { distance = clamp(distance * factor, 50, 1500); },
    get dragged() { return moved > 3; }, // 3픽셀 넘게 움직였으면 클릭이 아니라 드래그
  };
}