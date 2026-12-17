package io.github.moonjisu.floodsim;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.File;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.Test;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;

import io.github.moonjisu.floodsim.AlertController.ParsedAlert;

// AI 평가에 쓰는 재난문자(eval/alert_cases.json)으로 규칙 해석의 정확도를 잼 (AI 호출 없음)
class AlertRulesTests {
	static final Set<String> KNOWN = Set.of("부산광역시", "울산광역시", "경상북도 포항시", "경상북도 경주시", "경상북도 영덕군", "경상북도 울진군",
			"경상북도 울릉군", "강원특별자치도 고성군", "강원특별자치도 속초시", "강원특별자치도 양양군", "강원특별자치도 강릉시", "강원특별자치도 동해시",
			"강원특별자치도 삼척시");

	@Test
	@SuppressWarnings("unchecked")
	void rulesReadMostEvalAlerts() throws Exception {
		List<Map<String, Object>> cases = new ObjectMapper().readValue(new File("../eval/alert_cases.json"), new TypeReference<>() {});
		List<String> wrong = new ArrayList<>();
		for (Map<String, Object> c : cases) {
			Map<String, Object> e = (Map<String, Object>) c.get("expected");
			ParsedAlert p = AlertRules.parse((String) c.get("text"), KNOWN);
			List<Set<String>> okRegions = new ArrayList<>(List.of(new HashSet<>((List<String>) e.get("regions"))));
			for (List<String> alt : (List<List<String>>) e.getOrDefault("regionsAlt", List.of())) okRegions.add(new HashSet<>(alt));
			boolean ok = p.alertType().equals(e.get("alertType")) && okRegions.contains(new HashSet<>(p.regions()))
					&& Math.abs(p.waveHeightMeters() - ((Number) e.get("waveHeightMeters")).doubleValue()) <= 0.05
					&& p.arrivalTime().equals(e.get("arrivalTime"));
			if (!ok) wrong.add(c.get("id") + " " + p);
		}
		System.out.println("규칙 해석 완전 정답 " + (cases.size() - wrong.size()) + "/" + cases.size() + ", 틀림: " + wrong);
		assertThat(cases.size() - wrong.size()).isGreaterThanOrEqualTo(cases.size() * 6 / 10); // 규칙은 AI 대신 쓰는 대체용이라 60% 이상만 지키면 됨
	}

	@Test
	void ignoresQuakeTimeAndReadsKoreanTime() {
		ParsedAlert p = AlertRules.parse("[기상청] 06:12 영덕 동쪽 해역 규모 6.5 지진. 영덕 해안 지진해일주의보, 오후 3시 7분경 0.8m 도달", KNOWN);
		assertThat(p.alertType()).isEqualTo("지진해일 주의보");
		assertThat(p.regions()).containsExactly("경상북도 영덕군");
		assertThat(p.arrivalTime()).isEqualTo("15:07");
		assertThat(p.waveHeightMeters()).isEqualTo(0.8);
	}
}
