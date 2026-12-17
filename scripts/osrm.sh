#!/bin/sh
# 도보 경로 서버(OSRM)를 직접 띄움: 처음에는 한국 지도를 받아 걷는 길 데이터를 만들고, 그다음부터는 서버만 켬
# 데이터는 osrm-data/ (gitignore), 서버는 http://localhost:5001
set -e
cd "$(dirname "$0")/.."
mkdir -p osrm-data
IMAGE=ghcr.io/project-osrm/osrm-backend:v6.0.0
PBF=south-korea-latest.osm.pbf
RUN="docker run --rm -t -v $PWD/osrm-data:/data $IMAGE"

if [ ! -f osrm-data/south-korea-latest.osrm.mldgr ]; then
	[ -f "osrm-data/$PBF" ] || curl -fL -o "osrm-data/$PBF" "https://download.geofabrik.de/asia/$PBF"
	$RUN osrm-extract -p /opt/foot.lua "/data/$PBF"
	$RUN osrm-partition /data/south-korea-latest.osrm
	$RUN osrm-customize /data/south-korea-latest.osrm
fi
docker rm -f floodsim-osrm >/dev/null 2>&1 || true
docker run -d --name floodsim-osrm --restart unless-stopped -p 5001:5000 -v "$PWD/osrm-data:/data" "$IMAGE" \
	osrm-routed --algorithm mld --max-table-size 100 /data/south-korea-latest.osrm
