"""AI 정확도 평가: 실행 중인 백엔드(localhost:8080)에 평가 문제를 보내고 정답과 비교해 채점.

실행: python3 eval/run_eval.py            (둘 다, 약 5분·약 1,700원)
      python3 eval/run_eval.py alert      (재난문자만)
      python3 eval/run_eval.py assist     (도우미만)
결과: eval/results/<시각>.jsonl (문제별 원본), eval/RESULTS.md (요약)
"""
import json
import sys
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

API = "http://localhost:8080"
HERE = Path(__file__).parent
WALK = os.environ.get("OSRM_URL", "http://localhost:5001") + "/route/v1/foot/{},{};{},{}?overview=false"  # scripts/osrm.sh로 띄운 서버


def call(method, url, body=None):
    req = urllib.request.Request(url, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"Content-Type": "application/json", "User-Agent": "floodsim-eval/0.1"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.load(r)


def post(path, body):
    """(응답, 걸린 초, 오류 메시지)"""
    t = time.time()
    try:
        return call("POST", API + path, body), time.time() - t, None
    except urllib.error.HTTPError as e:
        return None, time.time() - t, f"HTTP {e.code}: {e.read().decode(errors='replace')[:200]}"
    except Exception as e:  # 서버가 꺼져 있거나 시간 초과
        return None, time.time() - t, str(e)


def grade_alert(case):
    got, secs, err = post("/api/alerts/parse", {"text": case["text"]})
    if got and got.get("summary", "").startswith("AI 없이"):  # 호출 제한·AI 실패로 규칙 해석이 대신 답함: AI 점수에 넣지 않음
        got, err = None, "AI 대신 규칙 해석이 답함 (호출 제한 또는 AI 실패)"
    e = case["expected"]
    if got is None:
        g = {k: False for k in ("type", "regions", "height", "time")}
    else:
        g = {
            "type": got["alertType"] == e["alertType"],
            # regionsAlt: 사람이 읽어도 둘 다 맞는 경우 (예: 바다에서 난 지진의 영향 지역)
            "regions": any(sorted(got["regions"]) == sorted(r) for r in [e["regions"], *e.get("regionsAlt", [])]),
            "height": abs(got["waveHeightMeters"] - e["waveHeightMeters"]) <= 0.05,
            "time": got["arrivalTime"] == e["arrivalTime"],
        }
    g["all"] = all(g.values())
    return {"id": case["id"], "tags": case["tags"], "grade": g, "latency_s": round(secs, 1), "error": err, "got": got}


def walk_seconds(a, b):
    try:
        r = call("GET", WALK.format(a["lon"], a["lat"], b["lon"], b["lat"]))
        return r["routes"][0]["duration"] if r.get("code") == "Ok" and r["routes"] else None
    except Exception:
        return None


def nearest(lat, lon, level, limit):
    q = urllib.parse.urlencode({"lat": lat, "lon": lon, "level": level, "limit": limit})
    return call("GET", f"{API}/api/shelters/nearest?{q}")


def grade_assist(case):
    # 여러 번 주고받은 대화는 messages로, 한 번 묻는 문제는 text로 적음
    turns = case.get("messages") or [{"role": "user", "text": case["text"]}]
    got, secs, err = post("/api/assist", {"messages": turns, "context": case["context"]})
    e = case["expected"]
    m = got and got.get("map")
    g = {"map": got is not None and bool(m) == e["map"]}
    note = {}
    if e["map"]:
        if m:
            start, level, shelter = m["start"], m["level"], m["shelter"]
            near = nearest(start["lat"], start["lon"], 0, 1)
            note["start_region"] = near[0]["region"] if near else None
            g["region"] = note["start_region"] == e["region"]
            g["level"] = abs(level - e["level"]) < 0.01
            g["safe"] = shelter["elevation"] - level > 1
            # 채점용으로 따로 구한 도보 시간: 출발점 근처 안전한 대피소 3곳 + 추천한 곳
            cands = {s["id"]: s for s in nearest(start["lat"], start["lon"], level, 3)}
            cands[shelter["id"]] = shelter
            times = {i: walk_seconds(start, s) for i, s in cands.items()}
            note["walk_min"] = {cands[i]["name"]: round(t / 60, 1) for i, t in times.items() if t is not None}
            known = [t for t in times.values() if t is not None]
            g["fastest"] = times[shelter["id"]] is not None and times[shelter["id"]] <= min(known) + 60
            plain = lambda s: "".join(s.split())
            g["consistent"] = plain(shelter["name"].split("(")[0]) in plain(got["reply"])
            note["shelter"] = shelter["name"]
        else:
            for k in ("region", "level", "safe", "fastest", "consistent"):
                g[k] = False
        if e.get("vertical"):
            g["vertical"] = got is not None and "층" in got["reply"]
    g["all"] = all(g.values())
    return {"id": case["id"], "tags": case["tags"], "grade": g, "latency_s": round(secs, 1), "error": err,
            "note": note, "reply": got and got.get("reply")}


def rate(rows, key):
    xs = [r["grade"][key] for r in rows if key in r["grade"]]
    return f"{sum(xs)}/{len(xs)} ({100 * sum(xs) / len(xs):.0f}%)" if xs else "-"


def summary(name, rows, keys, labels):
    lat = [r["latency_s"] for r in rows]
    out = [f"### {name} ({len(rows)}건)", "", "| 항목 | 맞음 |", "|---|---|"]
    out += [f"| {labels[k]} | {rate(rows, k)} |" for k in keys]
    out += ["", f"응답 시간: 평균 {sum(lat) / len(lat):.1f}초, 최대 {max(lat):.1f}초", ""]
    wrong = [r for r in rows if not r["grade"]["all"]]
    if wrong:
        out += ["틀린 문제:", ""]
        for r in wrong:
            bad = ", ".join(labels[k] for k, v in r["grade"].items() if k != "all" and not v)
            out.append(f"- {r['id']} ({', '.join(r['tags'])}): {bad}" + (f" — 오류 {r['error']}" if r["error"] else ""))
        out.append("")
    return out


def main():
    which = sys.argv[1] if len(sys.argv) > 1 else "all"
    assert which in ("all", "alert", "assist"), "사용법: run_eval.py [all|alert|assist]"
    stamp = datetime.now().strftime("%Y%m%d-%H%M")
    (HERE / "results").mkdir(exist_ok=True)
    out = HERE / "results" / f"{stamp}.jsonl"
    md = [f"# AI 정확도 평가 결과", "", f"{datetime.now():%Y-%m-%d %H:%M} 실행, 모델 claude-opus-5-5 (effort low), 문제와 채점 방법은 [CASES.md](CASES.md)", ""]
    with out.open("w") as f:
        if which in ("all", "alert"):
            rows = []
            for c in json.load(open(HERE / "alert_cases.json")):
                rows.append(grade_alert(c))
                f.write(json.dumps({"kind": "alert", **rows[-1]}, ensure_ascii=False) + "\n")
                print(c["id"], "O" if rows[-1]["grade"]["all"] else "X", flush=True)
            md += summary("재난문자 해석", rows, ["all", "type", "regions", "height", "time"],
                          {"all": "**완전 정답**", "type": "종류", "regions": "지역", "height": "높이", "time": "도달 시각"})
        if which in ("all", "assist"):
            rows = []
            for c in json.load(open(HERE / "assist_cases.json")):
                rows.append(grade_assist(c))
                f.write(json.dumps({"kind": "assist", **rows[-1]}, ensure_ascii=False) + "\n")
                print(c["id"], "O" if rows[-1]["grade"]["all"] else "X", flush=True)
            md += summary("대피 도우미", rows, ["all", "map", "region", "level", "safe", "fastest", "consistent", "vertical"],
                          {"all": "**완전 정답**", "map": "지도 표시", "region": "출발 지역", "level": "수위", "safe": "안전한 대피소",
                           "fastest": "가장 빠른 곳", "consistent": "답과 지도 일치", "vertical": "수직 대피 안내"})
    if which == "all":
        (HERE / "RESULTS.md").write_text("\n".join(md))
    print("\n".join(md))
    print("원본:", out)


if __name__ == "__main__":
    main()
