package io.github.moonjisu.floodsim;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import io.github.moonjisu.floodsim.AssistController.AssistRequest;
import io.github.moonjisu.floodsim.AssistController.Context;
import io.github.moonjisu.floodsim.AssistController.Turn;

class AssistControllerTests {
	private static final Context CTX = new Context(35.15, 129.16, 3, "16:45", "16:20");

	@Test
	void acceptsAlternatingTurnsEndingWithUser() {
		AssistController.validate(new AssistRequest(List.of(new Turn("user", "광안리에 있어"), new Turn("assistant", "몇 명이세요?"),
				new Turn("user", "아이랑 둘이야")), CTX));
	}

	@Test
	void rejectsBadConversations() {
		assertThatThrownBy(() -> AssistController.validate(new AssistRequest(List.of(), CTX))).isInstanceOf(ResponseStatusException.class);
		assertThatThrownBy(() -> AssistController.validate(new AssistRequest(List.of(new Turn("assistant", "안녕")), CTX)))
				.isInstanceOf(ResponseStatusException.class);
		assertThatThrownBy(() -> AssistController.validate(new AssistRequest(List.of(new Turn("user", "x".repeat(1001))), CTX)))
				.isInstanceOf(ResponseStatusException.class);
		assertThatThrownBy(() -> AssistController.validate(new AssistRequest(List.of(new Turn("user", "hi")),
				new Context(51.5, -0.1, 3, "", "")))).isInstanceOf(ResponseStatusException.class); // 한국 밖 위치
	}

	@Test
	void describeSkipsMalformedTimes() {
		String s = AssistController.describe(new Context(null, null, 2, "25:99", "16:20"));
		assertThat(s).contains("출발 위치: 정해지지 않음").contains("2.0m").contains("현재 시각: 16:20").doesNotContain("25:99");
	}
}
