package io.github.moonjisu.floodsim;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;

import io.github.moonjisu.floodsim.AlertController.ParsedAlert;

class AlertControllerTests {
	@Test
	void cleanDropsUnknownRegionsAndBadValues() {
		ParsedAlert raw = new ParsedAlert("지진해일 경보", List.of("부산광역시", "서울특별시", "부산광역시"), 99, "25:00", "대피하세요");
		ParsedAlert p = AlertController.clean(raw, Set.of("부산광역시", "울산광역시"));
		assertThat(p.regions()).containsExactly("부산광역시");
		assertThat(p.waveHeightMeters()).isZero();
		assertThat(p.arrivalTime()).isEmpty();
	}

	@Test
	void cleanKeepsValidValues() {
		ParsedAlert raw = new ParsedAlert("지진해일 주의보", List.of("경상북도 포항시"), 1.5, "14:32", "높은 곳으로");
		ParsedAlert p = AlertController.clean(raw, Set.of("경상북도 포항시"));
		assertThat(p.regions()).containsExactly("경상북도 포항시");
		assertThat(p.waveHeightMeters()).isEqualTo(1.5);
		assertThat(p.arrivalTime()).isEqualTo("14:32");
	}
}
