package io.github.moonjisu.floodsim;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.CrossOrigin;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import com.anthropic.client.AnthropicClient;
import com.anthropic.client.okhttp.AnthropicOkHttpClient;
import com.anthropic.core.JsonValue;
import com.anthropic.errors.AnthropicException;
import com.anthropic.models.messages.ContentBlockParam;
import com.anthropic.models.messages.Message;
import com.anthropic.models.messages.MessageCreateParams;
import com.anthropic.models.messages.MessageParam;
import com.anthropic.models.messages.OutputConfig;
import com.anthropic.models.messages.StopReason;
import com.anthropic.models.messages.Tool;
import com.anthropic.models.messages.ToolResultBlockParam;
import com.anthropic.models.messages.ToolUseBlock;
import com.fasterxml.jackson.core.type.TypeReference;

import io.github.moonjisu.floodsim.ShelterController.NearShelter;
import io.github.moonjisu.floodsim.ShelterController.Shelter;
import jakarta.servlet.http.HttpServletRequest;

// 대피 AI 도우미: Claude가 장소 검색·안전 대피소 조회·도보 경로 도구를 스스로 골라 쓰고, 지도에 보여 줄 결과를 고름
@RestController
@CrossOrigin(origins = "http://localhost:8000") // shortcut: 개발 서버만 허용, 배포할 때 프론트 주소 추가
@RequestMapping("/api/assist")
public class AssistController {
	static final int MAX_TURNS = 10, MAX_TEXT_LENGTH = 1000, MAX_TOOL_ROUNDS = 8;

	public record Turn(String role, String text) {}
	// 앱 상태: 사용자가 정해 둔 출발점(없으면 null), 지금 수위, 재난문자의 도달 예상 시각("HH:mm", 없으면 빈 값), 사용자 기기의 현재 시각
	public record Context(Double lat, Double lon, double level, String arrivalTime, String now) {}
	public record AssistRequest(List<Turn> messages, Context context) {}
	public record Point(double lat, double lon) {}
	public record MapAction(double level, Point start, Shelter shelter) {}
	public record AssistResponse(String reply, MapAction map) {}

	private static final String SYSTEM = """
			너는 한국 동해안 지진해일 대피를 돕는 도우미야. 이 앱은 수위를 올려 보며 침수와 대피소를 살펴보는 시뮬레이터야.
			- 대피소, 거리, 도보 시간은 반드시 도구 결과만 써. 기억이나 추측으로 지어내지 마.
			- 사용자의 위치를 모르면 말한 장소를 search_place로 찾고, 장소도 없으면 어디에 있는지 짧게 물어봐.
			- 수위는 사용자가 말한 해일 높이나 앱의 현재 수위를 써. 둘 다 0이면 해일 경보 기준으로 3m를 가정하고 그렇게 말해.
			- find_safe_shelters는 가까운 후보 3곳의 실제 도보 거리·시간까지 알려 줘. 그중 가장 빨리 도착하는 곳을 골라.
			- 아이·노인·부상자와 함께라면 도보 시간을 1.5배로 잡아 판단해.
			- 해일 도달까지 남은 시간이 있으면 도착 가능 여부를 판단하고, 늦을 것 같으면 가까운 튼튼한 건물 3층 이상으로 수직 대피를 안내해.
			- 추천할 대피소를 정했으면 show_on_map을 한 번 호출하고, 사용자에게 할 최종 답을 그 도구의 answer에 써. 이 호출로 대화가 끝나.
			- 답은 한국어로, 위급한 사람이 읽기 쉽게 3~5문장으로 짧게. 가장 먼저 할 행동부터 말해.
			""";

	private static final org.slf4j.Logger log = org.slf4j.LoggerFactory.getLogger(AssistController.class);
	private final JdbcClient jdbc;
	private final ShelterController shelters;
	private final String apiKey;
	private final RateLimiter limiter;
	private final int perHour;
	private final String routeUrl;
	private final RestClient http = RestClient.create();
	// shortcut: 스트리밍 답변용 스레드를 필요한 만큼 만듦 (호출 제한이 동시 요청 수를 묶어 줌), 사용자가 많아지면 크기를 정한 풀로
	private final ExecutorService streams = Executors.newCachedThreadPool();
	private AnthropicClient client; // 키가 있을 때 처음 요청에서 만듦 (키 없이도 서버·테스트는 뜨게)
	private long lastPlaceSearch = 0; // Nominatim 이용 정책: 초당 1회까지

