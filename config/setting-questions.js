/**
 * 설정 화면의 질문
 *
 * 운영자가 자주 정하는 것만 질문으로 만들어 일곱 주제에 나눠 둔다. 나머지는 "모든 설정"에서 바꾼다. 질문 하나는
 * config/settings.js의 이름을 하나 이상 가리키고, 선택지 하나가 그 값을 함께 정한다.
 *
 * 질문의 형식(kind)
 *   choice    선택지. options에서 고르고, custom이 있으면 숫자를 직접 넣는다
 *   origins   주소 목록
 *   llm       LLM 제공자와 예비 모델 표
 *   embedding 벡터를 만드는 모델. 바꾸면 벡터를 다시 만드는 작업이 된다
 *
 * 선택지
 *   set     고르면 저장할 값. 지금 값이 이 값과 모두 같으면 고른 상태로 보인다
 *   label   선택지 이름
 *   effect  달라지는 일
 *   phrase  첫 화면의 요약 문장에 들어갈 말
 *   rare    드물게 쓰는 값. 지금 값일 때만 선택지로 보인다
 *   when    set 대신 쓰는 판정. "*"는 비어 있지 않은 값이다
 *
 * period는 질문이 말하는 기준 시간("1분에", "하루")을 정하는 환경 변수다. normal과 다르면 화면이 실제 시간을 덧붙인다.
 * custom의 scale은 화면 숫자 하나가 저장 값 몇인지다(시간을 ms로 저장하는 식). phrase의 {n}에 숫자가 들어간다.
 * example은 고른 선택지에 따라 실제 요청이 어떻게 처리되는지다. ok는 받는지 여부, lines는 응답 내용이다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

const REJECTED_LONG = [
  "본문은 300자까지 저장합니다(보낸 본문 415자). 다음 가운데 하나로 다시 보내세요.",
  "- 115자 이상 줄이기", "- 사실별로 나눠 batch_remember로 보내기", "- 작업 경과라면 type=\"episode\"로 보내기"
];

export const QUESTIONS = Object.freeze([
  /* 접속과 권한 */
  {
    id: "workspace_read", topic: "access", kind: "choice", vars: ["MEMENTO_WORKSPACE_READ_AUTHZ"],
    q: "키에 정한 workspace 밖을 읽으려 하면", words: "허용 workspace 격리 제한",
    options: [
      { set: { MEMENTO_WORKSPACE_READ_AUTHZ: "enforce" }, label: "읽지 못하게 막는다", effect: "제한 밖 기억은 나오지 않는다. 허용된 workspace 이름을 함께 알려 준다.", phrase: "읽지 못하게 막는다" },
      { set: { MEMENTO_WORKSPACE_READ_AUTHZ: "warn" }, label: "경고만 남기고 보여 준다", effect: "키에 제한을 걸어 두어도 다른 workspace의 기억이 나온다.", phrase: "경고만 남기고 보여 준다" },
      { set: { MEMENTO_WORKSPACE_READ_AUTHZ: "off" }, label: "확인하지 않는다", effect: "키에 정한 제한이 읽을 때는 쓰이지 않고 기록도 남지 않는다.", phrase: "확인하지 않고 보여 준다", rare: true }
    ],
    example: { title: "web만 허용한 키가 finance를 조회하면", cases: [
      { ok: false, head: "거부", lines: ["이 키는 web만 읽을 수 있다."] },
      { ok: false, head: "finance의 기억을 돌려준다", lines: ["서버 로그에 경고가 남는다."] },
      { ok: false, head: "finance의 기억을 돌려준다", lines: [] }
    ] }
  },
  {
    id: "security_profile", topic: "access", kind: "choice", vars: ["MEMENTO_SECURITY_PROFILE"],
    q: "보안 수준", words: "strict 프로필",
    options: [
      { set: { MEMENTO_SECURITY_PROFILE: "standard" }, label: "표준", effect: "항목마다 정한 값을 쓴다.", phrase: "표준" },
      { set: { MEMENTO_SECURITY_PROFILE: "strict" }, label: "엄격", effect: "따로 정하지 않은 보안 항목 8개를 한 번에 거부로 바꾼다.", phrase: "엄격" }
    ]
  },
  {
    id: "browser_origins", topic: "access", kind: "origins", vars: ["ALLOWED_ORIGINS", "MEMENTO_CORS_MODE", "MCP_STRICT_ORIGIN"],
    q: "브라우저에서 접속할 수 있는 주소", words: "cors origin 403 출처",
    note: "비워 두면 이 서버와 Claude, ChatGPT의 웹 주소만 받는다. 터미널이나 서버에서 쓰는 클라이언트에는 영향이 없다.",
    phrase: {
      none: "이 서버와 Claude, ChatGPT에서만", some: "적어 둔 주소 {n}곳에서만",
      open: { when: { MCP_STRICT_ORIGIN: "false" }, text: "어느 주소에서나" }
    }
  },
  {
    id: "oauth_register", topic: "access", kind: "choice", vars: ["MCP_ALLOW_AUTO_DCR_REGISTER"],
    q: "처음 보는 OAuth 앱이 연결하려 하면", words: "oauth dcr 앱 등록",
    options: [
      { set: { MCP_ALLOW_AUTO_DCR_REGISTER: "false" }, label: "등록을 거부한다", effect: "신뢰 목록에 있는 앱만 바로 연결된다. 다른 앱은 먼저 등록해야 한다.", phrase: "등록을 거부한다" },
      { set: { MCP_ALLOW_AUTO_DCR_REGISTER: "true" }, label: "자동으로 등록한다", effect: "누구든 앱을 등록할 수 있다. 외부에 공개한 서버에는 맞지 않는다.", phrase: "자동으로 등록한다" }
    ]
  },

  /* 기억 저장 */
  {
    id: "too_long", topic: "memory", kind: "choice", vars: ["MEMENTO_CONTENT_OVERFLOW"],
    q: "본문이 300자를 넘으면", words: "본문 길이 글자 수 잘림 잘려요 truncate",
    options: [
      { set: { MEMENTO_CONTENT_OVERFLOW: "reject" }, label: "저장하지 않고 고치는 법을 알려 준다", effect: "AI가 줄이거나 나눠서 다시 보낸다. 내용이 잘려 나가지 않는다.", phrase: "저장하지 않고 고치는 법을 알려 준다" },
      { set: { MEMENTO_CONTENT_OVERFLOW: "truncate" }, label: "앞 300자만 저장한다", effect: "한 번에 저장되지만 뒷부분은 버려진다.", phrase: "앞 300자만 저장한다" }
    ],
    example: { title: "415자를 저장하려고 하면", cases: [
      { ok: false, head: "저장하지 않음", lines: REJECTED_LONG },
      { ok: true, head: "앞 300자 저장", lines: ["뒤의 115자는 남지 않는다. 응답에 content_truncated가 붙는다."] }
    ] }
  },
  {
    id: "no_workspace", topic: "memory", kind: "choice", vars: ["MEMENTO_MISSING_WORKSPACE"],
    q: "workspace를 정하지 않고 저장하면", words: "전역 프로젝트 누락 저장이 안 돼요 거부",
    options: [
      { set: { MEMENTO_MISSING_WORKSPACE: "reject" }, label: "거부한다", effect: "어느 프로젝트의 기억인지 분명해진다.", phrase: "거부한다" },
      { set: { MEMENTO_MISSING_WORKSPACE: "warn" }, label: "전역으로 저장하고 경고한다", effect: "모든 프로젝트에서 보이는 기억이 된다.", phrase: "전역으로 저장하고 경고한다" },
      { set: { MEMENTO_MISSING_WORKSPACE: "allow" }, label: "전역으로 저장한다", effect: "알리지 않고 모든 프로젝트에서 보이는 기억으로 저장한다.", phrase: "전역으로 저장한다" }
    ]
  },
  {
    id: "sensitive", topic: "memory", kind: "choice", vars: ["MEMENTO_SENSITIVE_SCAN"],
    q: "비밀번호나 개인정보가 들어 있으면", words: "마스킹 전화번호 이메일 주민등록번호 api 키 토큰",
    options: [
      { set: { MEMENTO_SENSITIVE_SCAN: "mask" }, label: "가리고 저장한다", effect: "API 키, 토큰, 비밀번호, 주민등록번호, 카드 번호, 이메일, 휴대전화 번호를 가린다.", phrase: "가리고 저장한다" },
      { set: { MEMENTO_SENSITIVE_SCAN: "reject" }, label: "저장을 거부한다", effect: "이메일과 휴대전화 번호는 가리고, 나머지가 나오면 저장하지 않는다.", phrase: "저장을 거부한다" },
      { set: { MEMENTO_SENSITIVE_SCAN: "off" }, label: "기본 규칙만 쓴다", effect: "API 키, 이메일, 비밀번호, 휴대전화 번호만 본문에서 가린다.", phrase: "기본 규칙으로만 가린다" }
    ],
    example: { title: "password=hunter2xyz, 담당자 kim@example.com", cases: [
      { ok: true, head: "저장", lines: ["password: [REDACTED_PWD], 담당자 [REDACTED_EMAIL]"] },
      { ok: false, head: "저장하지 않음", lines: ["비밀번호가 들어 있다고 알려 준다."] },
      { ok: true, head: "저장", lines: ["password: [REDACTED_PWD], 담당자 [REDACTED_EMAIL]", "주민등록번호와 카드 번호는 가리지 않는다."] }
    ] }
  },
  {
    id: "review_queue", topic: "memory", kind: "choice", vars: ["MEMENTO_REVIEW_QUEUE"],
    q: "지시를 덮어쓰려는 문장처럼 의심스러운 쓰기는", words: "검토 승인 프롬프트 인젝션 오염",
    options: [
      { set: { MEMENTO_REVIEW_QUEUE: "on" }, label: "검토 대기에 넣는다", effect: "관리자가 승인하기 전에는 AI에게 보이지 않는다.", phrase: "검토 대기에 넣는다" },
      { set: { MEMENTO_REVIEW_QUEUE: "off" }, label: "바로 저장한다", effect: "이미 기다리는 기억은 그대로 남는다.", phrase: "바로 저장한다" }
    ]
  },

  /* 검색 */
  {
    id: "rerank", topic: "search", kind: "choice", vars: ["MEMENTO_RERANKER_ENABLED", "RERANKER_MODEL", "RERANKER_URL"],
    q: "찾은 기억을 한 번 더 정렬할까", words: "리랭커 정확도 순위 느림 느려요 엉뚱한 기억",
    options: [
      { when: { RERANKER_URL: "*" }, set: {}, label: "외부 서비스로 다시 정렬한다", effect: "RERANKER_URL에 적은 주소로 질문과 후보 본문을 보내 순서를 정한다. 모든 설정에서 이 주소를 지우면 아래 선택지를 쓸 수 있다.", phrase: "외부 서비스로 한 번 더 정렬해 보여 준다", rare: true },
      { set: { MEMENTO_RERANKER_ENABLED: "false" }, label: "검색 점수 순서로 보여 준다", effect: "한국어 시험 문항에서 정답이 1위로 나온 비율은 87%다.", phrase: "검색 점수 순서로 보여 준다" },
      { set: { MEMENTO_RERANKER_ENABLED: "true", RERANKER_MODEL: "multilingual-small" }, label: "내용을 비교하는 모델로 다시 정렬한다", effect: "정답이 1위로 나온 비율이 98%로 오른다. CPU에서 호출마다 0.4~0.6초가 더 걸리고, 처음 켤 때 270MB 모델을 내려받는다.", phrase: "모델로 한 번 더 정렬해 보여 준다" },
      { when: { MEMENTO_RERANKER_ENABLED: "true" }, set: {}, label: "다른 내장 모델로 다시 정렬한다", effect: "RERANKER_MODEL에 적은 모델을 쓴다. 한국어를 쓰면 위의 선택지가 더 정확하다.", phrase: "모델로 한 번 더 정렬해 보여 준다", rare: true }
    ]
  },
  {
    id: "other_workspaces", topic: "search", kind: "choice", vars: ["MEMENTO_RECALL_OTHER_WORKSPACES"],
    q: "지금 workspace에서 찾지 못하면", words: "다른 프로젝트 검색 범위 못 찾아요",
    options: [
      { set: { MEMENTO_RECALL_OTHER_WORKSPACES: "auto" }, label: "읽을 수 있는 다른 workspace도 찾아본다", effect: "다른 곳에서 찾은 기억은 workspace 이름을 붙여 최대 5건까지 따로 보여 준다.", phrase: "다른 workspace도 찾아본다" },
      { set: { MEMENTO_RECALL_OTHER_WORKSPACES: "off" }, label: "찾지 못했다고 답한다", effect: "AI가 직접 요청할 때만 다른 workspace를 찾는다.", phrase: "찾지 못했다고 답한다" }
    ]
  },
  {
    id: "synthetic_query", topic: "search", kind: "choice", vars: ["MEMENTO_SYNTHETIC_QUERY_ENABLED"], sends: true,
    q: "저장할 때 예상 질문도 만들어 둘까", words: "합성 질의 표현 차이",
    options: [
      { set: { MEMENTO_SYNTHETIC_QUERY_ENABLED: "false" }, label: "만들지 않는다", effect: "본문만으로 찾는다.", phrase: "만들어 두지 않는다" },
      { set: { MEMENTO_SYNTHETIC_QUERY_ENABLED: "true" }, label: "만든다", effect: "질문과 본문의 표현이 달라도 잘 찾는다. 저장할 때마다 LLM을 한 번 부르고 본문이 그 제공자로 전송된다.", phrase: "만들어 둔다" }
    ]
  },

  /* AI 모델과 외부 전송 */
  {
    id: "llm", topic: "models", kind: "llm", vars: ["LLM_PRIMARY", "LLM_FALLBACKS"],
    q: "요약과 모순 판정에 쓰는 모델", words: "gemini codex openai claude 모델 제공자 예비 폴백",
    note: "위에서부터 차례로 쓴다. 앞 모델이 응답하지 않으면 다음 모델로 넘어간다."
  },
  {
    id: "egress", topic: "models", kind: "choice", vars: ["MEMENTO_EGRESS_POLICY"], keyField: "egress",
    q: "기억을 외부 모델로 보내기 전에", words: "전송 개인정보 유출 마스킹",
    options: [
      { set: { MEMENTO_EGRESS_POLICY: "on" }, label: "비밀값을 가리고 기록을 남긴다", effect: "키마다 정한 외부 전송 제한도 지킨다.", phrase: "비밀값을 가린다" },
      { set: { MEMENTO_EGRESS_POLICY: "off" }, label: "그대로 보낸다", effect: "키마다 정한 제한과 전송 기록도 함께 꺼진다.", phrase: "아무것도 가리지 않는다" }
    ]
  },
  {
    id: "llm_budget", topic: "models", kind: "choice", vars: ["LLM_TOKEN_BUDGET_INPUT", "LLM_TOKEN_BUDGET_OUTPUT", "LLM_TOKEN_BUDGET_WINDOW_SEC"],
    period: { name: "LLM_TOKEN_BUDGET_WINDOW_SEC", normal: "86400", scale: 1 },
    q: "LLM 하루 사용량", words: "토큰 비용 요금 돈 한도",
    options: [
      { set: { LLM_TOKEN_BUDGET_INPUT: null }, label: "제한하지 않는다", effect: "사용량만 기록한다.", phrase: "제한하지 않는다" },
      { set: { LLM_TOKEN_BUDGET_INPUT: "500000" }, label: "입력 50만 토큰", effect: "한도에 이르면 다음 날까지 LLM을 부르지 않는다. 저장과 검색은 그대로 된다.", phrase: "입력 500,000토큰까지다" }
    ],
    custom: { name: "LLM_TOKEN_BUDGET_INPUT", scale: 1, unit: "토큰", min: 1000, phrase: "입력 {n}토큰까지다" }
  },
  {
    id: "embedding", topic: "models", kind: "embedding", vars: ["EMBEDDING_PROVIDER", "EMBEDDING_MODEL", "EMBEDDING_DIMENSIONS"],
    q: "검색용 벡터를 만드는 모델", words: "임베딩 벡터 차원 bge e5",
    note: "모델을 바꾸면 저장된 기억의 벡터를 모두 다시 만든다. 끝날 때까지 검색은 지금 벡터를 쓴다."
  },

  /* 정리와 보존 */
  {
    id: "retention", topic: "cleanup", kind: "choice", vars: ["MEMENTO_RETENTION_MODE"], keyField: "retention",
    q: "오래 쓰지 않은 기억은", words: "자동 삭제 gc 보존 망각 정리 기억이 사라져요 지워져요",
    options: [
      { set: { MEMENTO_RETENTION_MODE: "auto" }, label: "자동으로 정리한다", effect: "쓰지 않는 기억을 지우고 겹치는 기억을 하나로 합친다.", phrase: "자동으로 정리한다" },
      { set: { MEMENTO_RETENTION_MODE: "manual" }, label: "사람이 지울 때만 지운다", effect: "기억이 계속 쌓인다. 키에 정한 보존 기간은 그대로 지킨다.", phrase: "사람이 지울 때만 지운다" }
    ]
  },
  {
    id: "consolidate_interval", topic: "cleanup", kind: "choice", vars: ["CONSOLIDATE_INTERVAL_MS"],
    q: "정리하는 간격", words: "주기 consolidate 통합",
    options: [
      { set: { CONSOLIDATE_INTERVAL_MS: "28800000" }, label: "8시간마다", effect: "하루 세 번 정리한다.", phrase: "8시간마다" },
      { set: { CONSOLIDATE_INTERVAL_MS: "86400000" }, label: "하루에 한 번", effect: "LLM을 덜 부르지만 모순과 중복이 늦게 정리된다.", phrase: "하루에 한 번" }
    ],
    custom: { name: "CONSOLIDATE_INTERVAL_MS", scale: 3_600_000, unit: "시간", min: 1, max: 168, phrase: "{n}시간마다" }
  },
  {
    id: "trash", topic: "cleanup", kind: "choice", vars: ["MEMENTO_TRASH_RETENTION_DAYS"],
    q: "휴지통에 넣은 기억을 완전히 지우는 때", words: "휴지통 삭제 복구 되살리기",
    options: [
      { set: { MEMENTO_TRASH_RETENTION_DAYS: "30" }, label: "30일 뒤", effect: "그 전에는 되돌릴 수 있다.", phrase: "30일 뒤" },
      { set: { MEMENTO_TRASH_RETENTION_DAYS: "90" }, label: "90일 뒤", effect: "바꾼 뒤에 넣는 기억부터 적용된다.", phrase: "90일 뒤" }
    ],
    custom: { name: "MEMENTO_TRASH_RETENTION_DAYS", scale: 1, unit: "일", min: 1, max: 3650, phrase: "{n}일 뒤" }
  },

  /* 사용량 한도 */
  {
    id: "rate_limit", topic: "limits", kind: "choice", vars: ["RATE_LIMIT_PER_KEY", "RATE_LIMIT_WINDOW_MS"],
    period: { name: "RATE_LIMIT_WINDOW_MS", normal: "60000", scale: 1000 },
    q: "키 하나가 1분에 부를 수 있는 횟수", words: "요청 한도 속도 제한 429 too many requests 막힘 막혀요",
    options: [
      { set: { RATE_LIMIT_PER_KEY: "60" }, label: "60번", effect: "에이전트 하나가 키 하나를 쓸 때 맞는다.", phrase: "60번" },
      { set: { RATE_LIMIT_PER_KEY: "100" }, label: "100번", effect: "에이전트 두세 개가 키 하나를 함께 쓸 때 맞는다.", phrase: "100번" },
      { set: { RATE_LIMIT_PER_KEY: "300" }, label: "300번", effect: "여러 에이전트가 키 하나를 함께 쓸 때 맞는다.", phrase: "300번" }
    ],
    custom: { name: "RATE_LIMIT_PER_KEY", scale: 1, unit: "번", min: 1, max: 100_000, phrase: "{n}번" }
  },
  {
    id: "daily_limit", topic: "limits", kind: "choice", vars: ["DEFAULT_DAILY_LIMIT"], keyField: "daily_limit",
    q: "새로 만드는 키의 하루 호출 한도", words: "일일 한도 daily",
    note: "이미 만든 키의 한도는 바뀌지 않는다. 그 키의 상세 화면에서 바꾼다.",
    options: [
      { set: { DEFAULT_DAILY_LIMIT: "1000" }, label: "1,000번", effect: "사람 한 명이 가끔 쓰는 키에 맞는다.", phrase: "1,000번" },
      { set: { DEFAULT_DAILY_LIMIT: "10000" }, label: "10,000번", effect: "에이전트가 하루 종일 쓰는 키에 맞는다.", phrase: "10,000번" }
    ],
    custom: { name: "DEFAULT_DAILY_LIMIT", scale: 1, unit: "번", min: 1, phrase: "{n}번" }
  },
  {
    id: "session_ttl", topic: "limits", kind: "choice", vars: ["SESSION_TTL_MINUTES"],
    q: "쓰지 않는 세션을 끝내는 때", words: "세션 만료 로그아웃 끊겨요 ttl",
    options: [
      { set: { SESSION_TTL_MINUTES: "1440" }, label: "하루 뒤", effect: "다음 날 다시 접속하면 새 세션으로 시작한다.", phrase: "하루 뒤" },
      { set: { SESSION_TTL_MINUTES: "43200" }, label: "30일 뒤", effect: "도구를 쓸 때마다 30일이 다시 시작된다.", phrase: "30일 뒤" }
    ],
    custom: { name: "SESSION_TTL_MINUTES", scale: 1440, unit: "일", min: 1, max: 365, phrase: "{n}일 뒤" }
  },

  /* 서버와 로그 */
  {
    id: "public_url", topic: "server", kind: "origins", vars: ["MEMENTO_PUBLIC_URL"],
    q: "밖에서 접속하는 주소", words: "도메인 공개 주소 https oauth",
    note: "OAuth 로그인 주소를 이 값으로 만든다. 비어 있으면 이 컴퓨터에서만 OAuth로 접속할 수 있다.",
    phrase: { none: "정하지 않은 주소", some: "{list}" }
  },
  {
    id: "log_level", topic: "server", kind: "choice", vars: ["LOG_LEVEL"],
    q: "서버 로그를 얼마나 자세히 남길까", words: "log debug 디버그",
    options: [
      { set: { LOG_LEVEL: "warn" }, label: "문제만", effect: "경고와 오류만 남긴다.", phrase: "문제만" },
      { set: { LOG_LEVEL: "info" }, label: "보통", effect: "요청과 정리 결과까지 남긴다.", phrase: "보통 수준으로" },
      { set: { LOG_LEVEL: "debug" }, label: "자세히", effect: "원인을 찾을 때만 쓴다. 로그가 빠르게 늘어난다.", phrase: "자세히" },
      { set: { LOG_LEVEL: "error" }, label: "오류만", effect: "경고도 남기지 않는다.", phrase: "오류만", rare: true },
      { set: { LOG_LEVEL: "http" }, label: "HTTP 요청까지", effect: "요청 하나하나를 남긴다.", phrase: "HTTP 요청까지", rare: true },
      { set: { LOG_LEVEL: "verbose" }, label: "더 자세히", effect: "보통보다 많고 자세히보다 적다.", phrase: "꽤 자세히", rare: true },
      { set: { LOG_LEVEL: null }, label: "실행 환경에 맞춘다", effect: "NODE_ENV=production이면 보통, 아니면 자세히 남긴다.", phrase: "실행 환경에 맞춰", rare: true }
    ]
  },
  {
    id: "audit_retention", topic: "server", kind: "choice", vars: ["MEMENTO_AUDIT_RETENTION_DAYS"],
    q: "감사 기록을 보관하는 기간", words: "감사 로그 audit 보관",
    options: [
      { set: { MEMENTO_AUDIT_RETENTION_DAYS: "90" }, label: "90일", effect: "90일이 지난 기록부터 지운다. 지운 기록은 되돌릴 수 없다.", phrase: "90일" },
      { set: { MEMENTO_AUDIT_RETENTION_DAYS: "400" }, label: "400일", effect: "1년 치 기록을 비교할 수 있다.", phrase: "400일" }
    ],
    custom: { name: "MEMENTO_AUDIT_RETENTION_DAYS", scale: 1, unit: "일", min: 1, max: 3650, phrase: "{n}일" }
  }
]);

