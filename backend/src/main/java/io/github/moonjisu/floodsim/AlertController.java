package io.github.moonjisu.floodsim;

import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.CrossOrigin;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import com.anthropic.client.AnthropicClient;
import com.anthropic.client.okhttp.AnthropicOkHttpClient;
import com.anthropic.errors.AnthropicException;
import com.anthropic.models.messages.MessageCreateParams;
import com.anthropic.models.messages.OutputConfig;
import com.anthropic.models.messages.StopReason;
import com.anthropic.models.messages.StructuredMessageCreateParams;
import com.fasterxml.jackson.annotation.JsonPropertyDescription;

import jakarta.servlet.http.HttpServletRequest;

// 재난문자를 Claude로 읽어 지역·예상 높이·도달 시각을 뽑아냄
@RestController
@CrossOrigin(origins = "http://localhost:8000") // shortcut: 개발 서버만 허용, 배포할 때 프론트 주소 추가
@RequestMapping("/api/alerts")
public class AlertController {
	static final int MAX_TEXT_LENGTH = 1000; // 재난문자는 길어야 수백 자
	private static final Pattern TIME = Pattern.compile("([01]\\d|2[0-3]):[0-5]\\d");

	public record AlertRequest(String text) {}

	// Claude가 채우는 형식 (모든 칸 필수: 모르면 빈 값)
	public record ParsedAlert(
			@JsonPropertyDescription("지진해일 경보, 지진해일 주의보, 지진, 기타 중 하나") String alertType,
			@JsonPropertyDescription("영향 지역: 주어진 지역 목록에 있는 이름만 그대로, 없으면 빈 배열") List<String> regions,
			@JsonPropertyDescription("예상 해일 높이(m) 중 가장 큰 값, 문자에 없으면 0") double waveHeightMeters,
			@JsonPropertyDescription("가장 이른 예상 도달 시각 24시간제 HH:mm, 문자에 없으면 빈 문자열") String arrivalTime,
			@JsonPropertyDescription("시민이 할 일을 포함한 한 문장 한국어 요약") String summary) {}

	private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(AlertController.class);
	private final JdbcClient jdbc;
	private final String apiKey;
	private final RateLimiter limiter;
	private final int perHour;
	private AnthropicClient client; // 키가 있을 때 처음 요청에서 만듦 (키 없이도 서버·테스트는 뜨게)

	public AlertController(JdbcClient jdbc, @Value("${ANTHROPIC_API_KEY:}") String apiKey, RateLimiter limiter,
			@Value("${floodsim.ai.alert-per-hour:60}") int perHour) {
		this.jdbc = jdbc;
		this.apiKey = apiKey;
		this.limiter = limiter;
		this.perHour = perHour;
	}

	// POST /api/alerts/parse {"text": "..."}
	@PostMapping("/parse")
	public ParsedAlert parse(@RequestBody AlertRequest request, HttpServletRequest http) {
		String text = request.text() == null ? "" : request.text().strip();
		if (text.isEmpty()) throw status(HttpStatus.BAD_REQUEST, "재난문자 내용을 넣어 주세요");
		if (text.length() > MAX_TEXT_LENGTH) throw status(HttpStatus.BAD_REQUEST, "재난문자는 " + MAX_TEXT_LENGTH + "자까지 넣을 수 있어요");
		List<String> known = jdbc.sql("SELECT DISTINCT region FROM (SELECT " + ShelterController.COLUMNS + " FROM shelter) s ORDER BY region")
				.query(String.class).list();
		// 키가 없거나 호출 제한에 걸리면 AI 대신 규칙으로 읽음 (요금 없음)
		if (apiKey.isBlank()) return AlertRules.parse(text, Set.copyOf(known));
		try {
			limiter.check(http, "alert", perHour);
		} catch (ResponseStatusException e) {
			return AlertRules.parse(text, Set.copyOf(known));
		}

		StructuredMessageCreateParams<ParsedAlert> params = MessageCreateParams.builder()
				.model("claude-opus-5-5")
				.maxTokens(2000L)
				.outputConfig(OutputConfig.builder().effort(OutputConfig.Effort.LOW).build()) // 짧은 추출이라 깊게 생각할 필요 없음
				.outputConfig(ParsedAlert.class) // effort 다음에 붙여야 effort가 유지됨
				.system("""
						너는 한국 재난문자(긴급재난문자, 지진해일 특보)를 읽고 정보를 뽑는 도우미야.
						문자에 적힌 내용만 쓰고, 없는 값은 추측하지 말고 빈 값으로 둬.
						지역은 아래 목록의 이름 중 문자가 가리키는 곳만 골라. 시·도 전체가 대상이면 그 시·도의 모든 시·군을 골라.
						지역 목록: %s
						""".formatted(String.join(", ", known)))
				.addUserMessage("<재난문자>\n" + text + "\n</재난문자>")
				.build();
		try {
			var response = client().messages().create(params);
			if (StopReason.REFUSAL.equals(response.stopReason().orElse(null))) {
				throw status(HttpStatus.UNPROCESSABLE_CONTENT, "이 문자는 해석할 수 없어요");
			}
			ParsedAlert parsed = response.content().stream()
					.flatMap(block -> block.text().stream())
					.findFirst()
					.orElseThrow(() -> status(HttpStatus.BAD_GATEWAY, "해석 결과가 비어 있어요"))
					.text();
			return clean(parsed, Set.copyOf(known));
		} catch (AnthropicException e) {
			log.warn("재난문자 AI 해석 실패, 규칙으로 대신 읽음", e);
			return AlertRules.parse(text, Set.copyOf(known));
		}
	}

	// 모델 출력도 믿지 않고 한 번 더 거름: 모르는 지역, 이상한 높이·시각은 버림
	static ParsedAlert clean(ParsedAlert p, Set<String> known) {
		List<String> regions = p.regions() == null ? List.of() : p.regions().stream().filter(known::contains).distinct().toList();
		double height = Double.isFinite(p.waveHeightMeters()) && p.waveHeightMeters() > 0 && p.waveHeightMeters() <= 30 ? p.waveHeightMeters() : 0;
		String time = p.arrivalTime() != null && TIME.matcher(p.arrivalTime()).matches() ? p.arrivalTime() : "";
		return new ParsedAlert(p.alertType(), regions, height, time, p.summary());
	}

	private synchronized AnthropicClient client() {
		if (client == null) client = AnthropicOkHttpClient.builder().apiKey(apiKey).build();
		return client;
	}

	private static ResponseStatusException status(HttpStatus status, String message) {
		return new ResponseStatusException(status, message);
	}
}
