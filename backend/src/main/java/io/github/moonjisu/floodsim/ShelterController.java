package io.github.moonjisu.floodsim;

import java.util.List;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.CrossOrigin;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

@RestController
@CrossOrigin(origins = "http://localhost:8000") // shortcut: 개발 서버만 허용, 배포할 때 프론트 주소 추가
@RequestMapping("/api/shelters")
public class ShelterController {
	// 프론트(flood.js)의 WARNING_MARGIN과 같은 값: 물까지 이보다 더 남아야 안전
	static final double WARNING_MARGIN = 1;

	private final JdbcClient jdbc;

	public ShelterController(JdbcClient jdbc) {
		this.jdbc = jdbc;
	}

	public record Shelter(long id, String name, String region, double lat, double lon, double elevation,
			Integer capacity, String address) {}

	// 주소 앞부분으로 만든 지역 이름: "부산광역시", "경상북도 포항시"처럼 광역시는 시도만, 나머지는 시도 + 시군
	private static final String COLUMNS = """
			id, name,
			CASE WHEN split_part(address, ' ', 1) LIKE '%광역시' THEN split_part(address, ' ', 1)
			     ELSE split_part(address, ' ', 1) || ' ' || split_part(address, ' ', 2) END AS region,
			lat, lon, elevation, capacity, address
			""";

	public record NearShelter(long id, String name, double lat, double lon, double elevation, Integer capacity,
			String address, double distance) {}

	// GET /api/shelters?bbox=minLon,minLat,maxLon,maxLat (생략하면 전체)
	@GetMapping
	public List<Shelter> list(@RequestParam(required = false) String bbox) {
		if (bbox == null) {
			return jdbc.sql("SELECT " + COLUMNS + " FROM shelter ORDER BY id")
					.query(Shelter.class).list();
		}
		double[] b = parseBbox(bbox);
		return jdbc.sql("SELECT " + COLUMNS + """
				FROM shelter
				WHERE ST_Intersects(geom, ST_MakeEnvelope(?, ?, ?, ?, 4326)::geography)
				ORDER BY id
				""")
				.params(b[0], b[1], b[2], b[3])
				.query(Shelter.class).list();
	}

	// GET /api/shelters/nearest?lat=..&lon=..&level=5 → 수위 level(m)에서도 안전한 가까운 대피소 (distance: m)
	@GetMapping("/nearest")
	public List<NearShelter> nearest(@RequestParam double lat, @RequestParam double lon,
			@RequestParam(defaultValue = "0") double level, @RequestParam(defaultValue = "3") int limit) {
		if (lat < -90 || lat > 90 || lon < -180 || lon > 180) throw badRequest("lat/lon 범위가 잘못됐어요");
		if (limit < 1 || limit > 20) throw badRequest("limit은 1~20이어야 해요");
		return jdbc.sql("""
				SELECT id, name, lat, lon, elevation, capacity, address,
				       ST_Distance(geom, ST_MakePoint(:lon, :lat)::geography) AS distance
				FROM shelter
				WHERE elevation - :level > :margin
				ORDER BY geom <-> ST_MakePoint(:lon, :lat)::geography
				LIMIT :limit
				""")
				.param("lat", lat).param("lon", lon).param("level", level)
				.param("margin", WARNING_MARGIN).param("limit", limit)
				.query(NearShelter.class).list();
	}

	static double[] parseBbox(String bbox) {
		String[] parts = bbox.split(",");
		if (parts.length != 4) throw badRequest("bbox는 minLon,minLat,maxLon,maxLat 형식이어야 해요");
		double[] b = new double[4];
		try {
			for (int i = 0; i < 4; i++) b[i] = Double.parseDouble(parts[i].trim());
		} catch (NumberFormatException e) {
			throw badRequest("bbox에 숫자가 아닌 값이 있어요");
		}
		if (b[0] >= b[2] || b[1] >= b[3] || b[0] < -180 || b[2] > 180 || b[1] < -90 || b[3] > 90) {
			throw badRequest("bbox 범위가 잘못됐어요");
		}
		return b;
	}

	private static ResponseStatusException badRequest(String message) {
		return new ResponseStatusException(HttpStatus.BAD_REQUEST, message);
	}
}
