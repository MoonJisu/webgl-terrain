package io.github.moonjisu.floodsim;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

class RateLimiterTests {
	@Test
	void blocksAfterLimitPerIpAndResetsNextHour() {
		RateLimiter limiter = new RateLimiter();
		for (int i = 0; i < 3; i++) limiter.check("1.1.1.1", "assist", 3, 0);
		assertThatThrownBy(() -> limiter.check("1.1.1.1", "assist", 3, 1000)).isInstanceOf(ResponseStatusException.class);
		limiter.check("2.2.2.2", "assist", 3, 1000); // 다른 사람은 따로 셈
		limiter.check("1.1.1.1", "alert", 3, 1000); // 다른 기능도 따로 셈
		limiter.check("1.1.1.1", "assist", 3, 3_600_000); // 한 시간 뒤 다시 가능
	}

	@Test
	void blocksWhenDailyTotalIsUsedUp() {
		RateLimiter limiter = new RateLimiter();
		for (int i = 0; i < RateLimiter.DAILY_TOTAL; i++) limiter.check("ip" + i, "assist", 5, 0);
		assertThatThrownBy(() -> limiter.check("new", "assist", 5, 0)).isInstanceOf(ResponseStatusException.class);
	}
}
