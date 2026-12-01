# Vendored scripts

작성자: 최진호
작성일: 2026-10-03

그래프가 필요할 때 D3를 읽는다. 콘솔의 유틸리티 CSS는 `npm run build:admin-css`로 생성한다. 파일을 교체하면 이 표와 자산 시험의 sha256 값을 갱신하고, D3의 경우 그래프 모듈이 사용하는 버전 해시도 갱신한다.

| 파일 | 버전 | 출처 | sha256 |
|-|-|-|-|
| d3-7.9.0.min.js | d3 7.9.0 | npm 패키지 d3@7.9.0 의 dist/d3.min.js | f2094bbf6141b359722c4fe454eb6c4b0f0e42cc10cc7af921fc158fceb86539 |
