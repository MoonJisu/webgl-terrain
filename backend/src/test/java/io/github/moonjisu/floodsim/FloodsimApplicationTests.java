package io.github.moonjisu.floodsim;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

// 테스트에서도 compose.yaml의 PostGIS를 띄워 Flyway 마이그레이션까지 확인 (Docker 실행 필요)
@SpringBootTest(properties = "spring.docker.compose.skip.in-tests=false")
class FloodsimApplicationTests {

	// 테스트마다 실제 공공데이터 API를 부르지 않게 동기화 작업은 가짜로 바꿈
	@MockitoBean
	ShelterSync shelterSync;

	@Test
	void contextLoads() {
	}

}