	public AssistController(JdbcClient jdbc, ShelterController shelters, @Value("${ANTHROPIC_API_KEY:}") String apiKey,
			RateLimiter limiter, @Value("${floodsim.ai.assist-per-hour:30}") int perHour,
			@Value("${OSRM_URL:http://localhost:5001}") String routeUrl) {
		this.routeUrl = routeUrl;
		this.jdbc = jdbc;
		this.shelters = shelters;
		this.apiKey = apiKey;
		this.limiter = limiter;
		this.perHour = perHour;
	}

	// POST /api/assist {"messages": [{"role": "user", "text": "..."}], "context": {...}} → 다 끝난 뒤 한 번에 답 (평가 스크립트용)
	@PostMapping
	public AssistResponse assist(@RequestBody AssistRequest request, HttpServletRequest http) {
		admit(request, http);
		return run(request, step -> {});
	}

	// POST /api/assist/stream (같은 본문) → 진행 상황을 event: progress로 흘려 보내고, 끝나면 event: done (실패하면 event: error)
	@PostMapping(path = "/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
	public SseEmitter stream(@RequestBody AssistRequest request, HttpServletRequest http) {
		admit(request, http); // 잘못된 요청·호출 제한은 스트림을 열기 전에 보통 오류 코드로
		SseEmitter emitter = new SseEmitter(120_000L);
		streams.execute(() -> {
			try {
				AssistResponse done = run(request, step -> send(emitter, "progress", Map.of("text", step)));
				send(emitter, "done", done);
			} catch (ResponseStatusException e) {
				trySend(emitter, "error", Map.of("message", e.getReason() == null ? "AI 도우미가 답하지 못했어요" : e.getReason()));
			} catch (RuntimeException e) {
				log.warn("도우미 스트림 실패", e);
				trySend(emitter, "error", Map.of("message", "AI 도우미가 답하지 못했어요. 잠시 뒤 다시 시도해 주세요"));
			}
			emitter.complete();
		});
		return emitter;
	}

	private void admit(AssistRequest request, HttpServletRequest http) {
		validate(request);
		if (apiKey.isBlank()) throw status(HttpStatus.SERVICE_UNAVAILABLE, "서버에 ANTHROPIC_API_KEY가 설정되지 않았어요");
		limiter.check(http, "assist", perHour);
	}

	// 사용자가 창을 닫아 보낼 곳이 없으면 예외로 멈춰, 아무도 안 읽을 답에 AI를 더 부르지 않음
	private static void send(SseEmitter emitter, String name, Object data) {
		try {
			emitter.send(SseEmitter.event().name(name).data(data));
		} catch (IOException e) {
			throw new IllegalStateException("사용자 연결이 끊김", e);
		}
	}

	private static void trySend(SseEmitter emitter, String name, Object data) {
		try {
			send(emitter, name, data);
		} catch (IllegalStateException ignored) {
			// 이미 끊긴 연결
		}
	}

	// 도구를 쓸 때마다 사용자에게 보여 줄 한 줄
	static String stepLabel(String tool, Map<String, Object> in) {
		return switch (tool) {
			case "search_place" -> "📍 '" + in.getOrDefault("query", "") + "' 위치를 찾는 중…";
			case "find_safe_shelters" -> "🏠 안전한 대피소를 찾고 걷는 길을 비교하는 중…";
			case "walking_route" -> "🚶 걷는 길을 확인하는 중…";
			case "show_on_map" -> "🗺️ 지도에 표시하는 중…";
			default -> "⏳ 확인하는 중…";
		};
	}

	private AssistResponse run(AssistRequest request, Consumer<String> progress) {
		List<MessageParam> messages = new ArrayList<>();
		for (Turn t : request.messages()) {
			messages.add(t.role().equals("user") ? MessageParam.ofUser(t.text()) : MessageParam.ofAssistant(t.text()));
		}
		MapAction[] shown = { null };
		try {
			for (int round = 0; round < MAX_TOOL_ROUNDS; round++) {
				MessageCreateParams.Builder params = MessageCreateParams.builder()
						.model("claude-opus-5-5")
						.maxTokens(4000L)
						.outputConfig(OutputConfig.builder().effort(OutputConfig.Effort.LOW).build()) // 위급 상황이라 빠른 답이 우선
						.system(SYSTEM + "\n" + describe(request.context()))
						.messages(messages);
				TOOLS.forEach(params::addTool);
				progress.accept(round == 0 ? "🤔 질문을 읽는 중…" : "✍️ 알아낸 내용을 정리하는 중…");
				Message response = client().messages().create(params.build());
				StopReason stop = response.stopReason().orElse(null);
				if (StopReason.REFUSAL.equals(stop)) throw status(HttpStatus.UNPROCESSABLE_CONTENT, "이 질문에는 답할 수 없어요");
				List<ToolUseBlock> calls = response.content().stream().flatMap(b -> b.toolUse().stream()).toList();
				String text = response.content().stream().flatMap(b -> b.text().stream()).map(t -> t.text()).reduce("", (a, b) -> a + b).strip();
				if (calls.isEmpty() || StopReason.MAX_TOKENS.equals(stop)) {
					return new AssistResponse(text.isEmpty() ? "답을 만들지 못했어요. 다시 질문해 주세요." : text, shown[0]);
				}
				// 지도 표시 도구에 최종 답이 함께 실려 오므로, 도구 결과를 AI에게 돌려보내는 왕복(약 3~5초) 없이 끝냄
				if (calls.stream().allMatch(c -> c.name().equals("show_on_map"))) {
					String answer = text;
					for (ToolUseBlock call : calls) {
						Map<String, Object> in = call._input().convert(new TypeReference<Map<String, Object>>() {});
						progress.accept(stepLabel(call.name(), in));
						if (in.get("answer") instanceof String a && !a.isBlank()) answer = a.strip();
						try {
							runTool(call.name(), in, shown);
						} catch (RuntimeException e) {
							log.warn("도구 {} 실패", call.name(), e); // 지도 표시만 빠지고 답은 그대로 보여 줌
						}
					}
					if (!answer.isEmpty()) return new AssistResponse(answer, shown[0]);
				}
				messages.add(response.toParam());
				List<ContentBlockParam> results = new ArrayList<>();
				for (ToolUseBlock call : calls) {
					ToolResultBlockParam.Builder result = ToolResultBlockParam.builder().toolUseId(call.id());
					Map<String, Object> in = call._input().convert(new TypeReference<Map<String, Object>>() {});
					progress.accept(stepLabel(call.name(), in));
					try {
						result.content(runTool(call.name(), in, shown));
					} catch (RuntimeException e) {
						// 잘못된 입력·외부 서버 실패는 AI에게 알려 다른 방법을 찾게 함
						log.warn("도구 {} 실패", call.name(), e);
						result.content("오류: " + e.getMessage()).isError(true);
					}
					results.add(ContentBlockParam.ofToolResult(result.build()));
				}
				messages.add(MessageParam.ofUserOfContentBlockParams(results));
			}
			throw status(HttpStatus.BAD_GATEWAY, "답을 정리하지 못했어요. 질문을 조금 더 구체적으로 해 주세요");
		} catch (AnthropicException e) {
			throw status(HttpStatus.BAD_GATEWAY, "AI 서버 호출에 실패했어요. 잠시 뒤 다시 시도해 주세요");
		}
	}

	static void validate(AssistRequest r) {
		if (r == null || r.messages() == null || r.messages().isEmpty()) throw status(HttpStatus.BAD_REQUEST, "질문을 입력해 주세요");
		if (r.messages().size() > MAX_TURNS) throw status(HttpStatus.BAD_REQUEST, "대화가 너무 길어요. 새로 시작해 주세요");
		for (int i = 0; i < r.messages().size(); i++) {
			Turn t = r.messages().get(i);
			String expected = i % 2 == 0 ? "user" : "assistant"; // 사용자부터 번갈아
			if (t == null || !expected.equals(t.role())) throw status(HttpStatus.BAD_REQUEST, "대화 순서가 잘못됐어요");
			if (t.text() == null || t.text().isBlank() || t.text().length() > MAX_TEXT_LENGTH) {
				throw status(HttpStatus.BAD_REQUEST, "메시지는 1~" + MAX_TEXT_LENGTH + "자여야 해요");
			}
		}
		if (r.messages().size() % 2 == 0) throw status(HttpStatus.BAD_REQUEST, "마지막은 사용자 질문이어야 해요");
		Context c = r.context();
		if (c != null && c.lat() != null && (c.lon() == null || !inRange(c.lat(), c.lon()))) throw status(HttpStatus.BAD_REQUEST, "위치 값이 잘못됐어요");
		if (c != null && (c.level() < 0 || c.level() > 30)) throw status(HttpStatus.BAD_REQUEST, "수위는 0~30m여야 해요");
	}

	// 앱 상태를 AI가 읽을 문장으로 (사용자가 직접 보낸 값이라 형식만 확인해 넣음)
	static String describe(Context c) {
		if (c == null) return "앱 상태: 알 수 없음";
		StringBuilder s = new StringBuilder("앱 상태:\n");
		s.append(c.lat() != null ? "- 사용자가 정한 출발 위치: 위도 %.5f, 경도 %.5f\n".formatted(c.lat(), c.lon()) : "- 출발 위치: 정해지지 않음\n");
		s.append("- 앱의 현재 수위: %.1fm\n".formatted(c.level()));
		if (isTime(c.now())) s.append("- 현재 시각: ").append(c.now()).append('\n');
		if (isTime(c.arrivalTime())) s.append("- 재난문자의 해일 도달 예상 시각: ").append(c.arrivalTime()).append('\n');
		return s.toString();
	}

	private String runTool(String name, Map<String, Object> in, MapAction[] shown) {
		switch (name) {
			case "search_place" -> {
				return searchPlace(str(in, "query"));
			}
			case "find_safe_shelters" -> {
				double lat = num(in, "lat"), lon = num(in, "lon"), level = num(in, "level");
				List<NearShelter> list = shelters.nearest(lat, lon, level, 3);
				if (list.isEmpty()) return "이 수위에서 안전한 대피소가 없어요";
				// 후보마다 도보 경로를 동시에 구해, AI가 경로 도구를 따로 부르는 왕복(한 번에 약 3초)을 없앰
				return String.join("", list.parallelStream().map(n -> {
					String walk;
					try {
						double[] r = walk(lat, lon, n.lat(), n.lon());
						walk = "도보 %.0fm, 약 %.0f분 (보통 걸음)".formatted(r[0], Math.ceil(r[1] / 60));
					} catch (RuntimeException e) {
						log.warn("도보 경로 실패: {}", n.name(), e);
						walk = "도보 경로를 구하지 못함";
					}
					return "id=%d %s (%s) 해발 %.0fm, 직선거리 %.0fm, %s%s\n".formatted(n.id(), n.name(), n.region(), n.elevation(), n.distance(), walk,
							n.capacity() != null ? ", 수용 " + n.capacity() + "명" : "");
				}).toList());
			}
			case "walking_route" -> {
				Shelter t = shelter((long) num(in, "shelter_id"));
				double[] r = walk(num(in, "from_lat"), num(in, "from_lon"), t.lat(), t.lon());
				return "%s까지 도보 %.0fm, 약 %.0f분 (보통 걸음)".formatted(t.name(), r[0], Math.ceil(r[1] / 60));
			}
			case "show_on_map" -> {
				Shelter t = shelter((long) num(in, "shelter_id"));
				double lat = num(in, "start_lat"), lon = num(in, "start_lon"), level = num(in, "level");
				if (!inRange(lat, lon) || level < 0 || level > 30) throw new IllegalArgumentException("위치나 수위 범위가 잘못됐어요");
				shown[0] = new MapAction(level, new Point(lat, lon), t);
				return "지도에 표시했어요";
			}
			default -> throw new IllegalArgumentException("모르는 도구: " + name);
		}
	}

	// 장소 이름 → 좌표 (OpenStreetMap Nominatim, 한국 안에서만)
	// shortcut: 공개 서버는 초당 1회 제한·대량 사용 금지, 공개 배포 전 카카오 로컬 API 등으로 교체
	private String searchPlace(String query) {
		if (query.isBlank() || query.length() > 100) throw new IllegalArgumentException("검색어는 1~100자여야 해요");
		synchronized (this) {
			long wait = lastPlaceSearch + 1000 - System.currentTimeMillis();
			if (wait > 0) {
				try { Thread.sleep(wait); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
			}
			lastPlaceSearch = System.currentTimeMillis();
		}
		List<Map<String, Object>> found = http.get()
				.uri("https://nominatim.openstreetmap.org/search?format=jsonv2&countrycodes=kr&limit=3&accept-language=ko&q={q}", query)
				.header("User-Agent", "floodsim-demo/0.1 (tsunami evacuation simulator)")
				.retrieve().body(new org.springframework.core.ParameterizedTypeReference<>() {});
		if (found == null || found.isEmpty()) return "'" + query + "'에 맞는 장소를 찾지 못했어요";
		StringBuilder s = new StringBuilder();
		for (Map<String, Object> f : found) s.append("%s: 위도 %s, 경도 %s\n".formatted(f.get("display_name"), f.get("lat"), f.get("lon")));
		return s.toString();
	}

	// 도보 경로 [거리 m, 시간 초] (프론트와 같은, 직접 띄운 OSRM 서버)
	private double[] walk(double fromLat, double fromLon, double toLat, double toLon) {
		if (!inRange(fromLat, fromLon)) throw new IllegalArgumentException("출발 위치 범위가 잘못됐어요");
		Map<String, Object> data = http.get()
				.uri(routeUrl + "/route/v1/foot/{a},{b};{c},{d}?overview=false", fromLon, fromLat, toLon, toLat)
				.header("Accept-Encoding", "identity") // OSRM의 deflate 응답은 자바 압축 해제와 맞지 않음 (ZipException)
				.retrieve().body(new org.springframework.core.ParameterizedTypeReference<>() {});
		if (data == null || !"Ok".equals(data.get("code")) || !(data.get("routes") instanceof List<?> routes) || routes.isEmpty()) {
			throw new IllegalStateException("걸어서 가는 길을 찾지 못했어요");
		}
		Map<?, ?> r = (Map<?, ?>) routes.get(0);
		return new double[] { ((Number) r.get("distance")).doubleValue(), ((Number) r.get("duration")).doubleValue() };
	}

	private Shelter shelter(long id) {
		return jdbc.sql("SELECT " + ShelterController.COLUMNS + " FROM shelter WHERE id = ?").param(id)
				.query(Shelter.class).optional()
				.orElseThrow(() -> new IllegalArgumentException("id=" + id + "인 대피소가 없어요"));
	}

	private static final List<Tool> TOOLS = List.of(
			tool("search_place", "한국 안의 장소 이름(해변, 동네, 건물 등)을 위도·경도로 바꿔요. 결과가 여러 개면 문맥에 맞는 것을 골라요.",
					Map.of("query", Map.of("type", "string", "description", "장소 이름, 예: 광안리 해수욕장"))),
			tool("find_safe_shelters", "수위 level(m)에서도 안전한(물까지 1m 넘게 여유) 지진해일 대피소를 직선거리 가까운 순으로 3곳 찾고, 각각 실제 도로로 걷는 거리·시간도 알려 줘요.",
					Map.of("lat", Map.of("type", "number"), "lon", Map.of("type", "number"),
							"level", Map.of("type", "number", "description", "해일·수위 높이 m"))),
			tool("walking_route", "출발 위치에서 대피소(id)까지 실제 도로로 걷는 거리와 시간(보통 걸음 기준)을 구해요. find_safe_shelters 결과에 없는 대피소를 확인할 때만 써요.",
					Map.of("from_lat", Map.of("type", "number"), "from_lon", Map.of("type", "number"),
							"shelter_id", Map.of("type", "integer"))),
			tool("show_on_map", "추천한 대피소와 출발 위치, 수위를 사용자 화면의 3D 지도에 표시해요. 추천을 정했을 때 한 번 호출하고, 사용자에게 보여 줄 최종 답을 answer에 담아요.",
					Map.of("start_lat", Map.of("type", "number"), "start_lon", Map.of("type", "number"),
							"shelter_id", Map.of("type", "integer"), "level", Map.of("type", "number"),
							"answer", Map.of("type", "string", "description", "사용자에게 보여 줄 최종 답 (한국어 3~5문장)"))));

	private static Tool tool(String name, String description, Map<String, Object> properties) {
		Tool.InputSchema.Properties.Builder props = Tool.InputSchema.Properties.builder();
		properties.forEach((k, v) -> props.putAdditionalProperty(k, JsonValue.from(v)));
		return Tool.builder().name(name).description(description).strict(true)
				.inputSchema(Tool.InputSchema.builder().properties(props.build())
						.required(List.copyOf(properties.keySet()))
						.putAdditionalProperty("additionalProperties", JsonValue.from(false))
						.build())
				.build();
	}

	private static String str(Map<String, Object> in, String key) {
		if (!(in.get(key) instanceof String s)) throw new IllegalArgumentException(key + " 값이 없어요");
		return s.strip();
	}

	private static double num(Map<String, Object> in, String key) {
		if (!(in.get(key) instanceof Number n) || !Double.isFinite(n.doubleValue())) throw new IllegalArgumentException(key + " 값이 숫자가 아니에요");
		return n.doubleValue();
	}

	private static boolean inRange(double lat, double lon) {
		return lat >= 33 && lat <= 39 && lon >= 124 && lon <= 132; // 한국 주변만
	}

	private static boolean isTime(String s) {
		return s != null && s.matches("([01]\\d|2[0-3]):[0-5]\\d");
	}

	private synchronized AnthropicClient client() {
		if (client == null) client = AnthropicOkHttpClient.builder().apiKey(apiKey).build();
		return client;
	}

	private static ResponseStatusException status(HttpStatus status, String message) {
		return new ResponseStatusException(status, message);
	}
}
