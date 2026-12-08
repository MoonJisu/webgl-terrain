package io.github.moonjisu.floodsim;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

class ShelterControllerTests {

	@Test
	void parsesBbox() {
		assertArrayEquals(new double[] { 129.0, 35.0, 129.3, 35.3 },
				ShelterController.parseBbox("129.0, 35.0,129.3,35.3"));
	}

	@Test
	void rejectsBadBbox() {
		for (String bad : new String[] { "1,2,3", "a,2,3,4", "129.3,35,129,35.3", "0,0,0,0", "-200,0,1,1" }) {
			assertThrows(ResponseStatusException.class, () -> ShelterController.parseBbox(bad), bad);
		}
	}
}
