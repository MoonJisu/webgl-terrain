package io.github.moonjisu.floodsim;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling // ShelterSync의 매일 동기화
public class FloodsimApplication {

	public static void main(String[] args) {
		SpringApplication.run(FloodsimApplication.class, args);
	}

}
