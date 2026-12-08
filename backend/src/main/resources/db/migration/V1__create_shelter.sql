CREATE EXTENSION IF NOT EXISTS postgis;

-- 행정안전부 지진해일 긴급대피장소 (DSSP-IF-10944)
CREATE TABLE shelter (
  id                bigserial PRIMARY KEY,
  area_code         text NOT NULL,              -- ARCD
  district_sn       integer NOT NULL,           -- SHNTDTR_SN (대피지구 번호)
  place_sn          integer NOT NULL,           -- SHNT_PLACE_SN (지구 안의 장소 번호)
  name              text NOT NULL,              -- SHNT_PLACE_NM
  lat               double precision NOT NULL,  -- LA
  lon               double precision NOT NULL,  -- LO
  elevation         double precision NOT NULL,  -- EV_ANTCTY 해발고도 (m)
  capacity          integer,                    -- PSBL_NMPR 수용인원
  address           text,                       -- RN_DTL_ADRES (없으면 SHNT_PLACE_DTL_POSITION)
  -- 위경도로 자동 계산되는 공간 컬럼 (JPA는 이 컬럼을 몰라도 됨)
  geom              geography(Point, 4326)
                    GENERATED ALWAYS AS (ST_SetSRID(ST_MakePoint(lon, lat), 4326)::geography) STORED,
  -- API에서 장소를 구분하는 키 (매일 갱신 시 upsert 기준)
  UNIQUE (area_code, district_sn, place_sn)
);

CREATE INDEX shelter_geom_idx ON shelter USING gist (geom);