/**
 * 첫 화면의 요약 문장. {질문}은 지금 값의 말로 바뀌고 누르면 그 질문으로 간다. {질문|이}처럼 적으면 앞말의
 * 받침에 맞는 조사를 붙인다.
 */
export const TOPIC_SUMMARIES = Object.freeze({
  access : { sub: "누가 들어와 어디까지 보나", say: "API 키가 있어야 접속한다. 키에 정한 workspace 밖을 읽으려 하면 {workspace_read}. 브라우저는 {browser_origins} 접속할 수 있고, 처음 보는 OAuth 앱은 {oauth_register}. 보안 수준은 {security_profile}이다." },
  memory : { sub: "무엇을 받고 무엇을 거르나", say: "본문이 300자를 넘으면 {too_long}. workspace를 정하지 않으면 {no_workspace}. 비밀번호나 개인정보가 있으면 {sensitive}. 의심스러운 쓰기는 {review_queue}." },
  search : { sub: "기억을 어떻게 찾나", say: "찾은 기억은 {rerank}. 지금 workspace에 없으면 {other_workspaces}. 저장할 때 예상 질문을 {synthetic_query}." },
  models : { sub: "어떤 모델을 쓰고 무엇이 나가나", say: "요약과 모순 판정은 {llm}, 하루 사용량은 {llm_budget}. 외부로 보내기 전에 {egress}. 검색용 벡터는 {embedding|으로} 만든다." },
  cleanup: { sub: "언제 지우고 얼마나 남기나", say: "오래 쓰지 않은 기억은 {retention}. 정리는 {consolidate_interval} 돌고, 휴지통에 넣은 기억은 {trash} 완전히 지운다." },
  limits : { sub: "얼마나 쓸 수 있나", say: "키 하나가 1분에 {rate_limit}까지 부를 수 있다. 새 키는 하루 {daily_limit}으로 시작하고, 쓰지 않는 세션은 {session_ttl} 끝난다." },
  server : { sub: "주소와 기록", say: "밖에서는 {public_url|으로} 접속한다. 로그는 {log_level} 남기고, 감사 기록은 {audit_retention} 동안 보관한다." }
});

