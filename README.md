<div align="center">

# 🌊 대피소 침수 시뮬레이터

**바닷물이 차오르면, 우리 동네 지진해일 대피소는 안전할까?**

실제 한국 지형 위에서 수위를 올려 보며 잠기는 땅과 대피소를 확인하고,<br>
AI가 지금 위치에서 가장 빨리 걸어갈 수 있는 안전한 대피소를 찾아 주는 3D 웹 시뮬레이터

![WebGL2](https://img.shields.io/badge/WebGL2-라이브러리_없이_직접-990000?logo=webgl&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES_Modules-F7DF1E?logo=javascript&logoColor=black)
![Spring Boot](https://img.shields.io/badge/Spring_Boot-4-6DB33F?logo=springboot&logoColor=white)
![PostGIS](https://img.shields.io/badge/PostgreSQL-PostGIS-4169E1?logo=postgresql&logoColor=white)
![Claude](https://img.shields.io/badge/Claude_API-도구_사용_에이전트-D97757?logo=anthropic&logoColor=white)

<img src="docs/flood.jpg" alt="부산 수위 10m 침수 화면: 잠긴 땅이 파랗게, 대피소가 상태별 색으로 표시됨" width="820">

<sub>부산광역시, 수위 10m — 바다와 이어진 낮은 땅만 파랗게 잠기고, 대피소는 🟢 안전 · 🟡 위험 · 🔴 침수로 표시</sub>

</div>

<br>

## ✨ 한눈에 보기

| 기능 | 내용 |
|---|---|
| 🗺️ **실제 지형 3D** | 고도 타일 + 위성사진으로 동해안 13개 시·군 지형을 직접 그린 WebGL2 렌더러 |
| 🌊 **현실적인 침수** | 수위만 비교하지 않고, 바다와 이어진 땅만 잠기게 계산 (산에 막힌 분지는 안 잠김) |
| 🏃 **도보 대피 경로** | 내 위치나 지도에서 고른 곳에서 실제 도로로 가장 빨리 걸어갈 수 있는 안전한 대피소까지 |
| 🤖 **AI 대피 도우미** | "광안리에 아이랑 있어"라고 말하면 Claude가 도구를 골라 써서 대피소를 찾고 지도에 표시 |
| ✅ **검증된 AI** | 직접 만든 평가 문제 46개로 자동 채점 — 재난문자 해석 100%, 대피 도우미 100% |

<br>

## 🤖 AI 기능

<table>
<tr>
<td width="58%"><img src="docs/assist.jpg" alt="AI 대피 도우미가 광안리에서 수영구청까지 도보 경로를 안내하는 화면"></td>
<td>

### 💬 AI 대피 도우미

지도 오른쪽 아래 💬 버튼으로 열어 상황을 말하면,

1. 📍 **장소 검색** — "광안리 해수욕장" → 좌표
2. 🏠 **안전 대피소 조회** — 그 수위에서도 안전한 가까운 대피소
3. 🚶 **도보 경로 비교** — 실제 도로로 걷는 시간
4. 🗺️ **지도 표시** — 지역 · 수위 · 경로를 3D 지도에 바로 반영

Claude가 위 도구를 **스스로 골라 쓰고**, 아이 · 노인 · 부상자와 함께인지, 해일 도달까지 몇 분 남았는지 따져 수직 대피(건물 3층 이상)까지 안내해요. 대피소 · 거리 · 시간은 **도구 결과만** 쓰게 해 지어낸 정보가 섞이지 않아요.

</td>
</tr>
<tr>
<td><img src="docs/alert.jpg" alt="재난문자를 AI로 해석해 지역과 수위를 자동 설정한 화면"></td>
<td>

### 🚨 재난문자 AI 해석

받은 재난문자를 붙여 넣으면 Claude가 정해진 형식(구조화 출력)으로 뽑아 앱에 바로 반영해요.

| 뽑는 값 | 예시 |
|---|---|
| 경보 종류 | 지진해일 경보 |
| 지역 | 부산광역시 |
| 예상 높이 | 3m → 수위 자동 설정 |
| 도달 시각 | 15:55 (24분 남음) |

AI 결과도 서버에서 한 번 더 검증 (지역은 DB에 있는 이름만, 높이 · 시각은 범위 · 형식 확인)하고, 경로를 찾으면 **제때 도착할 수 있는지** 알려 줘요.

</td>
</tr>
</table>

### ✅ AI 정확도 평가

직접 만든 평가 문제로 실제 백엔드를 호출해 자동 채점 — [문제 · 정답 · 채점 방법](eval/CASES.md) · [결과](eval/RESULTS.md)

| 기능 | 채점 항목 | 문제 수 | 완전 정답 | 평균 응답 |
|---|---|:---:|:---:|:---:|
| 🚨 재난문자 해석 | 종류 · 지역 · 높이 · 도달 시각 | 38 | **100%** | 2.3초 |
| 💬 대피 도우미 | 지도 표시 · 출발 지역 · 수위 · 안전 · 가장 빠른 대피소 · 답과 지도 일치 | 22 | **100%** | 8.4초 |

> 문제에는 영어 문자, "오후 3시 7분" 같은 시각 표기, cm 단위, 앱 지역 목록 밖의 지명(경남 고성 vs 강원 고성), 훈련 문자, 위치를 모르는 질문까지 섞었어요. 처음 46문제를 다 맞힌 뒤에는 정정 문자, 오타, "해안에서 500m" 같은 거리 숫자 함정, 여러 번 주고받는 대화, 지시 무시 요청, 서울 같은 내륙 위치처럼 어려운 문제 14개를 더했어요. 같은 문제를 AI 없이 규칙으로만 읽으면 재난문자 38건 중 33건을 맞혀요 (AI를 못 쓸 때 대신 쓰는 방식). "가장 빠른 대피소"는 채점 스크립트가 도보 경로를 따로 구해 AI의 선택과 비교해요. 각 1회 실행 결과라 다시 돌리면 1~2건은 달라질 수 있어요.

<br>

## 🗺️ 전체 기능

<table>
<tr>
<td valign="top">

**지형과 침수**
- 지진해일 긴급대피장소가 있는 동해안 **13개 시·군** 선택
- 고도 타일로 만든 3D 지형에 위성사진을 입혀 대피소가 있는 범위만 표시
- 슬라이더나 평상시 · +1m · +5m · +10m · +20m 버튼으로 수위 조절
- 침수 면적과 침수 · 위험 대피소 수 통계

**대피소**
- 해발고도와 수위를 비교해 🟢 안전 · 🟡 위험(1m 이내) · 🔴 침수
- 마커를 누르면 팝업 (화면을 돌려도 마커를 따라감), 네이버 · 구글 지도 길찾기
- 침수 · 위험 대피소에서 가장 가까운 안전한 대피소 3곳 안내
- 해발고도 낮은 순 목록, 누르면 지도가 그 대피소로 이동

</td>
<td width="34%" align="center" valign="top">
<img src="docs/mobile.jpg" alt="휴대폰 화면" width="230"><br>
<sub>📱 휴대폰 터치 조작 지원</sub>
</td>
</tr>
</table>

**대피 경로**
- 📍 내 위치(GPS) 또는 🗺️ 지도에서 고른 지점에서 출발
- 그 수위에서도 안전한 대피소 중 실제 도로로 가장 빨리 걷는 곳까지 경로를 3D 지도에 그림
- 수위를 바꾸면 경로를 다시 계산, 구글 지도 도보 길 안내로 바로 이동

**데이터**
- 백엔드가 공공데이터 API에서 대피소를 매일 받아 DB에 저장 (백엔드가 꺼져 있으면 저장해 둔 파일 사용)

<br>

## 🏗️ 구조

```mermaid
flowchart LR
    T["🛰️ 고도 타일 · 위성사진"] --> B["🖥️ 브라우저<br>WebGL2 지형 · 침수 · 경로"]
    B --> API & AL & AG
    subgraph S["⚙️ Spring Boot"]
        API["대피소 API"]
        AL["재난문자 해석"]
        AG["AI 대피 도우미<br>(도구 사용 루프)"]
    end
    G["🏛️ 행정안전부 공공데이터"] -- 매일 갱신 --> DB[("🗄️ PostgreSQL<br>+ PostGIS")]
    API --> DB
    AG --> DB
    AL & AG --> C["🤖 Claude API"]
    AG --> O["🗺️ OpenStreetMap<br>장소 검색 · 도보 경로"]
```

<details>
<summary><b>📁 폴더 구조</b></summary>

```
index.html          화면 레이아웃과 스타일
src/
  main.js           데이터 불러오기, 지역 선택, 목록·팝업, 대피 경로, AI 기능, 렌더 루프
  flood.js          침수·위험·안전 판정과 침수 면적 계산
  geo/tiles.js      고도 타일·위성사진 다운로드와 위경도 ↔ 지도 좌표 변환
  render/           WebGL 그리기 (셰이더, 지형 메시, 마커, 대피 경로, 카메라, 행렬)
data/shelters.json  백엔드에 연결하지 못할 때 쓰는 대피소 데이터
backend/            Spring Boot + PostGIS 대피소 · AI API
eval/               AI 정확도 평가 문제와 채점 스크립트
```

</details>

<details>
<summary><b>🔌 백엔드 API</b></summary>

| 요청 | 응답 |
|---|---|
| `GET /api/shelters` | 전체 대피소 |
| `GET /api/shelters?bbox=minLon,minLat,maxLon,maxLat` | 지도 범위 안의 대피소 |
| `GET /api/shelters/nearest?lat=..&lon=..&level=5` | 수위 5m에서도 안전한 가까운 대피소 3곳과 거리(m) |
| `POST /api/alerts/parse` `{"text": "재난문자"}` | 경보 종류, 지역, 예상 높이(m), 도달 시각(HH:mm), 한 줄 요약 (AI를 못 쓰면 규칙으로 읽음) |
| `POST /api/assist` `{"messages": [...], "context": {...}}` | AI 대피 도우미 답변과 지도에 표시할 출발점 · 대피소 · 수위 |
| `POST /api/assist/stream` (같은 본문) | 위와 같은 결과를 진행 상황(`progress`)과 함께 이벤트 스트림으로 |

AI 요청은 한 사람(IP)당 한 시간에 재난문자 60번 · 도우미 30번, 서버 전체 하루 1000번까지예요.

</details>

<details>
<summary><b>🎮 조작법</b></summary>

| 🖱️ PC | 📱 휴대폰 | 동작 |
|---|---|---|
| 드래그 | 한 손가락 끌기 | 회전 |
| 오른쪽 드래그 (또는 Shift + 드래그) · W A S D | 두 손가락 함께 끌기 | 이동 |
| 마우스 휠 · + / − 버튼 | 두 손가락 벌리기 · 오므리기 | 확대 / 축소 |
| ⟲ 버튼 | ⟲ 버튼 | 처음 시점으로 |
| 마커에 커서 올리기 | — | 대피소 이름 |
| 마커 클릭 (빈 곳 클릭: 닫기) | 마커 탭 | 대피소 정보 |

| 버튼 · 입력 | 동작 |
|---|---|
| 수위 버튼 | 평상시 · +1m · +5m · +10m · +20m 바로 적용 |
| 목록 클릭 | 해당 대피소로 이동 |
| 📍 내 위치에서 | 현재 위치에서 대피 경로 찾기 |
| 🗺️ 지도에서 고르기 → 지도 클릭 | 누른 곳에서 대피 경로 찾기 |
| 재난문자 붙여 넣기 → AI로 해석하기 | 지역 · 수위 자동 설정 (예시 문자 넣기로 시연 가능) |
| 💬 버튼 → 상황 입력 → 보내기 (Enter) | 추천 대피소 안내와 지도에 경로 표시, 이어서 질문 가능 |

</details>

<br>

## 🛠️ 기술 스택

| 영역 | 사용 기술 |
|---|---|
| 프론트엔드 | JavaScript (ES Modules) · WebGL2 · GLSL ES 3.0 — 3D 라이브러리 없이 직접 구현 |
| 백엔드 | Java 17 · Spring Boot 4 · PostgreSQL + PostGIS · Flyway · Docker Compose |
| AI | Claude API (Anthropic Java SDK) — 구조화 출력, 도구 사용 에이전트 루프, 자동 평가 |

## 📚 데이터 출처

- 지형: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/)
- 위성사진: Esri World Imagery (Esri, Maxar, Earthstar Geographics)
- 대피소: 행정안전부 지진해일 긴급대피장소
- 장소 검색: [Nominatim](https://nominatim.org/) (OpenStreetMap)
- 도보 경로: [OSRM](https://project-osrm.org/) (routing.openstreetmap.de) · © [OpenStreetMap](https://www.openstreetmap.org/copyright) 기여자
