package io.github.moonjisu.floodsim;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import io.github.moonjisu.floodsim.AlertController.ParsedAlert;

// AI 없이 정해진 규칙으로 재난문자를 읽음: 키가 없거나, AI 호출이 실패하거나, 호출 제한에 걸렸을 때 대신 씀
// 정확도는 AI보다 낮음 (eval/alert_cases.json으로 잰 값은 AlertRulesTests 참고)
final class AlertRules {
	private static final Pattern HEIGHT = Pattern.compile("(\\d+(?:\\.\\d+)?)\\s*(cm|m)(?![a-z])", Pattern.CASE_INSENSITIVE);
	private static final Pattern CLOCK = Pattern.compile("(?<![\\d/])([01]?\\d|2[0-3]):([0-5]\\d)");
	private static final Pattern KOREAN_TIME = Pattern.compile("(오전|오후)?\\s*(\\d{1,2})시\\s*(\\d{1,2})분");
	private static final Pattern EVENT = Pattern.compile("규모|발생"); // 시각 바로 뒤에 오면 지진이 난 시각이지 도달 시각이 아님
	// '동해'가 바다 이름으로 쓰인 경우 (동해안, 동해 중부 해상, 동쪽 등)는 동해시가 아님
	private static final Pattern DONGHAE_CITY = Pattern.compile("동해(?!안|\\s*(중부|남부|북부|해상|해역|바다))");

	private AlertRules() {}

	static ParsedAlert parse(String text, Set<String> known) {
		String lower = text.toLowerCase(Locale.ROOT);
		String type = type(text, lower);
		boolean tsunami = type.startsWith("지진해일");
		double height = tsunami ? maxHeight(text) : 0;
		String time = tsunami ? earliestArrival(text) : "";
		List<String> regions = type.equals("기타") && !text.contains("해일") && !text.contains("지진") && !looksLikeNotice(text)
				? List.of() : regions(text, known);
		String summary = "AI 없이 규칙으로 읽은 결과예요. " + switch (type) {
			case "지진해일 경보", "지진해일 주의보" -> "해안에서 벗어나 높은 곳으로 대피하세요.";
			case "지진" -> "몸을 보호하고 진동이 멈추면 밖으로 대피하세요.";
			default -> "지진해일과 관련 없는 문자예요.";
		};
		return AlertController.clean(new ParsedAlert(type, regions, height, time, summary), known);
	}

	private static String type(String text, String lower) {
		if (text.contains("훈련")) return "기타";
		boolean tsunami = text.contains("해일") || lower.contains("tsunami");
		if (tsunami && (text.contains("경보") || lower.contains("warning"))) return "지진해일 경보";
		if (tsunami && (text.contains("주의보") || lower.contains("advisory"))) return "지진해일 주의보";
		if (text.contains("지진") || lower.contains("earthquake")) return "지진";
		return "기타";
	}

	// 기관 이름으로 시작하는 공공 안내(호우·실종 등)는 지역을 읽고, 광고 같은 문자는 지역을 비움
	private static boolean looksLikeNotice(String text) {
		return text.matches("(?s)^\\[[^\\]]*(청|부|군|시|기상청)\\].*");
	}

	private static List<String> regions(String text, Set<String> known) {
		List<String> out = new ArrayList<>();
		for (String region : known) {
			String[] parts = region.split(" ");
			String province = parts[0], name = parts[parts.length - 1];
			String shortName = name.replaceAll("(광역시|특별자치도|시|군)$", ""); // 부산광역시→부산, 고성군→고성
			boolean wholeProvince = parts.length > 1 && (text.contains(province.substring(0, 2) + "도 해안 전역")
					|| text.contains(province.substring(0, 2) + " 해안 전역") || text.contains(province.substring(0, 2) + "도 전 해안"));
			boolean named = switch (shortName) {
				case "동해" -> DONGHAE_CITY.matcher(text).find();
				case "고성" -> text.contains("고성") && !text.matches("(?s).*(경남|경상남도)\\s*고성.*"); // 경남 고성군은 목록에 없음
				case "울릉" -> text.contains("울릉");
				default -> text.contains(shortName) || (shortName.equals("부산") && text.toLowerCase(Locale.ROOT).contains("busan"));
			};
			if (named || wholeProvince) out.add(region);
		}
		return out;
	}

	private static double maxHeight(String text) {
		double max = 0;
		Matcher m = HEIGHT.matcher(text);
		while (m.find()) {
			double v = Double.parseDouble(m.group(1)) / (m.group(2).equalsIgnoreCase("cm") ? 100 : 1);
			max = Math.max(max, v);
		}
		return max;
	}

	private static String earliestArrival(String text) {
		List<int[]> found = new ArrayList<>(); // [시, 분, 문자 안 위치]
		Matcher m = CLOCK.matcher(text);
		while (m.find()) found.add(new int[] { Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), m.end() });
		m = KOREAN_TIME.matcher(text);
		while (m.find()) {
			int h = Integer.parseInt(m.group(2));
			if ("오후".equals(m.group(1)) && h < 12) h += 12;
			if (h < 24) found.add(new int[] { h, Integer.parseInt(m.group(3)), m.end() });
		}
		return found.stream()
				.filter(t -> !EVENT.matcher(text.substring(t[2], Math.min(text.length(), t[2] + 25))).find())
				.min((a, b) -> a[0] * 60 + a[1] - (b[0] * 60 + b[1]))
				.map(t -> "%02d:%02d".formatted(t[0], t[1]))
				.orElse("");
	}
}
