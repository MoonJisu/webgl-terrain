package io.github.moonjisu.floodsim;

import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClient;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonProperty;

// 행정안전부 지진해일 긴급대피장소 API(DSSP-IF-10944)를 받아 shelter 테이블에 upsert
@Component
public class ShelterSync {
	private static final Logger log = LoggerFactory.getLogger(ShelterSync.class);
	private static final int PAGE_SIZE = 1000;

	private final JdbcClient jdbc;
	private final RestClient http = RestClient.create("https://www.safetydata.go.kr");
	private final String serviceKey;

	public ShelterSync(JdbcClient jdbc, @Value("${SAFETYDATA_SERVICE_KEY}") String serviceKey) {
		this.jdbc = jdbc;
		this.serviceKey = serviceKey;
	}

	@JsonIgnoreProperties(ignoreUnknown = true)
	record Page(int totalCount, List<Item> body) {}

	@JsonIgnoreProperties(ignoreUnknown = true)
	record Item(
			@JsonProperty("ARCD") String areaCode,
			@JsonProperty("SHNTDTR_SN") Integer districtSn,
			@JsonProperty("SHNT_PLACE_SN") Integer placeSn,
			@JsonProperty("SHNT_PLACE_NM") String name,
			@JsonProperty("LA") Double lat,
			@JsonProperty("LO") Double lon,
			@JsonProperty("EV_ANTCTY") Double elevation,
			@JsonProperty("PSBL_NMPR") Integer capacity,
			@JsonProperty("RN_DTL_ADRES") String roadAddress,
			@JsonProperty("SHNT_PLACE_DTL_POSITION") String position) {}

	// 서버가 뜰 때 한 번, 그 뒤 매일 새벽 4시
	@EventListener(ApplicationReadyEvent.class)
	@Scheduled(cron = "0 0 4 * * *", zone = "Asia/Seoul")
	public void runSafely() {
		try {
			log.info("대피소 동기화 완료: {}곳", sync());
		} catch (Exception e) {
			// 예외 메시지에 서비스 키가 든 URL이 섞일 수 있어 종류만 기록, 기존 데이터는 그대로 둠
			log.error("대피소 동기화 실패: {}", e.getClass().getName());
		}
	}

	// shortcut: API에서 사라진 대피소는 지우지 않음, 폐쇄 대피소가 생기면 이번 동기화에 없는 행을 삭제
	@Transactional
	public int sync() {
		int saved = 0, skipped = 0, fetched = 0, total;
		int pageNo = 1;
		do {
			Page page = fetch(pageNo++);
			total = page.totalCount();
			if (page.body() == null || page.body().isEmpty()) break;
			fetched += page.body().size();
			for (Item s : page.body()) {
				if (s.areaCode() == null || s.districtSn() == null || s.placeSn() == null || s.name() == null
						|| s.lat() == null || s.lon() == null || s.elevation() == null) {
					skipped++;
					continue;
				}
				jdbc.sql("""
						INSERT INTO shelter (area_code, district_sn, place_sn, name, lat, lon, elevation, capacity, address)
						VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
						ON CONFLICT (area_code, district_sn, place_sn) DO UPDATE SET
						  name = EXCLUDED.name, lat = EXCLUDED.lat, lon = EXCLUDED.lon, elevation = EXCLUDED.elevation,
						  capacity = EXCLUDED.capacity, address = EXCLUDED.address
						""")
						.params(s.areaCode(), s.districtSn(), s.placeSn(), s.name(), s.lat(), s.lon(), s.elevation(),
								s.capacity(), s.roadAddress() != null ? s.roadAddress() : s.position())
						.update();
				saved++;
			}
		} while (fetched < total);
		if (skipped > 0) log.warn("필수 값이 없는 대피소 {}곳 건너뜀", skipped);
		return saved;
	}

	private Page fetch(int pageNo) {
		Page page = http.get()
				.uri(b -> b.path("/V2/api/DSSP-IF-10944")
						.queryParam("serviceKey", serviceKey)
						.queryParam("pageNo", pageNo)
						.queryParam("numOfRows", PAGE_SIZE)
						.queryParam("returnType", "json")
						.build())
				.retrieve()
				.body(Page.class);
		if (page == null) throw new IllegalStateException("빈 응답");
		return page;
	}
}
