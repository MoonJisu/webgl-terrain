package io.github.moonjisu.floodsim;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

import jakarta.servlet.http.HttpServletRequest;

// AI 호출 제한: 한 사람(IP)이 한 시간에 쓸 수 있는 횟수 + 서버 전체 하루 횟수 (호출마다 요금이 나가서)
// shortcut: 서버 메모리에만 저장 (재시작하면 초기화, 서버가 여러 대면 따로 셈), 여러 대로 늘리면 Redis 등으로 옮김
@Component
public class RateLimiter {
	static final int DAILY_TOTAL = 1000;
	private static final long HOUR = 3_600_000, DAY = 86_400_000;

	private record Window(long start, int count) {}

	private final Map<String, Window> windows = new ConcurrentHashMap<>();

	// 넘으면 429를 던짐, kind는 기능 이름 (재난문자·도우미를 따로 셈)
	public void check(HttpServletRequest request, String kind, int perHour) {
		check(clientIp(request), kind, perHour, System.currentTimeMillis());
	}

	void check(String ip, String kind, int perHour, long now) {
		if (windows.size() > 10_000) windows.values().removeIf(w -> now - w.start() >= DAY); // 오래된 기록 정리
		// 한 사람 제한을 먼저 봐서, 막힌 요청이 서버 전체 횟수를 깎지 않게 함
		if (!take(kind + "|" + ip, perHour, HOUR, now)) {
			throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "AI 질문이 너무 많아요. 한 시간쯤 뒤에 다시 시도해 주세요");
		}
		if (!take("total", DAILY_TOTAL, DAY, now)) {
			throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "오늘 AI 사용량을 모두 썼어요. 내일 다시 시도해 주세요");
		}
	}

	private boolean take(String key, int limit, long length, long now) {
		Window w = windows.compute(key, (k, old) -> old == null || now - old.start() >= length
				? new Window(now, 1) : new Window(old.start(), old.count() + 1));
		return w.count() <= limit;
	}

	// shortcut: 접속한 주소를 그대로 씀, 프록시(로드밸런서) 뒤에 배포하면 server.forward-headers-strategy=native로 실제 주소를 받음
	private static String clientIp(HttpServletRequest request) {
		return request.getRemoteAddr();
	}
}
