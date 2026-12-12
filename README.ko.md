# Konomi

![Test](https://github.com/blackwaterbread/Konomi/actions/workflows/test.yml/badge.svg)
![GitHub Release](https://img.shields.io/github/v/release/blackwaterbread/Konomi)

[English](https://github.com/blackwaterbread/Konomi/blob/main/README.md)

<img width="1798" height="1040" alt="Image" src="https://github.com/user-attachments/assets/165d6f54-aa34-4d59-baa8-5e5f52882075" />
<img width="1798" height="1040" alt="Image" src="https://github.com/user-attachments/assets/64552406-6c62-4c1f-898e-a363ebe7d8aa" />
<img width="1798" height="1040" alt="Image" src="https://github.com/user-attachments/assets/ddc9ffdc-b511-4730-a375-8dcac2f6d53c" />
<img width="1989" height="1090" alt="Image" src="https://github.com/user-attachments/assets/dd556da2-09c6-4942-9fb3-b16ae024fa9f" />

Konomi는 사용자가 지정한 폴더를 스캔해서 메타데이터를 기반으로 검색/관리 기능을 제공하고 NovelAI 이미지 생성까지 한 곳에서 처리할 수 있도록 만든 Electron 데스크톱 앱입니다. 단순 뷰어가 아니라 "생성 → 아카이빙 → 검색 → 재활용" 흐름을 하나로 묶는 것을 목표로 합니다.

## 주요 기능

* 로컬 폴더 기반 관리
* NovelAI, WebUI, Midjourney, ComfyUI PNG, WebP 메타데이터 호환
* 프롬프트, 태그, 해상도, 모델 검색 지원
* 즐겨찾기, 커스텀 카테고리, 랜덤 픽 기능
* 중복 파일 감지 및 폴더 추가 시 중복 해결 플로우
* Perceptual Hash + Jaccard 유사도 기반 하이브리드 유사 이미지 분석
* 프롬프트를 블록처럼 다루는 기능
* 재사용 가능한 프롬프트 그룹 기능
* 각종 고급/조건부 프롬프트 기능
* NovelAI API를 이용한 이미지 생성
* 이미지 자동 생성
* ComfyUI 워크플로우 노드 그래프 시각화

## 빠른 시작

[Release](https://github.com/blackwaterbread/Konomi/releases) 탭에서 본인 환경에 맞는 설치파일 다운로드 후 설치

## Docker (셀프 호스팅 웹 버전)

NAS나 홈 서버에서 웹 앱으로도 실행할 수 있습니다: [blackwaterbread/konomi](https://hub.docker.com/r/blackwaterbread/konomi) (amd64, arm64). 이미지에 MariaDB가 들어 있어서 따로 준비할 것이 없습니다.

```bash
docker run -d --name konomi --stop-timeout 30 -p 3000:3000 \
  -v /path/to/your/images:/images \
  -v konomi_data:/config \
  -e PUID=1000 -e PGID=1000 \
  blackwaterbread/konomi:latest
```

실행 후 `http://<호스트>:3000`으로 접속합니다.

* `PUID` / `PGID` (필수): 이미지 폴더를 소유한 호스트 사용자·그룹 ID (Linux에서는 `id`로 확인, Synology는 보통 `PGID=100`). 지정하지 않으면 컨테이너가 시작되지 않습니다.
* `/images`: 바로 아래의 디렉터리가 각각 폴더로 등록됩니다. 실행 중에 새로 마운트한 볼륨도 60초 안에 등록됩니다. 여러 개를 쓰려면 각각 마운트하세요: `-v /mnt/photos:/images/photos -v /mnt/art:/images/art`.
* `/config`: 데이터베이스와 썸네일 캐시. named volume을 쓰세요.
* 읽기 전용(`:ro`)으로 마운트해도 둘러보기는 되지만, 이미지 삭제·중복 정리·NovelAI 생성 결과 저장에는 쓰기 권한이 필요합니다.
* 폴더는 자동으로 삭제되지 않으므로, NAS 공유가 잠깐 끊겨도 즐겨찾기와 카테고리가 사라지지 않습니다. 폴더를 없애려면 볼륨 마운트를 제거한 뒤 사이드바에서 폴더를 우클릭해 삭제하세요.
* 로그인 기능이 없습니다. 신뢰할 수 있는 네트워크 안에서만 쓰거나, 인증을 거는 리버스 프록시 뒤에 두세요.

이미지를 직접 빌드하려면 저장소의 `docker-compose.yml`을 쓰면 됩니다.

## 라이선스

이 프로젝트는 [BSD 2-Clause License](https://github.com/blackwaterbread/Konomi/blob/main/LICENSE)를 따릅니다.
