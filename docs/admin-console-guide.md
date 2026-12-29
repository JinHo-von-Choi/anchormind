# AnchorMind 관리자 콘솔 사용 안내

## 접속

브라우저에서 아래 주소로 접속한다.

```
https://{도메인}/v1/internal/model/nothing/
```

마스터 키 입력 화면이 나타나면 `MEMENTO_ACCESS_KEY` 환경변수에 설정한 키를 입력하고 Enter를 누른다. 콘솔은 키를 브라우저 메모리에만 두므로, 페이지를 새로고침하거나 탭을 닫으면 키를 다시 입력한다.

관리자 계정이 하나 이상 있으면 로그인 화면에 ADMIN ACCOUNT 경로가 함께 나온다. 계정 이름, 비밀번호, TOTP 6자리(또는 복구 코드 한 개)를 입력한다. 세션은 절대 만료 12시간, 유휴 만료 30분이며 쿠키는 SameSite=Strict다. owner와 admin 역할 계정이 TOTP를 등록하기 전에는 비밀과 등록 URI가 나오고, 인증 앱의 코드를 입력하면 등록이 끝나며 복구 코드 10개가 한 번만 표시된다. 복구 코드는 이때 저장해 둔다. TOTP 비밀을 봉인하는 `MEMENTO_ADMIN_SEAL_KEY`가 없으면 등록을 시작하지 않는다. 마스터 키 로그인은 계정이 있어도 owner로 계속 동작한다. 계정 로그인의 설정과 규칙은 [configuration.md](configuration.md#관리자-계정)에 있다.

---

## Admin UI 아키텍처

Admin UI는 진입점 `admin.js`와 37개 ESM 모듈로 구성된다. Consolidator는 32개 stage(stageDefs 배열)를 순차 실행하며, 진행률 표시는 `stageDefs.length`(32)를 분모로 계산된다.

```
assets/admin/
├── index.html          # <script type="module"> 로 로드
├── admin.js            # 진입점, 모듈 초기화 오케스트레이션
├── vendor/             # Tailwind CSS 3.4.17, d3 7.9.0 사본과 PROVENANCE.md
├── fonts/              # JetBrains Mono, Material Symbols Outlined 부분 집합(woff2)과 라이선스
└── modules/
    ├── state.js        # 전역 상태, 화면 수명(렌더 문맥, 정리 함수), URL 해시 경로
    ├── api.js          # API 호출 추상화, 파일 내려받기
    ├── stats.js        # /stats 조회 공유(동시 요청 하나로 합침)
    ├── auto-refresh.js # 자동 갱신 주기·마지막 갱신 시각·일시정지
    ├── ui.js           # 공통 UI 유틸리티
    ├── format.js       # 날짜/숫자 포매팅
    ├── auth.js         # 인증/로그인
    ├── layout.js       # 레이아웃 구성
    ├── overview.js     # 개요 대시보드
    ├── keys.js         # API 키 관리
    ├── groups.js       # 그룹 관리
    ├── sessions.js     # 세션 관리
    ├── graph.js        # 지식 그래프
    ├── galaxy-model.js # 지식 그래프 배치 모델
    ├── galaxy-canvas.js # 지식 그래프 Canvas 렌더러
    ├── logs.js         # 로그 뷰어
    ├── audit.js        # 감사 로그
    ├── admin-users.js  # 관리자 계정
    ├── key-lifecycle.js # API 키 수명 카드
    ├── key-access.js   # API 키 그룹 접근 카드
    ├── key-retention.js # API 키 보존 정책 카드
    ├── key-cleanup-settings.js # API 키 자동 정리 설정 모달(Cleanup Settings)
    ├── key-memory.js   # API 키의 기억 카드(사용량, 옮기기, 비우기)와 삭제 거절 창
    ├── memory.js       # 메모리 운영
    ├── memory-selection.js # 파편 선택과 추가 조건
    ├── fragment-editor.js # 파편 편집과 이전 판 비교
    ├── fragment-ui.js  # 파편 화면의 공통 요소(단추, 배지, 표, 키와 workspace 선택)
    ├── bulk-actions.js # 여러 파편 작업의 입력 창
    ├── job-dialog.js   # 작업 미리보기와 진행 창
    ├── workspaces.js   # Workspace 정리
    ├── jobs.js         # 작업과 휴지통
    ├── cross-links.js  # Workspace가 다른 링크
    ├── review.js       # 검토 대기
    ├── conflicts.js    # 모순 처리
    ├── search-lab.js   # 검색 진단
    ├── metrics.js      # 메트릭 대시보드
    └── metrics-sparkline.js # 메트릭 스파크라인
```

화면 렌더러는 시작할 때 렌더 문맥을 받는다. 다른 메뉴로 옮기거나 같은 화면을 다시 그리면 앞 문맥의 요청은 취소되고, 늦게 도착한 응답은 화면에 그려지지 않는다. 자동 갱신 타이머, 그래프 애니메이션처럼 화면을 떠날 때 멈춰야 하는 것은 정리 함수로 등록되어 메뉴를 옮길 때 함께 멈춘다.

번들러 없이 브라우저 네이티브 ESM을 사용한다. index.html이 `<script type="module">` 태그로 진입점을 로드하고, 각 모듈은 ES import/export로 의존성을 해결한다. 화면 모듈은 그 메뉴를 처음 열 때 받는다. 그래서 로그인 화면에서는 공통 모듈만 받는다.

서버는 정적 파일을 브라우저의 `Accept-Encoding`에 따라 br 또는 gzip으로 압축해 보내고, `ETag`가 같으면 304로 답한다. woff2처럼 이미 압축된 형식은 그대로 보낸다.

Tailwind CSS와 d3 스크립트는 외부 CDN이 아니라 서버가 `assets/admin/vendor/`에서 제공한다(`/v1/internal/model/nothing/assets/vendor/...`). 글꼴도 `assets/admin/fonts/`에서 제공하므로 외부 접속이 막힌 곳에서도 아이콘과 고정폭 글꼴이 그대로 나온다. 콘솔 응답의 CSP 헤더는 `script-src 'self'`, `font-src 'self'`라 인라인 스크립트와 외부 스크립트·글꼴 호스트를 허용하지 않는다. 위반은 `<관리 경로>/csp-report`로 보고되어 `memento_admin_csp_violation_total{directive}`로 센다. 사본의 출처와 sha256은 `assets/admin/vendor/PROVENANCE.md`에 있다.

아이콘 글꼴에는 화면 코드가 쓰는 아이콘만 들어 있다. 화면 코드에 새 아이콘 이름을 쓰면 `python3 scripts/build-admin-fonts.py`로 글꼴을 다시 만든다. 이 스크립트에는 Python 패키지 `fonttools`와 `brotli`가 필요하다. 다시 만들지 않으면 새 아이콘은 이름 글자로 보인다.

---

## 화면 구성

좌측 사이드바의 메뉴 16개는 다섯 묶음으로 나뉜다. 메뉴가 화면보다 길면 사이드바 안에서 스크롤한다.

| 묶음 | 메뉴 |
|-|-|
| 개요 | 개요, 메트릭 |
| 접근 관리 | API 키, 그룹, 관리자 계정 |
| 메모리 운영 | 메모리 운영, Workspace 정리, 작업과 휴지통, 검토 대기, 모순 처리, 검색 진단, 지식 그래프 |
| 세션과 로그 | 세션, 로그, 감사 로그 |
| 시스템 | 설정 |

아래 절은 메뉴마다 역할과 읽는 법을 설명한다.

상단 커맨드바:
- 로그인 배지 -- 마스터 키로 들어왔으면 `MASTER KEY`, 관리자 계정으로 들어왔으면 `ADMIN · 계정 이름`을 보인다.
- HEALTH -- `/stats`의 healthFlags 실측 기반. 플래그가 없으면 OK(녹색), 있으면 개수를 적색으로 표시하며 마우스를 올리면 플래그 이름(redis_disconnected, db_pool_pressure, trust_proxy_hops_unset 등)이 보인다. 미로드 시 --.
- SYNCED -- 마지막 데이터 동기화 시각. 새로고침 버튼은 현재 화면을 다시 그리고 stats를 재조회한다.

주소:
- 현재 메뉴와 조회 조건이 주소의 `#/` 뒤에 남는다(예: `#/memory?topic=deploy&page=3&frag=frag-…`). 새로고침해도 보던 화면과 조건이 유지되고, 주소를 복사해 같은 화면을 공유할 수 있다.
- 브라우저의 뒤로 가기와 앞으로 가기로 메뉴 이동 기록을 오간다.
- 768px 이하 화면에서는 좌측 메뉴 버튼으로 사이드바를 여닫는다(오버레이·ESC로 닫기).

세션 만료:
- 요청이 401을 받으면 콘솔은 로그인 화면으로 돌아가 "세션이 만료됐습니다. 다시 로그인합니다."를 보인다. 다시 로그인하면 보던 주소의 화면으로 돌아간다.

---

### 1. 개요

시스템 전반의 상태를 한눈에 파악하는 화면이다.

상단 KPI 카드 6장:
- 전체 파편 수 -- 저장된 기억 단위의 총 개수
- 활성 세션 -- 현재 연결된 AI 클라이언트 수
- 오늘 API 호출 -- 당일 누적 요청 횟수
- 활성 키 -- 사용 가능 상태인 API 키 수
- 저장 용량 -- AnchorMind 스키마의 표와 색인이 차지하는 용량. 아래 줄에 데이터베이스 전체 용량을 함께 보인다. 다른 서비스와 데이터베이스를 함께 쓰면 두 값이 다르다
- Redis 상태 -- 캐시 서버 연결 상태

좌측 영역:
- 시스템 건전성 -- CPU 부하, 메모리, 디스크 사용률을 막대로 표시한다. 85% 이상이면 빨간색으로 바뀌며 주의가 필요하다. 머리글의 `AS OF`는 이 수치를 받은 시각이고, 우측에 서버 가동 시간(uptime)이 표시된다.
- 운영 상태 -- 스케줄러 작업마다 마지막 성공 시각, 실행 수, 실패 수를 보여 준다. 마지막 실패가 마지막 성공보다 늦은 작업은 빨간색이며 마우스를 올리면 오류 문구가 보인다. 마지막 통합(consolidate) 실행 결과와 기능 스위치 요약(켜짐, 꺼짐, 모드, 기본값과 다른 수, 잘못된 설정값)도 함께 보인다. 자동 정리가 꺼진 범위가 있으면 통합 실행 줄 끝에 `자동 정리 꺼진 범위 N곳`이, 전역이 manual이면 `자동 정리 꺼짐(전역)`이 붙는다. 그래서 만료 삭제 0건이 고장이 아니라는 것을 알 수 있다.
- 최근 메모리 활동 -- 가장 최근에 저장되거나 조회된 기억 파편 10건을 시간순으로 보여준다. 각 행의 타입 뱃지(Vector, Semantic, Graph 등)는 어떤 경로로 처리됐는지를 나타낸다.

우측 영역:
- 리스크 및 이상 징후 -- 임베딩 대기열 적체, 품질 미검증 파편 비율 등 운영 경고를 표시한다. 빨간 배경 항목은 즉시 확인이 필요하다.
- 빠른 작업 -- 키 생성, 그룹 생성, 검토 대기, 로그 열기 버튼. 클릭하면 해당 메뉴로 이동한다.
- Search Latency p50 -- L1(키워드)/L2(벡터)/L3(하이브리드) 검색 계층별 p50 응답 시간(ms) 실측값을 막대로 비교한다. 막대에 마우스를 올리면 실제 수치가 표시되며, 지표가 없으면 --로 표시된다. L3가 비정상적으로 높으면 벡터 인덱스 점검이 필요하다.
- Quality Verified -- 품질 검증(quality_verified)을 통과한 파편의 비율과 실제 건수(N / M fragments)를 도넛으로 표시한다.
- Top Topics -- 저장 파편 수 기준 상위 5개 주제와 전체 대비 비율. 데이터가 없으면 --로 표시된다.

갱신:
- 패널마다 따로 불러와 먼저 온 것부터 그린다.
- 30초마다 자동 갱신하며, 갱신 중에는 새 값이 올 때까지 이전 값을 유지한다. 우측 상단에 주기와 마지막 갱신 시각, 일시정지 버튼이 있다. 브라우저 탭이 가려져 있으면 갱신하지 않고, 돌아오면 바로 한 번 갱신한다.

---

### 2. API 키

외부 클라이언트가 MCP 서버에 접속할 때 사용하는 인증 키를 관리한다.

상단 KPI 4장: 활성 키, 비활성 키, 그룹 수, 미소속 키 수.

필터 바:
- GROUP -- 소속 그룹으로 필터링하는 셀렉트박스. 특정 그룹 선택 시 해당 그룹 멤버만 표시된다.
- STATUS -- 키 상태로 필터링하는 셀렉트박스 (All / Active / Inactive).

키 목록 테이블:
- Name -- 키 식별 이름
- Prefix -- 키의 앞 6자 (전체 키는 생성 시 1회만 표시)
- Status -- 활성이면 켜진 스위치, 비활성이면 꺼진 스위치로 표시한다. 상태는 상세 패널의 REVOKE KEY, ACTIVATE KEY로 바꾼다.
- Groups -- 소속 그룹 뱃지
- Created Date -- 생성일
- Usage (24h) -- 최근 24시간 호출 횟수 (스파크라인 차트)

키 생성:
1. 우측 상단 CREATE API KEY 버튼 클릭
2. 이름과 일일 호출 제한 입력
3. GENERATE AND VIEW SECRET 클릭
4. 표시되는 전체 키를 반드시 복사하여 안전한 곳에 저장한다. 이 키는 다시 표시되지 않는다.

`POST /v1/internal/model/nothing/keys`의 `permissions`는 `read`, `write` 중 하나 이상을 담은 배열이어야 하며 출처 신뢰 표지 `trusted_origin`을 함께 둘 수 있다. 생략하면 기본 권한이 적용된다. 빈 배열이나 `null`은 400으로 거절되고, `trusted_origin`만 있는 배열도 400이다.

키 상세의 PERMISSIONS 토글(READ, WRITE, TRUSTED_ORIGIN)은 `PUT /v1/internal/model/nothing/keys/:id/permissions`로 저장된다. TRUSTED_ORIGIN을 켠 키는 remember의 `origin` 주장(`user_stated`)으로 신뢰 등급 3까지 기록할 수 있고, 끈 키는 2가 상한이다(`MEMENTO_PROVENANCE`).

PERMISSIONS의 REVIEW_OFF와 REVIEW_ALL은 검토 대기열 방식 표지다(`MEMENTO_REVIEW_QUEUE`). REVIEW_OFF를 켠 키는 검토 표지를 달지 않고, REVIEW_ALL을 켠 키는 모든 쓰기가 검토 대기로 저장된다. 둘 중 하나만 켤 수 있으며 하나를 켜면 다른 하나는 꺼진다. 둘 다 끈 키는 규칙에 걸린 쓰기만 검토 대기로 둔다. 검토 대기 파편은 관리 API `GET /v1/internal/model/nothing/review`로 보고 `POST .../review/:id/approve`, `.../reject`로 결정한다.

키 행을 클릭하면 우측에 상세 패널이 열린다. 목록은 다시 받지 않고, 고른 키의 상세만 불러온다. 키보드로는 Tab으로 표에 들어가 위아래 방향키로 행을 옮기고 Enter나 Space로 고른다. 목록 조회가 실패하면 표 위에 실패 사유를 띄우고 마지막으로 받은 목록을 그대로 둔다.

상세 패널:
- Daily Rate Limit -- 일일 호출 제한을 인라인으로 편집한다. 숫자 입력 필드에 값을 입력하면 변경 즉시 `PUT /v1/internal/model/nothing/keys/:id/daily-limit` API로 저장된다.
- 접근 정책 -- 키의 정책을 한 카드에서 편집하고 정책 저장으로 한 번에 저장한다. 키에 따로 정하지 않은 항목은 서버 설정을 따른다고 적혀 있고, 그 값을 바꾸는 설정 화면으로 이어진다. 바뀐 필드만 `PATCH /v1/internal/model/nothing/keys/:id/policy`로 전송한다. 변경은 감사 로그(`admin key_policy`)에 필드 이름과 이전, 이후 값으로 남는다.
  - 기본 모드 -- API 키의 기본 mode preset. 값: `recall-only`, `write-only`, `onboarding`, 또는 정하지 않음(전체 도구 노출). 마스터 전용 preset(`audit`)은 API 키에 지정할 수 없다. 변경 이후 열린 세션부터 적용되고, `X-Memento-Mode` 헤더와 `initialize`의 `params.mode`가 DB 설정보다 우선한다.
  - 허용 workspace -- `allowed_workspaces` 허가 목록. 체크를 끄면 제한 없음(NULL)이다. 체크하고 한 줄에 하나씩 workspace를 입력한다. 목록 밖 workspace 주장은 `workspaceNotAllowed` 경고가 되고, `MEMENTO_WORKSPACE_GATE=true`이며 hard gate가 켜진 키에서만 저장이 거부된다. 읽기(recall, context 등과 resources/read)는 목록의 workspace와 전역 파편으로 제한되며, 목록 밖 읽기는 거부한다(`MEMENTO_WORKSPACE_READ_AUTHZ`가 `warn`이면 기록만 한다). workspace가 없는 쓰기는 항상 통과한다. 체크하고 목록을 비우면 모든 workspace 주장이 허가 집합 밖으로 판정되며, 저장 전에 단추가 확인 상태로 바뀌어 한 번 더 누르게 한다. 항목은 최대 64개, 항목당 128자이며 앞뒤 공백과 제어 문자는 받지 않는다.
  - 기본 workspace -- `default_workspace`. 호출이 workspace를 지정하지 않을 때 쓰는 값이다. 이 칸은 정책 저장과 따로 옆의 단추로 저장하며 `PATCH /v1/internal/model/nothing/keys/:id/workspace`로 보낸다. 비우고 저장하면 해제되어 workspace 없는 호출이 전역 범위로 저장된다.
  - 정책 위반 거부 -- `symbolic_hard_gate`. 켜면 PolicyRules 위반 또는 고신뢰 민감 정보 탐지(`sensitive.*`) 파편의 `remember`가 거부된다.
  - hard gate와 workspace 허가를 바꾸면 이 프로세스의 조회 캐시를 비우고, Redis가 켜져 있으면 다른 인스턴스에도 알린다. 변경하는 순간에 진행 중이던 조회가 이전 값을 캐시에 쓸 수 있지만, 그 항목은 TTL 30초가 지나면 만료되므로 늦어도 약 30초 안에 새 값이 적용된다.
- 외부 전송 -- 이 키의 기억을 외부 AI 서비스로 보낼 때 쓰는 정책이다. 서버 설정을 따를지, 이 키에만 따로 정할지 고른다. `egress_policy`에 저장되며 `egress.policy` 능력이 필요하다.
- LIFECYCLE -- 키 수명 카드. 변경은 모두 감사 이벤트로 남는다(`admin.key.lifecycle_update`, `admin.key.rotate`, `admin.key.revoke`, `admin.key.access_review`).
  - EXPIRES AT, OWNER, KIND, DESCRIPTION, RESTRICT ADDRESSES -- SAVE LIFECYCLE로 바뀐 필드만 `PATCH /v1/internal/model/nothing/keys/:id`에 보낸다. 만료 시각은 `Z` 또는 오프셋이 있는 ISO 8601(예: `2027-01-01T00:00:00Z`)이며 비우면 무기한이다. 다른 표기는 보내지 않는다. 허용 대역 목록은 `TRUST_PROXY_HOPS`가 설정된 서버에서만 저장된다. RESTRICT ADDRESSES를 켜고 한 줄에 하나씩 IPv4/IPv6 대역을 넣으면 그 대역 밖 주소의 인증과 세션 요청을 거부한다. 체크를 끄면 제한 없음, 체크하고 비우면 모든 주소 거부다.
  - ROTATE KEY -- 두 번 눌러 확정한다. 새 원시 키를 만들어 한 번만 보여 준다. ROTATION OVERLAP(시간)을 비우면 `MEMENTO_KEY_ROTATION_GRACE_HOURS`(기본 24) 동안 이전 키도 새 요청을 인증한다. 겹침이 끝나면 그보다 먼저 만든 이 키의 세션과 OAuth 토큰은 다음 사용 때 끝나고 클라이언트는 새 키로 다시 인증한다. 0을 넣으면 이전 키와 열린 세션이 바로 끝난다.
  - REVOKE PERMANENTLY -- 사유를 넣고 두 번 눌러 키와 모든 비밀을 폐기한다. 되돌릴 수 없고, 폐기한 키는 다시 활성화할 수 없다. 그 키의 세션은 바로 닫힌다.
  - SIGN ACCESS REVIEW -- 접근 검토 시각과 행위자를 남긴다.
- GROUP ACCESS -- 이 키가 그룹을 통해 읽을 수 있는 다른 키를 보여 주고, 키마다 받은 쓰기 권한(link, amend, forget)과 공유 workspace 제한도 함께 보여 준다. 아래 목록은 최근 7일 동안 다른 키의 recall 결과에 이 키의 파편이 들어간 기록이며, 읽은 키, recall 수, 파편 수, 마지막 시각이 나온다. 자료는 `GET /v1/internal/model/nothing/keys/:id/access`에서 온다.
- 저장된 기억 -- 이 키의 유효 파편, 앵커, 검토 대기, 닫힌 파편, 휴지통과 보류함의 수를 보여 준다.
  - 파편 보기, Workspace 정리 -- 이 키로 좁힌 화면을 연다.
  - 기억 옮기기 -- 키 전체, 전역 파편, workspace 하나 가운데 범위를 골라 다른 키로 옮기거나 복사한다. 검색 기록, 피드백, 검토 결정은 원래 키에 남는다.
  - 기억 비우기 -- 범위를 골라 휴지통으로 보내거나 바로 영구 삭제한다. 최근 7일 동안 이 키의 기억을 읽은 다른 키가 있으면 이름이 나온다. 기본으로 키를 먼저 비활성화하고, 실행하려면 키 이름을 적어야 한다.
- RETENTION -- 보존 정책 목록이다. SET POLICY에 `일수`를 넣으면 키 전체에, `workspace=일수`를 넣으면 그 workspace에만 적용되고, `workspace=`나 `*=`를 넣으면 정책이 지워진다. 정리 주기가 created_at이 그 일수보다 오래된 파편을 지우고, 앵커는 남긴다. 변경하면 감사 이벤트 `admin.key.retention_update`가 남는다. 자동 정리가 꺼졌거나 재개를 기다리거나 만료 없음인 범위는 일수 줄 아래에 한 줄씩 더 나온다(예: `team-a: auto cleanup off (expiry: inherits 90 days)`, `archive: no expiry`).
- CLEANUP SETTINGS -- 키 전체나 workspace 하나의 자동 정리와 만료 없음을 정하는 모달이다. 범위 목록은 이 키의 workspace(파편 수 순)이고, 목록에 없는 이름은 아래 입력에 쓴다.
  - AUTOMATIC CLEANUP -- Off로 두면 그 범위에서 정리 주기와 저장 경로가 자동 판단으로 파편을 지우거나, 병합·대체로 닫거나, permanent를 cold로 내리지 않는다. 파편이 계속 쌓여 할당량에 더 빨리 닿을 수 있다는 안내가 나오고, 그 범위에 보존 기간이 걸려 있으면 그 기간이 지나면 지워진다는 안내도 함께 나온다. 바꾸려면 `retention.manage` 능력이 필요하다. 없으면 이 항목은 읽기 전용이다. 전역이 manual(`MEMENTO_RETENTION_MODE`)이거나 `MEMENTO_RETENTION_AUTO_AFTER`가 미래 시각이면 모달 위에 그 사실이 나오고 이 항목이 잠긴다.
  - RETENTION PERIOD -- 지금 적용되는 기간과 출처(키 전체, 이 workspace)를 보여 준다. 여기서는 No expiry만 켜고 끈다. 일수는 SET POLICY로 바꾼다.
  - CURRENT STATE -- 그 범위의 파편 수, 키 할당량 사용량, 적용 중인 모드와 출처.
  - 자동 정리를 다시 켜거나 No expiry를 풀면, 저장 전에 같은 모달이 확인 화면으로 바뀐다. 다음 주기에 지워질 수, 강등될 수, 자동 거절될 수, 닫힐 완전 중복 수를 단계별로 보여 주고(part_of 묶음 보호로 남는 파편은 세지 않는다), 재개까지 기다릴 일수(기본 7, 0은 바로)를 받는다. 그 시각 전에는 꺼진 것으로 다루므로, 그 사이에 다시 Off로 돌릴 수 있다.
  - 저장하면 감사 이벤트 `admin.key.retention_scope_update`가 남고, detail에는 바뀐 필드만 담는다. Redis가 없으면 다른 서버는 최대 1분 뒤에 반영한다.
- 소속 그룹 관리:
  - ADD GROUP 버튼을 클릭하면 모달이 열리며 그룹을 선택할 수 있다.
  - Groups Directory 섹션의 각 그룹 행에 ASSIGN 버튼이 표시되며, 클릭 시 해당 키를 그룹에 추가한다.
  - 소속 그룹 목록에서 그룹 옆 X 버튼을 클릭하면 그룹에서 제거된다.
- REVOKE KEY -- 확인 모달을 거쳐 키를 비활성화한다. 비활성 키에서는 이 단추가 ACTIVATE KEY로 바뀌어 다시 활성화한다.
- DELETE PERMANENTLY -- 키를 완전히 삭제한다. 이중 확인 후 실행된다. 파편, 링크 재통합 이력, 끝나지 않은 작업이 있는 키는 삭제되지 않는다. 이때 열리는 창에 남은 수가 나오고, 거기서 바로 다른 키로 옮기거나 기억을 비울 수 있다. 휴지통의 파편도 남은 파편으로 센다.

키를 비활성화(REVOKE)하거나 삭제하면 이 프로세스에서 그 키로 연 세션이 즉시 닫힌다. 다른 인스턴스의 세션은 다음 사용 시 키 상태 재확인(`MEMENTO_SESSION_KEY_RECHECK_MS`, 기본 30000ms)으로 닫힌다.

---

### 3. 그룹

API 키를 논리적 단위로 묶어 관리한다. 같은 그룹의 키가 서로의 파편을 어디까지 읽고 다룰지는 멤버마다 정한 권한으로 정해진다.

상단 KPI 4장: 그룹 수, 전체 멤버 수, 빈 그룹 수, 미소속 키 수.

그룹 목록에서 행을 클릭하면 우측 패널에 멤버 목록이 나타난다.

그룹 생성:
1. CREATE GROUP 클릭
2. 그룹 이름과 설명 입력
3. 생성 후 API 키를 멤버로 추가

멤버 관리:
- 우측 패널의 ADD MEMBER에서 키를 고르고 권한을 체크한 뒤 추가한다. 기본 권한은 READ, SHARE, LINK다.
- 멤버 행 아래의 권한 버튼(READ, SHARE, LINK, AMEND, FORGET)을 누를 때마다 그 권한이 켜지거나 꺼지고, 켜진 권한은 강조 표시된다.
- 멤버 행의 SHARES를 누르면 이 멤버가 공유할 workspace를 쉼표로 적는다. `all`은 전체를 공유하고, 빈 값은 어떤 workspace도 공유하지 않는다. 목록을 정하면 다른 멤버는 요청 workspace가 목록 안에 있을 때만 이 멤버의 그 workspace 파편과 전역 파편을 읽는다.
- 멤버 행의 REMOVE를 누르면 그룹에서 뺀다.
- EFFECTIVE ACCESS를 누르면 읽는 키와 대상 키의 쌍마다 실제로 가능한 READ, LINK, AMEND, FORGET과 대상의 공유 workspace를 표로 보여 준다.
- 구성원 키 가운데 자동 정리가 꺼진 범위를 가진 키가 있으면 그룹 카드에 그 수가 나온다(`N member keys with auto cleanup off`). 그룹 단위 보존 정책은 없고, 공유된 파편은 쓴 키의 정책을 따른다.
- 그룹 카드의 Change Limit에서 그룹 파편 상한을 정한다. 멤버 키 전체의 살아 있는 파편 수가 상한에 이르면 멤버 키의 저장이 거부된다. 상한은 현재 파편 수보다 낮게 정할 수 없고, 비워 두면 상한이 없어진다. 변경하면 감사 이벤트 `admin.group.fragment_limit_update`가 남는다.

멤버 권한:

| 권한 | 뜻 |
|-|-|
| READ | 같은 그룹에서 SHARE를 가진 다른 멤버의 파편을 읽는다 |
| SHARE | 이 키의 파편을 같은 그룹에서 READ를 가진 멤버가 읽게 한다 |
| LINK | 읽을 수 있는 다른 멤버의 파편에 link 도구로 링크를 건다 |
| AMEND | 읽을 수 있는 다른 멤버의 파편을 amend로 고친다. 이력의 `amended_by`에 `<agentId>@key:<수정한 키 id>`가 남는다 |
| FORGET | 읽을 수 있는 다른 멤버의 파편을 id 지정 forget으로 지운다. topic 일괄 삭제는 자기 파편만 지운다 |

예를 들어 SHARE를 끈 멤버는 다른 멤버의 파편을 읽지만 자기 파편은 공유하지 않고, READ를 끈 멤버는 자기 파편만 읽는다. 두 키가 여러 그룹에 함께 속하면, 키 A가 키 B에 대해 갖는 권한을 그룹마다 판정해 합친다.

멤버십과 권한을 바꾸면 열린 세션에도 반영된다. 같은 프로세스에서 바꾸면 다음 요청부터 적용된다. 다른 인스턴스나 CLI에서 바꾸면 Redis가 켜져 있을 때는 알림을 받아 바로 적용되고, 꺼져 있으면 키 상태 재확인 주기(`MEMENTO_SESSION_KEY_RECHECK_MS`, 기본 30000ms) 안에 적용된다. 변경하면 감사 이벤트 `admin.group.member_add`, `admin.group.member_permissions`(이전 권한과 새 권한), `admin.group.member_remove`가 남는다.

---

### 4. 메모리 운영

저장된 기억 파편을 직접 열람·검색·반출하고, 검색 시스템의 실측 지표를 관측한다.

필터 바:
- CONTENT SEARCH -- 파편 본문 부분 일치 검색 (`q` 파라미터, ILIKE)
- TOPIC -- 주제별 필터 (텍스트 입력, 부분 일치)
- TYPE -- 파편 유형 (fact, error, decision, procedure, preference, episode, relation)
- KEY / GROUP -- 특정 API 키 또는 키 그룹의 파편만 조회
- 둘째 줄 -- workspace(전체, 전역, 이름), 상태(유효, 닫힘, 휴지통, 보류함), 세션 ID, 클라이언트, 만든 날의 범위. workspace 목록은 KEY를 고르면 그 키의 것이 나온다.
- SEARCH 버튼 또는 입력창에서 Enter로 검색 실행. 검색하면 열린 인스펙터를 닫고 첫 페이지부터 목록만 다시 받는다. 목록 위 요약 줄에 검색어와 적용한 필터가 나온다(예: `"deploy" · topic:infra · type:error`).
- EXPORT JSONL -- 현재 필터(KEY/GROUP/TOPIC/TYPE)에 해당하는 파편을 JSON Lines 파일로 다운로드한다. KEY 또는 GROUP 필터가 필수다(무필터 전체 반출은 API에서 `confirm=full` 명시 시에만 허용). 관리자 계정 로그인에서도 동작한다.
- IMPORT -- export 파일(`.jsonl`, `.ndjson`)이나 JSON 본문(`.json`)을 가져온다. 기록할 키 id를 비우면 마스터 범위로 기록한다. 기본은 시험 실행이며, 결과(새로 기록, 중복, 거부와 거부 사유, 오류, 링크 수)를 확인한 뒤 시험 실행을 끄고 다시 실행하면 기록된다.

검색 결과:
- 각 파편은 고유 ID(#MEM_XXXXX), 주제, 본문 미리보기(200자), 키 이름, workspace, 중요도(`IMPORTANCE`), 접근 횟수를 표시한다. workspace가 없는 파편에는 `전역`이 붙는다.
- 행을 클릭하면 우측 인스펙터에 파편 상세가 열린다(목록은 그대로 유지되고 인스펙터만 갱신된다): 전문, keywords, 메타(anchor·assertion·case·agent 등), 1-hop 링크(관계 유형·방향·상대 파편 미리보기), VIEW IN GRAPH 버튼(그 파편의 topic으로 지식 그래프를 연다), 변경 이력 버튼(amend 이전 판과 이 파편을 대체한 파편).
- 편집 -- 본문, topic, 유형, 키워드, 중요도, 검증 상태, 앵커를 고친다. 저장하기 전에 바뀌는 값을 앞뒤로 보여 준다. 편집 창을 연 뒤에 다른 곳에서 그 파편을 고쳤으면 저장하지 않고 지금 값을 보여 준다.
- 변경 이력의 "지금과 비교" -- 이전 판과 지금 값을 나란히 보여 준다. "이 판으로 되돌리기"를 누르면 그 판의 본문과 속성으로 다시 저장하며, 앵커 지정과 검증 상태는 지금 값을 유지한다.

여러 파편 고르기:
- 행의 체크 상자, "이 쪽 선택", "검색 결과 전체 선택"으로 고른다. 전체 선택은 지금 조건에 맞는 모든 파편을 대상으로 한다.
- 고르면 Workspace 옮기기, 다른 키로, 보류함으로, 휴지통으로, 영구 삭제 단추가 나온다. 로그인한 계정에 없는 능력의 단추는 나오지 않는다.
- 단추를 누르면 미리보기가 먼저 열린다. 처리할 수, 키와 workspace와 유형별 수, 빠지는 파편과 이유, 끊기는 링크를 확인하고 실행한다. 앵커, 검토 대기, 자동 정리를 끈 범위의 파편은 기본으로 빠지며 체크하면 포함된다.
- 100개를 넘는 작업과 영구 삭제는 건수를 적어야 실행된다. 다른 키로 옮길 때는 대상 키의 이름을 적는다.

우측 패널:
- Retrieval Analytics (7d) -- 최근 7일 실측: 검색 수, zero-result 비율, 검색 레이턴시 p50/p90/p99/avg, 피드백 품질(relevance/sufficiency). 값이 없으면 --.
- Anomaly Insights:
  - 결과 0건 검색 (7일) -- 최근 7일 결과가 0건인 검색 수. 누르면 검색 진단으로 이동한다.
  - 미해결 모순 -- 해소 기록이 없고 두 파편이 모두 유효한 모순 수. 누르면 모순 처리로 이동한다.
  - 품질 판정 전 -- 품질 판정(quality_verified)이 아직 없는 파편 수
  - 30일 넘게 접근 없음 -- 마지막 접근이 30일보다 오래된 파편 수

파편 목록, 검색 분석, 이상 징후는 따로 불러와 먼저 온 것부터 그린다.

하단 Search Activity (7d):
- 검색 경로 분포(L1/L2/L3 등 경로별 건수 막대)와 상위 검색 키워드를 표시한다.

페이지네이션:
- 하단에 10개 단위 페이지 버튼이 표시된다. 화살표로 이전/다음 페이지 이동.

---

### 5. Workspace 정리

키 하나의 workspace를 살펴보고, 섞이거나 갈라진 기억을 옮긴다. 위쪽에서 키를 고른다.

- 표 -- workspace마다 유효 파편, 닫힌 파편, 앵커, 검토 대기 수와 마지막 저장 시각, 상태가 나온다. 행을 누르면 그 workspace의 파편 목록이 열린다.

| 상태 | 뜻 |
|-|-|
| 전역 | workspace 없이 저장되어 모든 프로젝트의 조회에 나온다 |
| 프로젝트가 아닌 경로 | 홈이나 임시 폴더 이름으로 저장됐다 |
| 키 기본값 | 키의 `default_workspace`다. workspace를 보내지 않은 저장이 모인다 |
| 다른 표기 | 대소문자, 구분자, 끝의 `/`만 다른 workspace가 함께 있다 |
| 같은 이름 | 경로의 마지막 폴더 이름과 같은 workspace가 함께 있다 |
| 별칭 | 다른 workspace로 바꿔 처리하는 이름이다 |

- 두 개를 체크하면 합치는 단추가 나온다. 닫힌 파편과 보존 정책까지 옮기고, 고르면 별칭도 만든다.
- 파편 옮기기 -- 같은 세션의 다른 파편이 workspace를 하나만 썼으면 그 workspace를 추천한다. topic, 세션, 유형, 날짜로 직접 골라 옮길 수도 있다.
- 정리 도우미 -- 진단, 이름 맞추기, 추천대로 옮기기, 남은 파편의 네 단계로 안내한다. 어느 프로젝트의 것인지 알 수 없는 파편은 보류함으로 보내 두고 나중에 workspace를 정해 꺼낸다.

모든 변경은 미리보기를 거치고 "작업과 휴지통"에서 되돌릴 수 있다.

---

### 6. 작업과 휴지통

- 작업 -- 여러 파편을 한꺼번에 바꾼 기록이다. 키와 상태로 좁힌다. 행을 누르면 처리한 파편, 충돌한 파편과 이유, 함께 바뀐 링크가 나온다. 실행 중인 작업은 멈추고 이어서 실행할 수 있다. 서버가 다시 시작돼 끊긴 작업은 서버가 이어서 처리한다.
- 이 작업 되돌리기 -- 파편을 작업 전 값으로 돌린다. 작업 뒤에 다시 바뀐 파편은 그대로 두고 그 수를 보여 준다. 영구 삭제는 되돌릴 수 없다.
- 휴지통 -- 휴지통과 보류함의 파편이다. 조회와 context에는 나오지 않는다. 휴지통의 파편은 `MEMENTO_TRASH_RETENTION_DAYS`(기본 30일)가 지나면 지워지고, 보류함의 파편은 자동으로 지워지지 않는다. 복원할 때 workspace를 바꿔 꺼낼 수 있다.
- 자동 정리 -- 정리 주기마다 병합하거나 닫은 파편 수를 보여 주고, 주기 하나를 통째로 되돌린다.

---

### 7. 검토 대기

검토 관문에 걸린 파편을 오래된 순으로 보여 준다(`GET /review`, 능력 `review.decide`). 결정하지 않은 파편은 만든 지 30일이 지나면 자동으로 거절된다. 자동 정리가 꺼진 범위의 파편은 자동으로 거절하지 않고 관리자가 결정할 때까지 남긴다. 그런 범위가 있으면 머리글에 그 사실이 덧붙고, 해당 행에는 남은 일수 대신 `자동 만료 꺼짐`이 나온다.

- 키와 workspace 선택 -- 특정 키나 workspace의 파편만 본다.
- 여러 건 고르기 -- 체크한 파편을 한 번에 승인하거나 거절한다(한 번에 100건). 앵커 요청은 따로 결정하므로 체크 상자가 없다.
- 각 행 -- 유형, topic, 키, workspace, 만든 시각, 자동 거절까지 남은 일수, 본문 미리보기(500자), 검토 사유(지시 덮어쓰기 문구, 낮은 신뢰 출처의 지시성 파편, 권한 없는 앵커 요청, 앵커 지정 요청, 키 설정: 전부 검토), 출처와 신뢰 등급
- 승인 / 거절 -- 결정 메모(500자)를 함께 남길 수 있다. 권한 없는 앵커 요청은 "승인하면서 앵커 적용"을 고르면 앵커 상한을 확인한 뒤 적용한다. 거절한 파편은 만료된다.
- 결정 요청에는 파편마다 멱등 키가 붙는다. 같은 단추를 다시 눌러도 결정은 한 번만 기록된다.
- 50건씩 불러오며 더 있으면 "더 보기"가 나온다.

---

### 8. 모순 처리

같은 키의 두 파편을 잇는 `contradicts` 링크를 보여 주고 해소한다(`GET /memory/conflicts`, `POST /memory/conflicts/:id/resolve`).

- 키와 workspace 선택 -- 어느 한쪽이라도 그 workspace에 있으면 나온다. 파편마다 workspace가 함께 보인다.
- 미해결 / 전체 -- 미해결은 해소 기록이 없고 두 파편이 모두 유효한 모순이다. 전체는 해소한 것을 포함한 최근 100건이다.
- 왼쪽 유지 / 오른쪽 유지 -- 남길 쪽을 고르면 다른 쪽은 만료되고 `superseded_by` 링크가 생긴다. 만료될 쪽이 앵커 파편이면 단추가 꺼져 있다.
- 둘 다 유지 / 보류 -- 파편은 그대로 두고 결정만 기록한다.
- 파편 id를 누르면 메모리 운영 인스펙터에서 그 파편을 연다.
- 같은 모순을 다시 해소하면 처음 결정이 유지된다.

---

### 9. 검색 진단

- 키 범위 검색 -- 키 id(쉼표로 여러 개), 키워드, 자연어 질의, topic, type, 결과 수(최대 50)로 recall한다(`POST /search`). 키를 비우면 전체 범위다. workspace를 적으면 그 workspace에서 일하는 에이전트처럼 전역 파편과 함께 찾는다. 검색 이벤트와 접근 횟수는 "검색 이벤트와 접근 기록 남기기"를 체크했을 때만 남는다. 호출마다 감사 기록 `admin.memory.search`가 남는다. 기록을 남긴 검색은 결과에서 이벤트를 바로 열 수 있다.
- 검색 이벤트 -- 이벤트 id로 기록된 검색을 연다(`GET /search-events/:id`). 경로, 질의 유형, 결과·후보·예산 안 건수, 지연, 필터, 선택된 파편과 선택 근거 코드를 보여 준다.
  - 지금 상태로 확인 -- 기록 당시 선택된 파편 중 지금도 유효한 것과 사라진 것을 비교한다(`POST /search-events/:id/replay`, 부작용 없음).
  - 피드백 -- 관련 있음 / 관련 없음을 남긴다. 이미 피드백이 있는 이벤트는 새로 기록하지 않는다.
  - 아래 "최근 결과 0건 검색" 목록에서 고를 수도 있다.
- 시점 조회 -- 지정한 시각에 유효했던 파편을 중요도 순으로 최대 200개 보여 준다(`GET /memory/as-of`). 키 id와 workspace로 좁힐 수 있다.

---

### 10. 세션

현재 MCP 서버에 연결된 클라이언트 세션을 관리한다.

상단 KPI 4장:
- STREAMABLE -- 현재 방식(HTTP 기반) 세션 수
- LEGACY SSE -- 구 방식(상시 연결) 세션 수
- UNREFLECTED -- 비정상 종료 후 요약이 안 된 고아 세션 수
- TOTAL -- 전체 활성 세션 수

세션 테이블:
- Session ID -- 세션 참조값 앞 8자. 세션 id 자체는 관리 화면과 관리 API 어디에도 나오지 않는다
- Type -- STREAM 또는 SSE
- Key -- 어떤 API 키로 연결했는지 (master는 마스터 키 접속)
- Created / Last Active -- 생성 시각과 마지막 활동 시각
- Tools -- 해당 세션에서 호출한 도구 횟수 합계
- Reflected -- 세션 종료 시 요약이 생성됐는지 여부 (녹색 점 = 완료, 빨간 점 = 미완료)

세션을 클릭하면 우측 패널에 상세 정보가 표시된다:
- 도구별 호출 횟수
- 사용된 키워드
- 참조한 파편 수
- 최근 검색 이벤트
- FORCE REFLECT -- 종료된 세션의 요약을 수동 생성
- TERMINATE -- 활성 세션을 강제 종료 (이중 확인)

하단 버튼:
- REFLECT ALL -- 미반영 고아 세션을 일괄 요약 처리
- CLEANUP -- 만료된 세션 정리

---

### 11. 로그

서버의 Winston 로그 파일을 실시간으로 조회한다.

상단 KPI 4장: 오늘 INFO/WARN/ERROR 건수, 전체 로그 파일 수.

필터 컨트롤:
- 파일 선택 -- 날짜별/유형별 로그 파일 드롭다운 (combined, error, agent, exceptions, rejections)
- 레벨 필터 -- ALL, INFO, WARN, ERROR, DEBUG
- 키워드 검색 -- 로그 메시지 내 텍스트 검색
- 줄 수 -- 파일 끝에서 읽을 줄 수 (100/200/500/1000)
- Apply 버튼으로 조회 실행

로그 뷰어:
- 모노스페이스 글꼴로 로그를 표시한다.
- 레벨별 색상 구분: INFO(시안), WARN(보라), ERROR(빨강, 굵게), DEBUG(회색)

우측 사이드바:
- 파일 브라우저 -- 날짜별로 그룹핑된 로그 파일 목록. 클릭하면 해당 파일을 로드.
- 최근 에러 -- 오늘 발생한 에러 로그 최근 5건 미리보기
- 디스크 사용량 -- 전체 로그 용량, 보관 기간

#### 감사 로그

사이드바의 감사 로그 메뉴(로그 아래)는 `admin_audit_events` 해시 체인을 최근 순으로 보여 준다. 기록 범위와 체인 구조는 [configuration.md](configuration.md#감사-표)에 있다.

- 조건 -- ACTION(`admin.*`처럼 `.*`로 끝나면 접두어), ACTOR(`master`, `anonymous`, `system` 또는 키 id), TARGET TYPE, TARGET ID, WORKSPACE, OUTCOME(`success`, `failure`, `denied`), FROM, TO(ISO 날짜나 시각). APPLY로 다시 조회한다.
- 표 -- SEQ, TIME, ACTION, OUTCOME, ACTOR(키는 앞 8자), TARGET, DETAIL(한 줄 요약). 본문은 담기지 않고 `contentSha256`, `contentLength`만 보인다. 행을 누르면 전체 내용이 열리고, 여러 파편 작업의 기록이면 TARGET에서 그 작업으로 이동한다.
- MORE -- 쪽이 가득 차면 나타나며 더 오래된 50건을 이어 붙인다.
- EXPORT JSONL -- 지금 조건의 행을 seq 오름차순 `audit-events.jsonl`로 내려받는다. 줄마다 `prevHash`, `rowHash`가 있다.
- VERIFY -- 체인 전체를 다시 계산해 결과를 위쪽 띠에 적는다(온전하면 확인한 행 수와 기준점, 끊겼으면 첫 끊긴 seq와 사유). 같은 검사는 `memento-mcp audit verify`로도 실행한다.

#### 관리자 계정

사이드바의 관리자 계정 메뉴(감사 로그 아래)는 계정을 관리한다. 능력 `admin_user.manage`가 필요하며 owner 역할만 가진다.

- 표 -- USERNAME, ROLES(`owner`, `viewer@g:<그룹 id>`, `reviewer@g:<그룹 id>/team-a`처럼 역할, 그룹 범위, workspace), STATUS(`active`, `disabled`), TOTP(`on`, `off`), LAST LOGIN이 나온다. 비밀번호 해시와 TOTP 비밀은 어느 화면에도 나오지 않는다.
- 행 단추 -- ROLES(역할 바인딩 교체), DISABLE과 ENABLE, RESET TOTP(TOTP와 복구 코드를 초기화하고 그 계정의 세션을 폐기), REVOKE SESSIONS(계정의 모든 세션 폐기), DELETE(확인 뒤 삭제). 활성 owner가 하나뿐이면 그 계정의 삭제, 비활성화, owner 제거는 409 `last_owner`로 거절된다.
- 만들기 -- USERNAME, PASSWORD(12자 이상), ROLES(쉼표로 구분)를 넣고 CREATE를 누른다. workspace 바인딩은 그룹 범위와 함께 적을 때만 받는다(`역할@g:<그룹 id>/<workspace>`). 그룹 범위 관리자는 그 그룹 멤버 키의 파편, 사용량, 감사 기록만 보므로, 다른 키에 같은 이름의 workspace가 있어도 보이지 않는다. owner는 전역 바인딩만 받는다. 계정이 하나도 없으면 BOOTSTRAP OWNER 양식이 나오는데, 첫 owner는 마스터 키로 로그인한 상태에서만 만들 수 있다.
- 모든 변경은 감사 로그의 `admin.user.*` 행위로 남는다. 계정 세션이 TOTP 코드를 잃었을 때의 비상 복구는 서버 호스트에서 `anchormind admin recover --confirm`을 쓴다([cli.md](cli.md)).
- 권한 확인 -- 능력 이름(예: `mem.write`)과 workspace를 넣으면 지금 로그인한 주체가 그 능력을 가졌는지와 단계별 근거를 보여 준다(`GET /me/explain`). 입력 후보는 지금 가진 능력이다.

---

### 12. 메트릭

Prometheus 기반 핵심 지표를 한 화면에서 확인하는 대시보드다. 외부 Grafana 탭 없이 즉각 진단을 목적으로 하며, 심층 분석은 Grafana에서 수행한다.

엔드포인트: `GET /v1/internal/model/nothing/metrics-summary`
- master 키 인증 전용. 인증되지 않은 요청은 401을 반환한다.
- 응답 캐시 TTL: 10초. 운영자 폴링(30초)과 조합하여 서버 부하를 최소화한다.
- `?windowSec=N` 쿼리 파라미터로 rate 계산 윈도우 변경 가능 (기본 60초).

상단 카드 (8종):

| 카드 | 설명 | 소스 메트릭 |
|-|-|-|
| Active Sessions | 현재 연결된 세션 수 | mcp_active_sessions_streamable + mcp_active_sessions_legacy |
| Auth Denied (5m) | 인증 거부 발생률 (건/분) | memento_auth_denied_total rate |
| RBAC Denied (5m) | 권한 거부 발생률 (건/분) | memento_rbac_denied_total rate |
| Tenant Blocked | 테넌트 격리 차단 누적 수 | memento_tenant_isolation_blocked_total |
| RPC p50 / p99 | JSON-RPC 레이턴시 백분위 (ms) | mcp_rpc_method_duration_seconds histogram |
| Tool Errors (5m) | 도구 에러 발생률 (건/분) | mcp_errors_total{type="tool"} rate |
| Symbolic Gate Blocked | Symbolic hard-gate 차단 누적 수 | memento_symbolic_gate_blocked_total |
| OAuth Tokens (1h) | OAuth 토큰 발급률 (건/시간) | mcp_oauth_tokens_issued_total rate |

도구별 호출 통계 테이블 (하단 좌):

| 컬럼 | 설명 |
|-|-|
| tool | MCP 도구 이름 (remember, recall, context 등) |
| total_calls | 전체 호출 횟수 |
| success_rate | 성공 비율 (0.0 ~ 1.0) |
| p95_ms | 95번째 백분위 레이턴시 (밀리초) |

에러 타입별 분포 테이블 (하단 우):

| 컬럼 | 설명 |
|-|-|
| error_type | 에러 분류 레이블 (rpc_invalid_params 등) |
| count | 누적 발생 횟수 |
| last_seen | 마지막 발생 시각 (ISO 8601) |

폴링 및 새로고침:
- 30초 간격으로 자동 갱신한다. 헤더에 주기와 마지막 갱신 시각, 일시정지 버튼이 있다. 다른 메뉴로 옮기면 갱신을 멈춘다.
- 즉시 갱신이 필요하면 상단 바의 새로고침 아이콘을 클릭한다.
- 서버 측 캐시 TTL(10초)로 인해 갱신 후에도 최대 10초의 지연이 있을 수 있다.

Admin 메트릭 메뉴는 운영자 즉각 진단(at-a-glance health) 용도다. DB/Redis 의존 없이 prom-client in-memory에서 직접 산출하며, 심층 시계열 분석은 외부 Prometheus + Grafana 스택에서 `/metrics` 엔드포인트를 scrape하여 수행한다.

---

### 13. 지식 그래프

파편 간 관계를 시각적으로 탐색하는 화면이다.

상단 컨트롤:
- Topic 필터 -- 특정 토픽의 파편만 표시 (빈칸이면 전체)
- Group / Key 필터 -- 키 그룹 또는 특정 키의 파편으로 한정
- Workspace 필터 -- 한 workspace의 파편만 표시
- Workspace가 다른 링크 -- 서로 다른 workspace의 파편을 잇는 링크를 표로 본다. 만든 방법(자동, 직접, 알 수 없음)이 함께 나오고, 고른 링크나 자동으로 만든 링크 전체를 끊는다. 끊은 링크는 자동으로 다시 이어지지 않으며 "작업과 휴지통"에서 되돌린다.
- Limit 슬라이더 -- 표시할 최대 노드 수 (10~1000, 기본 200). API는 10000까지 받는다.
- Load 버튼 -- 그래프 데이터를 서버에서 불러와 렌더링
- COLOR 토글 -- 노드 색상 기준 전환. TYPE(기본, 파편 유형별)과 AGENT(agent_id 해시 색 — 멀티에이전트 케이스에서 기여 에이전트 구분) 두 모드이며, 범례가 함께 전환된다.

그래프 영역:
- 토픽별 노드 묶음은 하나의 태양계로 배치되고, 앵커 또는 가장 중요한 노드가 중심 항성으로 표현된다.
- 노드: 파편. 중요도에 따라 크기가 달라지며 타입별로 암석형·가스형·펄서·궤도형·정원형·왜행성·얼음형 천체 외형을 사용한다. 색상은 TYPE 또는 AGENT 모드에 따른다.
- 엣지: 파편 간 관계. 두께는 weight(반복 연결 시 증가)
- 노드 위에 마우스를 올리면 파편 내용·토픽·기여 agent_id 표시
- 마우스 휠/트랙패드로 확대·축소하고 빈 공간을 드래그해 이동한다. 원거리 태양계를 더블클릭하면 해당 계로 진입하며, 노드를 드래그하면 궤도에서 꺼내 원하는 위치에 고정할 수 있다.

하단 통계: 표시 중인 노드 수와 엣지 수.

렌더링 최적화:
- 이중 렌더러: 700개 미만이면서 링크가 5,000개 미만이면 기존 SVG force 그래프를 유지하고, 그 이상은 단일 Canvas 렌더러로 자동 전환한다.
- Canvas LOD: 먼 거리에서는 태양계와 계간 연결만, 중간 거리에서는 행성, 가까운 거리에서는 표면·고리·위성·레이블을 그린다.
- 원거리 성단은 청회색·금빛 중심핵 팔레트로 통일하고, 타입 색상은 행성 단계부터 사용한다. 행성과 위성은 적응형 12~24fps로 공전하며 `prefers-reduced-motion`에서는 정지한다.
- 충돌 방지 O(N) 궤도 배치와 계 단위 가시 영역 컬링: 고밀도 모드에서는 force simulation 없이 태양계가 겹치지 않게 배치하고 현재 화면에 들어온 계와 링크만 순회한다.
- 링크 예산: 선택 노드 내부 링크만 서버에서 조회하고 중요도순 최대 60,000개로 응답·렌더링해 과밀 시 전송량과 프레임 비용을 함께 제한한다. 잘린 응답은 통계에 `+`로 표시한다.
- SVG blur 필터 비활성화: 시뮬레이션/드래그 중 blur 필터를 끄고 안정화 후 복원한다. 프레임 비용 약 70% 감소.
- 인접맵(adjMap) 사전 구축: hover 시 O(1)로 연결된 링크를 하이라이트한다. 매 hover마다 전체 엣지를 순회하지 않는다.
- 위성 rAF 제어: force 시뮬레이션 진행 중에는 위성 애니메이션을 정지하고, document.hidden 상태에서는 requestAnimationFrame을 중단한다.
- 행성 크기 결정적 난수: fragRng 기반으로 노드 크기에 +-15% 변동을 적용한다. 동일 데이터에 대해 항상 같은 시각적 결과를 보장한다.

다른 메뉴로 옮기면 시뮬레이션과 애니메이션을 멈춘다.

API: `GET /memory/graph?topic=xxx&limit=50` -> `{ nodes: [...], edges: [...], edges_truncated: false }` (노드에 agent_id·is_anchor 포함)

---

### 14. 설정

서버 설정을 보고 바꾼다. 읽기는 `settings.read`, 바꾸기는 `settings.write`, 보안에 관한 값과 비밀값, 재시작은 `settings.security` 능력이 필요하다. owner는 모두, admin은 보안에 관한 값을 뺀 나머지를 바꿀 수 있다.

첫 화면:
- 묶음마다 서버가 지금 어떻게 동작하는지 문장으로 보여 준다. 문장 속 값을 누르면 그 값을 바꾸는 자리로 간다.
- 검색 칸에 변수 이름, 하려는 일, 겪은 증상을 넣어 설정을 찾는다.
- 확인이 필요한 것 -- 만료일도 허용 주소도 없는 키, 90일 넘게 쓰지 않은 키, 소유자가 다른 링크처럼 살펴볼 일을 건수와 함께 보여 준다. 항목마다 해당 화면으로 가거나, 이유를 적고 이대로 둘 수 있다.

바꾸기:
- 고른 값은 바로 적용되지 않고 아래쪽 띠에 모인다. 저장을 누르면 이전 값과 새 값을 나란히 보여 주고, 바꾼 이유를 함께 적을 수 있다.
- 재시작이 필요한 설정이 있으면 저장 창에서 지금 다시 시작할지 고른다. 다시 시작하는 동안 화면이 서버를 기다렸다가 결과를 알려 준다.
- 보안에 관한 값은 저장할 때 TOTP 코드(등록하지 않은 계정은 비밀번호, 마스터 키 로그인은 마스터 키)를 다시 묻는다. 한 번 확인하면 5분 동안 다시 묻지 않는다.
- 접속할 수 있는 주소처럼 화면에 들어오지 못하게 될 수 있는 설정은 적용한 뒤 2분 안에 유지를 눌러야 남는다. 누르지 않으면 이전 값으로 돌아간다.
- 새 설정으로 서버가 뜨지 않으면 이전 값으로 돌아가고, 첫 화면에 이유가 나온다.

AI 모델과 외부 전송:
- 예비 LLM을 순서대로 넣고, 저장하기 전에 연결을 시험한다. API 키를 저장하려면 봉인 키(`MEMENTO_ADMIN_SEAL_KEY`)가 있어야 한다.
- 임베딩 모델을 바꾸면 먼저 새 모델을 확인하고 벡터를 다시 만든다. 만드는 동안에는 지금 모델로 검색하고, 다 만들면 적용을 눌러 새 모델로 바꾼다.

모든 설정과 바꾼 기록:
- 모든 설정은 변수 이름, 지금 값, 값의 출처(화면에서 저장, 환경 변수, 기본값)를 표로 보여 준다. 화면에서 바꿀 수 없는 값도 어디에서 정하는지 함께 나온다.
- 바꾼 기록은 누가 언제 무엇을 바꿨는지 보여 주고, 항목마다 이전 값으로 되돌린다. 비밀값은 바뀌었다는 사실만 남는다.

우선순위와 서버에서 되돌리는 방법은 [configuration.md](configuration.md#관리자-화면에서-바꾸기)에 있다.

---

## Admin API Rate Limit

일부 Admin API 엔드포인트에 IP 기반 rate limit이 적용된다.

| 경로 | 메서드 | Rate Limit 적용 |
|------|--------|----------------|
| `/v1/internal/model/nothing/auth` | POST | 적용 |
| `/v1/internal/model/nothing/keys` | POST | 적용 |
| `/v1/internal/model/nothing/import` | POST | 적용 |

제한 초과 시 `429 Too Many Requests`와 `Retry-After` 헤더가 반환된다. 제한값은 서버의 `RATE_LIMIT_PER_IP` / `RATE_LIMIT_WINDOW_MS` 환경변수로 조정한다 (기본값: 30건/분).

`MEMENTO_ADMIN_AUTH_BACKOFF=on`이면 관리 인증이 연속 5회 실패한 뒤 다음 시도를 1, 2, 4초 순으로 최대 60초까지 늦추고, 지연 중에는 올바른 키도 429와 `Retry-After`를 받는다(기본 `off`). 실패 기록은 이 값과 무관하게 남는다. 관리 API의 변경 요청(GET 제외)과 관리 인증의 성공과 실패는 `admin <METHOD> <path>`, `admin_auth` 감사 기록으로 남는다.

반복 로그인 시도, 대량 키 생성, 대규모 파편 가져오기 작업은 이 제한에 걸릴 수 있다. import 작업이 대량이라면 단일 JSON 배열로 묶어 한 번에 요청하는 것이 권장된다.

---

## X-RateLimit 응답 헤더

API 키 세션의 MCP(`POST /mcp`) 응답에 `X-RateLimit-*` 헤더가 포함된다. Admin API 응답에는 붙지 않는다.

| 헤더 | 설명 |
|------|------|
| `X-RateLimit-Limit` | 키의 파편 할당량 |
| `X-RateLimit-Remaining` | 남은 파편 수 |
| `X-RateLimit-Resource` | 항상 `fragments` |

이 헤더는 MCP 클라이언트가 받는 응답 헤더에서 확인할 수 있다. 클라이언트 측에서 `Remaining` 값을 모니터링하여 파편 할당량 초과 전에 저장량을 조절할 수 있다.

## _meta 응답 구조 호환성

`_meta` 래퍼는 Admin UI 화면에 영향을 주지 않는다. Admin UI는 내부 REST API(`/v1/internal/model/nothing/*`)를 사용하며 MCP 도구 응답 포맷(`_meta`)에 의존하지 않는다.

---

## 일반 조작

공통적으로 적용되는 조작 방법:

- 삭제/비활성화 같은 파괴적 동작은 확인 모달이 뜬다. 실수로 누르더라도 한 번 더 확인을 거친다.
- 모달이 열리면 첫 입력 칸이나 단추로 포커스가 옮겨 가고, Tab은 모달 안에서만 돈다. Esc로 닫으면 모달을 연 단추로 포커스가 돌아간다.
- 동작 결과는 우측 상단 토스트 알림으로 표시된다: 시안(정보), 녹색(성공), 빨강(실패), 보라(경고). 서버가 변경을 거절하면 실패 알림이 뜨고 성공 알림은 뜨지 않는다. 화면 낭독기는 실패 알림을 바로 읽고, 다른 알림은 읽던 내용을 마친 뒤 읽는다.
- 데이터는 탭 전환 시 자동으로 최신화된다. 수동 새로고침은 상단 바의 새로고침 아이콘 클릭.
- 로그아웃은 사이드바 하단의 LOGOUT 클릭. 마스터 키는 브라우저 메모리에서 지워지고, 관리자 계정 세션은 서버에서 폐기된다.
