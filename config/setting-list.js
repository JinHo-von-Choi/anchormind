/**
 * 설정 대장
 *
 * 서버와 명령이 읽는 환경 변수를 빠짐없이 적는다. 관리자 화면의 이름과 설명, 저장 전 검사, 적용 시점이 여기서
 * 나온다. 코드가 읽는데 여기에 없는 변수가 있으면 npm run env-access -- --strict가 실패한다.
 *
 * 항목 만드는 함수
 *   sw    스위치. 형식과 기본값은 config/switches.js를 따르고, 여기에는 이름과 설명만 적는다
 *   pick  정해진 값 가운데 하나
 *   num   숫자(name, 이름, 설명, 기본값, { min, max, unit, float })
 *   str   그 밖의 형식(text, url, origins, cidrs 등. 형식별 검사는 lib/settings/validate.js)
 *
 * 속성
 *   say       값마다 화면에 보일 말
 *   words     이용자가 이 설정을 찾을 때 쓰는 말
 *   security  owner만 바꾸고 저장할 때 다시 인증한다. 접속과 권한 주제는 모두 해당한다
 *   confirm   관리자 화면 접속에 영향을 준다. 적용한 뒤 2분 안에 유지를 누르지 않으면 되돌린다
 *   sends     기억의 내용을 보내는 주소나 모델을 정한다
 *   fallback  기본값을 숫자 하나로 적을 수 없을 때의 설명
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

const sw   = (name, label, help, extra = {}) => ({ name, label, help, type: "switch", ...extra });
const pick = (name, label, help, def, say, extra = {}) =>
  ({ name, label, help, type: "enum", values: Object.keys(say), default: def, say, ...extra });
const num  = (name, label, help, def, { float = false, ...rest } = {}) =>
  ({ name, label, help, type: float ? "float" : "int", default: def, ...rest });
const str  = (name, label, help, type = "text", extra = {}) => ({ name, label, help, type, default: "", ...extra });

const GUARD = { off: "검사하지 않는다", warn: "경고만 남긴다", enforce: "거부한다" };
const ms    = (min, max) => ({ min, max, unit: "ms" });

export const TOPIC_SETTINGS = Object.freeze({
  /* 접속과 권한 */
  access: [
    sw("MEMENTO_WORKSPACE_READ_AUTHZ", "키의 허용 workspace 밖 읽기", "키에 허용 workspace를 정했을 때 그 밖의 기억을 읽으려는 요청을 어떻게 할지 정한다.", { say: GUARD, words: "격리 제한 권한 allowed" }),
    sw("MEMENTO_SECURITY_PROFILE", "보안 수준", "strict로 두면 따로 정하지 않은 보안 검사를 모두 거부로 바꾼다.", { say: { standard: "표준", strict: "엄격" }, words: "프로파일 strict" }),
    str("ALLOWED_ORIGINS", "접속을 허용할 웹 주소", "브라우저에서 MCP에 접속할 수 있는 주소 목록. 비우면 MEMENTO_CORS_MODE를 따른다.", "origins", { confirm: true, words: "CORS origin 출처 브라우저" }),
    str("ADMIN_ALLOWED_ORIGINS", "관리자 화면을 허용할 웹 주소", "관리자 화면을 열 수 있는 주소 목록. 비우면 주소로 막지 않는다.", "origins", { confirm: true, words: "콘솔 admin origin" }),
    sw("MEMENTO_CORS_MODE", "주소 목록이 없을 때 브라우저 요청", "ALLOWED_ORIGINS를 비워 두었을 때 다른 웹 주소에서 온 요청에 어떻게 답할지 정한다.", { say: { reflect: "모두 허용한다", observe: "모두 허용하고 기록한다", allowlist: "허용 목록만 받는다" }, confirm: true, words: "CORS" }),
    sw("MCP_STRICT_ORIGIN", "허용하지 않은 웹 주소 거부", "허용 목록에 없는 웹 주소에서 온 요청을 403으로 거부한다.", { confirm: true, words: "origin DNS rebinding 403" }),
    sw("MCP_ALLOW_AUTO_DCR_REGISTER", "처음 보는 OAuth 앱 자동 등록", "등록하지 않은 앱이 로그인 화면으로 오면 바로 등록한다.", { words: "DCR oauth 커넥터 연결" }),
    sw("MEMENTO_SESSION_CREDENTIAL_CHECK", "세션 요청의 인증 확인", "세션 id만 보내고 API 키나 토큰을 보내지 않은 요청을 어떻게 할지 정한다.", { say: GUARD, words: "세션 Authorization 401" }),
    sw("MEMENTO_SESSION_ID_POLICY", "형식이 틀린 세션 id", "주소창으로 받은 세션 id와 서버가 만들지 않은 세션 id를 어떻게 할지 정한다.", { say: GUARD }),
    sw("MEMENTO_RESERVED_AGENT_IDS", "서버 전용 agentId 사용", "이용자가 system, admin 같은 서버 전용 이름을 agentId로 보냈을 때의 처리.", { say: GUARD }),
    sw("MEMENTO_ALLOW_LEGACY_UNBOUND_AGENT_SCOPE", "에이전트가 정해지지 않은 키의 agentId", "에이전트를 지정하지 않은 옛 키가 agentId를 보내면 받아 준다."),
    sw("MEMENTO_ADMIN_USERS", "관리자 계정 로그인", "비밀번호와 TOTP로 로그인하는 관리자 계정을 쓴다. 끄면 마스터 키로만 로그인한다.", { confirm: true, words: "콘솔 로그인 계정" }),
    sw("MEMENTO_ADMIN_AUTH_BACKOFF", "관리자 로그인 실패 뒤 대기", "연속으로 5번 틀리면 다음 시도를 1초, 2초, 4초로 늦춘다.", { words: "무차별 비밀번호" }),
    sw("MEMENTO_OAUTH_REDIRECT_CHECK", "등록하지 않은 이동 주소", "OAuth 오류를 돌려보낼 주소가 앱에 등록되지 않았을 때의 처리.", { say: GUARD }),
    str("OAUTH_TRUSTED_ORIGINS", "믿을 수 있는 OAuth 앱 주소", "기본 목록에 더해 로그인 뒤 돌아갈 수 있게 할 웹 주소.", "origins", { words: "redirect 커넥터" }),
    str("OAUTH_ALLOWED_REDIRECT_URIS", "허용할 OAuth 이동 주소", "정확히 일치해야 하는 redirect_uri 목록.", "uris"),
    num("OAUTH_ACCESS_TOKEN_TTL_SECONDS", "OAuth 접근 토큰 유효 시간", "접근 토큰을 발급한 뒤 쓸 수 있는 시간.", null, { min: 1, float: true, unit: "초", fallback: "세션 유효 시간과 같다" }),
    num("MEMENTO_DCR_MAX_PER_HOUR", "OAuth 앱 등록 횟수", "한 시간에 새로 등록할 수 있는 앱 수. 0이면 제한하지 않는다.", 100, { min: 0, unit: "회" }),
    sw("MEMENTO_SSE_QUERY_KEY", "주소에 적은 마스터 키", "옛 SSE 연결이 주소 뒤에 붙인 accessKey를 받을지 정한다. 주소는 프록시 로그에 남는다.", { say: { allow: "받는다", deny: "받지 않는다" } }),
    sw("MEMENTO_FRAME_OPTIONS", "다른 사이트의 화면 안에 넣기", "다른 사이트가 이 서버의 화면을 iframe으로 넣지 못하게 한다.", { say: { deny: "막는다", off: "막지 않는다" }, words: "clickjacking iframe" }),
    sw("ENABLE_OPENAPI", "API 명세 주소 열기", "GET /openapi.json으로 도구 명세를 내보낸다."),
    str("DEFAULT_PERMISSIONS", "새 키의 기본 권한", "API 키를 만들 때 권한을 고르지 않으면 주는 권한.", "permissions", { default: "read,write" }),
    num("MEMENTO_KEY_ROTATION_GRACE_HOURS", "키 교체 뒤 옛 키를 쓸 수 있는 시간", "키를 교체한 뒤 옛 키가 계속 인증되는 시간. 0이면 바로 막는다.", 24, { min: 0, max: 720, unit: "시간" }),
    num("MEMENTO_KEY_LAST_USED_INTERVAL_SEC", "키의 마지막 사용 시각 기록 간격", "키마다 이 간격에 한 번만 마지막 사용 시각을 적는다.", 60, { min: 0, max: 86400, unit: "초" }),
    num("MEMENTO_SESSION_KEY_RECHECK_MS", "열린 세션의 키 확인 간격", "중지하거나 삭제한 키로 열린 세션을 이 간격 안에 닫는다.", 30000, ms(0, 3600000)),
    pick("MEMENTO_AUTH_STORE_UNAVAILABLE_STATUS", "키를 확인할 수 없을 때의 응답", "DB 장애로 키를 확인하지 못했을 때 돌려줄 응답 코드.", "401", { 401: "401 인증 실패", 503: "503 잠시 뒤 다시 시도" }),
    sw("MEMENTO_REDIS_SESSION_FAIL_CLOSED", "Redis에 세션을 저장하지 못하면", "켜면 요청을 실패로 처리하고, 끄면 메모리에 세션을 두고 계속한다."),
    str("MEMENTO_TRUSTED_PROXIES", "믿을 수 있는 프록시 주소", "앞단 프록시의 주소 대역. 여기에 있는 주소가 보낸 접속자 주소만 믿는다.", "cidrs", { confirm: true, words: "reverse proxy X-Forwarded-For nginx" }),
    num("TRUST_PROXY_HOPS", "프록시 단계 수", "믿을 수 있는 프록시 주소를 정하지 않았을 때 앞단 프록시가 몇 겹인지.", null, { min: 0, max: 10, unit: "단계", confirm: true, fallback: "정하지 않음" })
  ],

  /* 기억 저장 */
  memory: [
    sw("MEMENTO_CONTENT_OVERFLOW", "길이 제한을 넘은 본문", "본문이 300자(episode는 1,000자)를 넘으면 어떻게 할지 정한다.", { say: { reject: "저장하지 않고 고치는 법을 알려 준다", truncate: "앞부분만 잘라서 저장한다" }, words: "글자 수 잘림 300자 길이 truncated" }),
    sw("MEMENTO_MISSING_WORKSPACE", "workspace가 없는 저장", "요청에도 세션에도 키에도 workspace가 없을 때의 처리.", { say: { warn: "저장하고 경고한다", reject: "거부한다", allow: "그대로 저장한다" }, words: "전역 프로젝트" }),
    sw("MEMENTO_SENSITIVE_SCAN", "비밀번호나 개인정보가 든 본문", "본문에서 API 키, 비밀번호, 이메일, 주민등록번호 같은 값을 찾았을 때의 처리.", { say: { mask: "가리고 저장한다", reject: "저장하지 않는다", off: "기본 규칙만 적용한다" }, security: true, words: "마스킹 유출 REDACTED 개인정보" }),
    sw("MEMENTO_REVIEW_QUEUE", "의심스러운 쓰기의 검토 대기", "지시를 덮어쓰려는 문장처럼 의심스러운 쓰기를 승인할 때까지 검색에서 뺀다.", { security: true, words: "인젝션 승인 검토" }),
    sw("MEMENTO_WRITE_GATE", "저장 전 공통 검사", "모든 저장 경로가 비밀값, 길이, 출처 검사를 거친다.", { security: true }),
    sw("MEMENTO_PROVENANCE", "기억의 출처와 신뢰 등급", "기억마다 누가 만든 내용인지 적고, 신뢰 등급이 낮은 기억은 세션 시작 때 넣지 않는다.", { security: true }),
    sw("MEMENTO_DIRECTIVE_ORIGIN_GATE", "도구나 에이전트가 만든 행동 규칙", "이용자가 말하지 않은 선호와 절차를 세션 시작 때 규칙으로 넣을지 정한다.", { say: { off: "그대로 넣는다", warn: "넣고 기록한다", enforce: "넣지 않는다" }, security: true }),
    sw("MEMENTO_SESSION_WORKSPACE", "세션과 다른 workspace", "세션에서 정한 workspace와 다른 workspace를 쓴 요청의 처리.", { say: { warn: "받고 경고한다", reject: "거부한다", off: "세션 workspace를 쓰지 않는다" } }),
    str("MEMENTO_WORKSPACE_REJECT_PATTERNS", "프로젝트로 보지 않을 workspace", "홈 폴더와 임시 폴더에 더해 workspace로 받지 않을 이름. *는 한 단계, **는 모든 하위를 뜻한다.", "names"),
    sw("MEMENTO_WORKSPACE_GATE", "workspace 없는 저장을 키별 검사에 포함", "정책 규칙을 강제하는 키에서 workspace가 없는 저장을 막는다."),
    sw("MEMENTO_DEDUP_SCOPE", "같은 본문을 중복으로 보는 범위", "같은 본문을 다시 저장할 때 어디까지 같은 기억으로 볼지 정한다.", { say: { workspace: "같은 workspace 안에서만", key: "같은 키 전체에서" } }),
    sw("MEMENTO_REMEMBER_DUPLICATE_GUARD", "중복 저장 때 기존 기억 보호", "같은 본문이 이미 있으면 기존 기억을 고치지 않고 있다는 사실만 알린다."),
    sw("MEMENTO_REMEMBER_ATOMIC", "한도 확인과 저장을 한 번에", "저장 개수 한도 확인과 저장을 한 트랜잭션으로 묶는다."),
    sw("MEMENTO_TOOL_ARGS_VALIDATION", "도구 인자 검사", "도구 설명과 맞지 않는 인자를 보낸 요청의 처리.", { say: GUARD, words: "스키마 invalid argument" }),
    sw("MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN", "모르는 인자 받기", "도구 설명에 없는 인자를 잘못으로 보지 않는다."),
    sw("MEMENTO_INPUT_ERROR_FORMAT", "잘못된 입력을 알리는 형식", "고치는 법을 도구 결과로 돌려줄지 JSON-RPC 오류로 돌려줄지 정한다.", { say: { tool: "도구 결과로 알린다", protocol: "JSON-RPC 오류로 알린다" } }),
    sw("MEMENTO_EVENT_TIME_EXTRACT", "본문에서 날짜 뽑기", "본문에 적힌 날짜를 일이 일어난 시각으로 저장한다."),
    sw("MEMENTO_WM_PG_FALLBACK", "Redis가 없을 때 작업 기억", "Redis를 쓸 수 없으면 세션 안에서만 쓰는 기억을 DB에 저장한다."),
    num("MEMENTO_WM_FALLBACK_MAX_ROWS", "DB에 두는 작업 기억 수", "키마다 DB에 두는 작업 기억의 최대 개수. 넘으면 오래된 것부터 지운다.", 2000, { min: 1, unit: "건" }),
    sw("MEMENTO_FORGET_CASCADE", "삭제할 때 사본도 지우기", "기억을 지울 때 사례 기록에 남은 요약 사본도 함께 지운다."),
    sw("MEMENTO_ANCHOR_PERMISSION", "앵커 권한이 없는 키의 앵커 지정", "앵커는 세션마다 항상 들어가는 기억이다. 권한이 없거나 개수 한도에 이른 키가 앵커를 만들 때의 처리.", { say: { off: "그대로 앵커로 둔다", warn: "일반 기억으로 저장하고 경고한다", enforce: "거부한다" }, security: true }),
    num("MEMENTO_ANCHOR_LIMIT_PER_KEY", "키마다 둘 수 있는 앵커 수", "이 수에 이르면 새 앵커 지정을 받지 않는다.", 1000, { min: 1, unit: "건" }),
    sw("MEMENTO_ANCHOR_TOKEN_BUDGET_MODE", "앵커가 토큰 예산을 넘으면", "새 앵커 때문에 세션 시작 때 넣는 앵커의 토큰 예산을 넘을 때의 처리.", { say: { off: "확인하지 않는다", warn: "저장하고 경고한다", reject: "앵커로 지정하지 않는다" } }),
    num("BATCH_REMEMBER_MAX_TOTAL_CHARS", "한꺼번에 저장할 때 전체 글자 수", "batch_remember 한 번에 보낼 수 있는 본문의 글자 수 합계.", 200000, { min: 1, unit: "자" }),
    sw("MEMENTO_PROACTIVE_RECALL_MODE", "저장할 때 관련 기억 잇기", "새 기억을 저장하면 비슷한 기억과 자동으로 연결한다.", { say: { off: "잇지 않는다", auto: "workspace와 사례를 확인하고 잇는다", legacy: "키워드만 보고 잇는다" }, words: "링크 자동 연결" }),
    num("MEMENTO_PROACTIVE_KW_OVERLAP_MIN", "자동으로 이을 때 키워드 일치 비율", "키워드가 이 비율 이상 겹쳐야 잇는다.", 0.5, { min: 0, max: 1, float: true }),
    pick("MEMENTO_PROACTIVE_CASE_POLICY", "자동으로 이을 때 사례 조건", "사례 id(caseId)가 다른 기억을 이을지 정한다.", "strict-or-adjacent", { "both-required": "둘 다 같은 사례일 때만", "strict-or-adjacent": "같은 사례이거나 같은 세션일 때", loose: "한쪽에 사례가 없어도" }),
    num("MEMENTO_LINK_SUGGEST_MAX", "reflect의 연결 제안 수", "세션을 정리할 때 제안하는 연결의 최대 개수. 0이면 제한하지 않는다.", 3, { min: 0, max: 100, unit: "건" }),
    num("MEMENTO_LINK_SUGGEST_MIN_OVERLAP", "연결 제안의 키워드 일치 비율", "이 비율보다 적게 겹치면 제안하지 않는다.", 0.4, { min: 0, max: 1, float: true }),
    num("MEMENTO_LINK_SUGGEST_MIN_MARGIN", "연결 제안의 점수 차이", "1위와 2위 후보의 점수 차이가 이보다 작으면 제안하지 않는다. 0이면 보지 않는다.", 0, { min: 0, max: 1, float: true }),
    sw("MEMENTO_FEEDBACK_SAMPLING", "검색 평가 요청", "쓰기 응답에 직전 검색 결과를 평가해 달라는 안내를 가끔 붙인다."),
    sw("MEMENTO_SESSION_SEGMENT", "긴 세션 나누기", "오래 쉬었거나 오래 이어진 세션을 여러 구간으로 나눠 정리한다."),
    num("MEMENTO_SEGMENT_IDLE_MS", "세션 구간을 나누는 쉬는 시간", "이 시간 동안 쓰지 않다가 다시 쓰면 새 구간으로 본다.", 2700000, ms(1000, 604800000)),
    num("MEMENTO_SEGMENT_MAX_AGE_MS", "세션 구간의 최대 길이", "이 시간이 지나면 계속 쓰고 있어도 새 구간으로 나눈다.", 43200000, ms(1000, 2592000000)),
    num("MEMENTO_SEGMENT_MIN_ACTIVITY", "자동 정리에 필요한 활동 수", "구간 안의 저장과 도구 호출이 이 수보다 적으면 자동으로 정리하지 않는다.", 3, { min: 1, unit: "회" }),
    num("MCP_IDLE_REFLECT_HOURS", "쉬는 세션을 자동으로 정리하는 때", "이 시간 동안 쓰지 않은 세션을 자동으로 정리한다. 0이면 세션을 확인할 때마다 정리하므로, 정리를 줄이려면 큰 값을 적는다.", 24, { min: 0, float: true, unit: "시간" }),
    num("EPISODE_CONTINUITY_CACHE_TTL_MS", "사례 이어 붙이기 기억 시간", "직전 사건을 메모리에 두는 시간.", 5000, ms(0, 3600000)),
    num("EVALUATOR_MAX_QUEUE", "중요도 평가 대기 수", "평가를 기다리는 기억이 이 수를 넘으면 뒤로 미룬다.", 100, { min: 1, unit: "건" }),
    sw("MEMENTO_CASE_BACKPROP_ENABLED", "검증 결과를 근거의 중요도에 반영", "사례가 검증되면 근거가 된 기억의 중요도를 올리고, 실패하면 내린다.")
  ],

  /* 검색 */
  search: [
    sw("MEMENTO_RERANKER_ENABLED", "내용을 비교해 다시 정렬", "검색 결과를 서버에 내장된 모델로 한 번 더 정렬한다. CPU에서는 검색마다 0.4~0.6초가 더 걸린다.", { words: "리랭커 rerank 정확도 순위" }),
    pick("RERANKER_MODEL", "다시 정렬할 때 쓰는 내장 모델", "한국어를 쓰면 여러 언어용 모델을 고른다.", "minilm", { minilm: "영어 전용(80MB)", "multilingual-small": "여러 언어(270MB)", "bge-m3": "여러 언어, 느림(280MB)" }),
    str("RERANKER_URL", "외부 재정렬 서비스 주소", "정하면 내장 모델 대신 이 주소로 질문과 후보 본문을 보낸다.", "url", { security: true, sends: true }),
    num("RERANKER_TIMEOUT_MS", "외부 재정렬 대기 시간", "이 시간 안에 답이 없으면 원래 순서를 쓴다.", 5000, ms(1, 600000)),
    pick("RERANKER_EXTERNAL_FALLBACK", "외부 재정렬이 계속 실패하면", "연속으로 3번 실패했을 때의 처리.", "skip", { skip: "잠시 쉬고 원래 순서를 쓴다", inprocess: "내장 모델로 바꾼다" }),
    num("RERANKER_EXTERNAL_COOLDOWN_MS", "외부 재정렬을 쉬는 시간", "연속으로 실패한 뒤 다시 시도할 때까지의 시간.", 60000, ms(0, 86400000)),
    num("RERANKER_WINDOW", "다시 정렬할 후보 수", "위에서부터 이 수만큼 다시 정렬한다. 시간은 이 수에 비례한다.", 30, { min: 1, max: 100, unit: "건", fallback: "30건, 내장 multilingual-small은 10건" }),
    num("RERANKER_TOP_K", "다시 정렬해 앞에 놓는 수", "재정렬 점수로 앞에 놓는 결과 수.", 15, { min: 1, max: 100, unit: "건" }),
    num("RERANKER_MIN_SCORE", "재정렬 점수 하한", "재정렬 점수가 이보다 낮은 결과를 뺀다. 0이면 빼지 않는다.", 0, { min: 0, max: 1, float: true }),
    sw("MEMENTO_RECALL_OTHER_WORKSPACES", "못 찾으면 다른 workspace 찾기", "지금 workspace에서 근거를 찾지 못했을 때 읽을 수 있는 다른 workspace도 찾아본다.", { say: { auto: "찾아서 따로 보여 준다", off: "찾지 않는다" } }),
    sw("MEMENTO_SYNTHETIC_QUERY_ENABLED", "저장할 때 예상 질문 만들기", "기억을 저장할 때 LLM으로 예상 질문을 만들어 함께 색인한다. 기억마다 LLM을 한 번 부른다.", { words: "합성 질의 정확도" }),
    sw("MEMENTO_SYNTHETIC_QUERY_SEARCH", "예상 질문으로 찾기", "만들어 둔 예상 질문을 검색에 쓴다."),
    sw("MEMENTO_DERIVED_FRESHNESS_ENFORCE", "바뀐 본문의 옛 예상 질문 빼기", "본문을 고친 뒤 다시 만들지 않은 예상 질문은 검색에 쓰지 않는다."),
    num("MEMENTO_SYNTHETIC_QUERY_MIN_IMPORTANCE", "예상 질문을 만들 최소 중요도", "중요도가 이보다 낮은 기억은 예상 질문을 만들지 않는다.", 0.8, { min: 0, max: 1, float: true }),
    str("MEMENTO_SYNTHETIC_QUERY_TYPES", "예상 질문을 만들 기억 유형", "쉼표로 나눈 유형 목록.", "names", { default: "error,procedure,decision" }),
    num("MEMENTO_SYNTHETIC_QUERY_RPM", "예상 질문용 LLM 호출 수", "예상 질문을 만들 때 1분에 부르는 LLM 횟수의 상한.", 20, { min: 1, unit: "회" }),
    num("MEMENTO_SYNTHETIC_QUERY_BATCH", "예상 질문을 한 번에 만드는 수", "한 번에 처리하는 기억 수.", 5, { min: 1, max: 1000, unit: "건" }),
    num("MEMENTO_SYNTHETIC_QUERY_BACKFILL", "옛 기억의 예상 질문을 채우는 수", "예상 질문이 없는 옛 기억을 한 번에 처리하는 수.", 20, { min: 1, max: 1000, unit: "건" }),
    num("MEMENTO_SYNTHETIC_QUERY_INTERVAL_MS", "예상 질문 작업 간격", "처리할 기억이 있는지 확인하는 간격.", 5000, ms(100, 3600000)),
    num("MEMENTO_SYNTHETIC_QUERY_TIMEOUT_MS", "예상 질문 생성 대기 시간", "LLM이 이 시간 안에 답하지 않으면 다음에 다시 시도한다.", 20000, ms(1000, 600000)),
    num("MEMENTO_SYNTHETIC_QUERY_ADOPT", "예상 질문으로 더하는 결과 수", "예상 질문으로만 찾은 기억을 결과에 더하는 최대 수.", 5, { min: 1, max: 100, unit: "건" }),
    sw("MEMENTO_SEGMENT_EMBEDDING_ENABLED", "긴 본문을 나눠 색인", "400자를 넘는 본문을 여러 구간으로 나눠 구간마다 벡터를 만든다."),
    sw("MEMENTO_SEGMENT_SEARCH", "나눈 구간으로 찾기", "구간마다 만든 벡터를 검색에 쓴다. 긴 본문을 나눠 색인하기도 켜야 효과가 있다."),
    num("MEMENTO_SEGMENT_MIN_CHARS", "나눠 색인할 최소 길이", "본문이 이보다 길면 구간으로 나눈다.", 400, { min: 1, unit: "자" }),
    num("MEMENTO_SEGMENT_DECAY", "구간으로 찾은 결과의 점수 배율", "구간 벡터로 찾은 기억의 유사도에 곱하는 값.", 0.95, { min: 0, max: 1, float: true }),
    num("MEMENTO_SEGMENT_ADOPT", "구간으로 더하는 결과 수", "구간 벡터로만 찾은 기억을 결과에 더하는 최대 수.", 10, { min: 1, max: 100, unit: "건" }),
    num("MEMENTO_SEGMENT_SEARCH_TIMEOUT_MS", "구간 검색 대기 시간", "이 시간을 넘으면 구간 검색 결과 없이 답한다.", 1500, ms(1, 60000)),
    num("MEMENTO_SEGMENT_BATCH", "구간 색인을 한 번에 처리하는 수", "한 번에 처리하는 기억 수.", 10, { min: 1, max: 1000, unit: "건" }),
    num("MEMENTO_SEGMENT_CONCURRENCY", "구간 색인 동시 처리 수", "구간 벡터를 동시에 계산하는 수.", 4, { min: 1, max: 32, unit: "개" }),
    num("MEMENTO_SEGMENT_RPM", "구간 색인 1분 처리 수", "1분에 벡터를 만드는 구간 수의 상한.", 600, { min: 1, unit: "개" }),
    num("MEMENTO_SEGMENT_INTERVAL_MS", "구간 색인 작업 간격", "처리할 기억이 있는지 확인하는 간격.", 3000, ms(100, 3600000)),
    num("MEMENTO_SEGMENT_RECOVERY_MS", "빠진 구간을 다시 찾는 간격", "색인하지 못한 기억을 다시 찾는 간격.", 600000, ms(1000, 86400000)),
    sw("MEMENTO_LEXICAL_CHANNEL", "본문 낱말로 찾기", "본문에 나온 낱말이 맞는 기억도 검색 후보에 넣는다."),
    num("MEMENTO_LEXICAL_TIMEOUT_MS", "본문 낱말 검색 대기 시간", "이 시간을 넘으면 본문 낱말 검색을 빼고 답한다.", 120, ms(10, 10000)),
    sw("MEMENTO_KEYWORD_SEMANTIC_FALLBACK", "키워드 검색에 의미 검색 더하기", "키워드만 보낸 검색에서도 뜻이 비슷한 기억을 함께 찾는다."),
    num("MEMENTO_KEYWORD_FALLBACK_TIMEOUT_MS", "키워드에 더한 의미 검색 대기 시간", "이 시간을 넘으면 키워드 결과만 돌려준다.", 1500, ms(100, 60000)),
    sw("MEMENTO_QUERY_PROFILE_ENABLED", "질문 종류에 맞춘 검색", "정확한 이름을 찾는 질문인지 뜻을 찾는 질문인지 보고 검색 방식의 비중을 바꾼다."),
    pick("MEMENTO_SEMANTIC_THRESHOLD_MODE", "유사도 기준을 적용하는 순서", "가까운 기억을 고른 뒤 기준을 적용할지, 고르면서 적용할지 정한다.", "inner", { inner: "고르면서 적용한다", outer: "먼저 고르고 적용한다" }),
    num("MEMENTO_RECALL_MIN_SIM_FLOOR", "유사도 기준의 하한", "검색 기록으로 조절되는 유사도 기준이 이 값 아래로 내려가지 않게 한다.", null, { min: 0, max: 1, float: true, fallback: "정하지 않음" }),
    num("MEMENTO_RECALL_MIN_SIM_CEIL", "유사도 기준의 상한", "검색 기록으로 조절되는 유사도 기준이 이 값 위로 올라가지 않게 한다.", null, { min: 0, max: 1, float: true, fallback: "정하지 않음" }),
    sw("MEMENTO_WORKSPACE_DECAY", "다른 workspace의 순위 낮추기", "지금 workspace가 아닌 기억과 공통 기억의 순위를 낮춘다."),
    num("MEMENTO_WORKSPACE_DECAY_PENALTY", "다른 workspace의 점수 배율", "지금 workspace가 아닌 기억의 점수에 곱하는 값.", 0.7, { min: 0, max: 1, float: true }),
    sw("ENABLE_SPREADING_ACTIVATION", "연결된 기억까지 넓혀 찾기", "지금 대화 내용과 이어진 기억을 링크를 따라 함께 찾는다."),
    sw("MEMENTO_DIGEST", "주제별 요약 함께 보여 주기", "개수, 기간, 지금 상태를 묻는 질문에 정리 작업이 만든 요약을 싣는다."),
    sw("MEMENTO_LESSON_INDEX", "세션 시작 때 교훈 목록", "같은 workspace에서 얻은 교훈의 제목을 세션 시작 때 보여 준다.", { say: { off: "보여 주지 않는다", on: "보여 준다", ab: "세션 절반에만 보여 준다" } }),
    num("MEMENTO_LESSON_INDEX_LIMIT", "보여 줄 교훈 수", "세션 시작 때 보여 주는 교훈의 최대 수.", 8, { min: 1, max: 30, unit: "건" }),
    num("MEMENTO_CONTEXT_ANCHOR_LIMIT", "세션 시작 때 넣는 앵커 수", "세션을 시작할 때 항상 넣는 기억의 최대 수.", 20, { min: 1, max: 30, unit: "건", words: "context 앵커" }),
    num("MEMENTO_CONTEXT_WORKSPACE_ANCHOR_RESERVE", "지금 workspace 앵커에 남겨 두는 자리", "세션 시작 때 넣는 앵커 가운데 지금 workspace의 앵커가 먼저 쓰는 자리 수.", null, { min: 0, max: 30, unit: "건", fallback: "앵커 수의 절반, 최대 10건" }),
    num("MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET", "세션 시작 때 앵커가 쓰는 토큰", "앵커 본문의 토큰 합계를 이 수에 맞춘다.", 1000, { min: 0, unit: "토큰" }),
    sw("MEMENTO_CONTEXT_ANNOTATE", "세션 시작 기억에 날짜 붙이기", "세션 시작 때 넣는 기억마다 저장한 날과 확인 상태를 적는다."),
    num("MEMENTO_CONTEXT_SHADOW_RATE", "선택 방식 비교 비율", "세션 시작 요청 가운데 다른 선택 방식과의 차이를 지표로 남기는 비율. 결과는 바뀌지 않는다.", 0.1, { min: 0, max: 1, float: true }),
    sw("MEMENTO_USE_SIGNAL", "실제로 쓴 기억을 우선", "에이전트가 실제로 썼다고 알린 기억을 세션 시작 때 먼저 넣는다.", { say: { off: "기록하지 않는다", shadow: "기록만 한다", on: "순서에 반영한다" } }),
    sw("ENABLE_RECONSOLIDATION", "평가에 따라 링크 강도 바꾸기", "검색 평가와 모순 판정에 따라 기억 사이 링크의 강도를 바꾼다."),
    pick("MEMENTO_MORPHEME_TOKENIZER", "낱말을 나누는 방법", "본문과 질문을 낱말로 나눌 때 쓰는 방법.", "local", { local: "서버에 내장된 분석기", llm: "LLM" }, { security: true }),
    sw("MEMENTO_ENABLE_KUROMOJI", "일본어 분석기", "일본어 낱말을 나누는 분석기를 쓴다. 끄면 메모리를 약 269MB 덜 쓴다."),
    sw("MEMENTO_GARU_BACKEND", "한국어 분석기 실행 방식", "native 모듈을 쓸 수 없으면 wasm으로 돌아간다.", { say: { wasm: "WebAssembly", native: "네이티브 모듈" } }),
    sw("MEMENTO_VECTOR_FORCE_INDEX", "벡터 색인을 반드시 쓰기", "DB가 전체 행을 훑지 않고 벡터 색인을 쓰게 한다."),
    num("MEMENTO_VECTOR_PREWARM_MINUTES", "벡터 색인을 메모리에 올리는 간격", "첫 검색이 느려지지 않게 색인을 DB 메모리에 다시 올린다. 0이면 올리지 않는다.", 10, { min: 0, max: 1440, unit: "분" }),
    str("MEMENTO_QUALITY_EXCLUDE_KEY_IDS", "검색 품질 집계에서 뺄 키", "부하 시험 같은 키의 검색을 품질 집계에서 뺀다. 검색 동작은 바뀌지 않는다.", "names")
  ],

  /* AI 모델과 외부 전송 */
  models: [
    str("LLM_PRIMARY", "요약과 모순 판정에 쓰는 모델", "먼저 부르는 LLM 제공자.", "provider", { default: "gemini-cli", security: true, sends: true, words: "LLM 제공자 provider gemini codex" }),
    num("LLM_PROVIDER_TIMEOUT_MS", "LLM 한 번의 대기 시간", "제공자 하나를 이 시간까지 기다린 뒤 다음 제공자로 넘어간다.", null, { ...ms(1000, 1800000), fallback: "작업마다 정한 시간" }),
    num("LLM_CHAIN_TIMEOUT_MS", "LLM 전체 대기 시간", "예비 모델까지 모두 합쳐 기다리는 시간. 0이면 제한하지 않는다.", 0, ms(0, 3600000)),
    num("LLM_TOKEN_BUDGET_INPUT", "LLM 입력 토큰 한도", "정한 기간 동안 LLM에 보낼 수 있는 토큰 수.", null, { min: 0, unit: "토큰", fallback: "제한하지 않음", words: "비용 사용량 요금" }),
    num("LLM_TOKEN_BUDGET_OUTPUT", "LLM 출력 토큰 한도", "정한 기간 동안 LLM에서 받을 수 있는 토큰 수.", null, { min: 0, unit: "토큰", fallback: "제한하지 않음", words: "비용 사용량 요금" }),
    num("LLM_TOKEN_BUDGET_WINDOW_SEC", "LLM 토큰 한도를 다시 세는 기간", "이 시간이 지나면 쓴 토큰을 0부터 다시 센다.", 86400, { min: 1, unit: "초" }),
    sw("LLM_CONCURRENCY_ENABLED", "LLM 동시 호출 제한", "제공자마다 동시에 부르는 수를 제한한다."),
    str("LLM_CONCURRENCY", "제공자별 동시 호출 수", "제공자 이름과 수를 적은 JSON. 예: {\"gemini-cli\": 2}", "json"),
    num("LLM_CONCURRENCY_WAIT_MS", "LLM 차례를 기다리는 시간", "이 시간 안에 차례가 오지 않으면 다음 제공자로 넘어간다.", 30000, ms(0, 600000)),
    num("LLM_CB_FAILURE_THRESHOLD", "LLM을 쉬게 하는 실패 횟수", "정한 시간 안에 이만큼 실패하면 그 제공자를 잠시 쓰지 않는다.", 5, { min: 1, unit: "회" }),
    num("LLM_CB_FAILURE_WINDOW_MS", "LLM 실패를 세는 시간", "이 시간 안의 실패만 센다.", 60000, ms(1, 86400000)),
    num("LLM_CB_OPEN_DURATION_MS", "실패한 LLM을 쉬게 하는 시간", "이 시간이 지나면 다시 부른다.", 60000, ms(0, 86400000)),
    num("LLM_CB_AUTH_OPEN_MS", "인증에 실패한 LLM을 쉬게 하는 시간", "키가 틀렸거나 잔액이 없는 제공자를 쓰지 않는 시간. 0이면 일반 실패와 같이 센다.", 3600000, ms(0, 604800000)),
    str("MEMENTO_SPLIT_LLM_PRIMARY", "긴 기억을 나눌 때 쓰는 모델", "비우면 요약에 쓰는 모델을 그대로 쓴다.", "provider", { security: true, sends: true }),
    sw("MEMENTO_EGRESS_POLICY", "외부로 보내기 전에 가리기", "외부 모델로 보내기 전에 비밀값을 가리고, 키마다 정한 외부 전송 정책을 지킨다.", { security: true, words: "외부 전송 마스킹 유출" }),
    sw("MEMENTO_EGRESS_UNKNOWN_KEY", "어느 키의 기억인지 모를 때", "키를 알 수 없는 작업의 내용을 외부 모델로 보낼지 정한다.", { say: { configured: "정해 둔 모델로 보낸다", local_only: "로컬 모델에만 보낸다" }, security: true }),
    str("MEMENTO_EGRESS_LOCAL_HOSTS", "로컬로 볼 서버 이름", "이 이름의 서버로 보내는 것은 외부 전송으로 보지 않는다. 포트는 적지 않는다.", "names", { security: true }),
    str("EMBEDDING_BASE_URL", "임베딩 서비스 주소", "검색용 벡터를 만드는 서비스의 주소. 저장하는 본문과 검색어가 이 주소로 간다.", "url", { security: true, sends: true, fallback: "제공자의 기본 주소" }),
    str("CF_ACCOUNT_ID", "Cloudflare 계정 ID", "Cloudflare로 벡터를 만들 때 필요하다.", "text", { security: true }),
    str("CLOUDFLARE_ACCOUNT_ID", "Cloudflare 계정 ID(다른 이름)", "CF_ACCOUNT_ID가 없을 때 쓴다.", "text", { security: true }),
    num("EMBEDDING_TIMEOUT_MS", "임베딩 한 번의 대기 시간", "이 시간을 넘으면 그 요청을 포기한다.", 8000, ms(1, 600000)),
    num("EMBEDDING_MAX_RETRIES", "임베딩 다시 시도 횟수", "실패한 임베딩 요청을 다시 보내는 횟수.", 0, { min: 0, max: 10, unit: "회" }),
    num("EMBEDDING_CONCURRENCY", "임베딩 동시 호출 수", "검색과 색인이 함께 쓰는 동시 호출 수.", 6, { min: 1, max: 1000, unit: "개" }),
    num("EMBEDDING_SEM_WAIT_MS", "임베딩 차례를 기다리는 시간", "이 시간 안에 차례가 오지 않으면 그 요청을 포기한다.", 3000, ms(0, 600000)),
    num("MEMENTO_EMBEDDING_MEMORY_CACHE_SIZE", "메모리에 두는 질의 벡터 수", "같은 질의를 되풀이할 때 벡터를 다시 만들지 않는다. 1024차원 벡터 하나가 약 4KB이고 0이면 끈다.", 512, { min: 0, max: 100000, unit: "개" }),
    num("MEMENTO_EMBEDDING_WORKER_BATCH", "벡터를 한 번에 만드는 수", "저장한 기억의 벡터를 한 번에 만드는 수.", 32, { min: 1, max: 200, unit: "건" }),
    num("MEMENTO_EMBEDDING_WORKER_INTERVAL_MS", "벡터 작업 간격", "벡터를 만들 기억이 있는지 확인하는 간격.", 5000, ms(100, 600000)),
    pick("MEMENTO_EMBEDDING_WORKER_IDLE_ONLY_DELAY", "일이 남아 있으면 쉬지 않기", "벡터를 만들 기억이 남아 있으면 간격을 기다리지 않고 이어서 처리한다.", "true", { true: "켜짐", false: "꺼짐" }),
    str("NLI_SERVICE_URL", "외부 모순 판정 서비스 주소", "정하면 두 기억이 서로 어긋나는지 이 서비스에 묻는다. 비우면 내장 모델을 쓴다.", "url", { security: true, sends: true }),
    num("NLI_TIMEOUT_MS", "모순 판정 대기 시간", "이 시간을 넘으면 그 판정을 건너뛴다.", 5000, ms(1, 600000)),
    sw("MEMENTO_MODEL_WORKER", "내장 모델을 따로 돌리기", "내장 모델을 별도 스레드에서 돌려 다른 요청이 밀리지 않게 한다."),
    num("MEMENTO_MODEL_THREADS", "내장 모델이 쓰는 스레드 수", "내장 모델 하나가 쓰는 CPU 스레드 수.", 4, { min: 1, max: 256, unit: "개" }),
    sw("MEMENTO_TOKEN_COUNTER", "토큰 수 계산 방식", "native 모듈을 쓸 수 없으면 js로 돌아간다.", { say: { js: "자바스크립트", native: "네이티브 모듈" } }),
    sw("MEMENTO_SYMBOLIC_ENABLED", "규칙 기반 검사", "기억에서 주장을 뽑아 규칙으로 검사하는 기능 전체를 켠다. 아래 규칙 항목은 이 값을 켜야 동작한다.", { words: "symbolic 규칙" }),
    sw("MEMENTO_SYMBOLIC_SHADOW", "검색 시간 따로 기록하기", "검색에 걸린 시간을 지표 memento_symbolic_op_latency_ms의 shadow_recall로 기록한다. 다른 규칙 검사는 그대로 적용된다."),
    sw("MEMENTO_SYMBOLIC_CLAIM_EXTRACTION", "저장할 때 주장 뽑기", "저장한 본문에서 규칙 검사에 쓸 주장을 뽑는다."),
    sw("MEMENTO_SYMBOLIC_EXPLAIN", "검색 결과에 이유 붙이기", "검색 결과마다 왜 나왔는지 설명을 붙인다."),
    sw("MEMENTO_SYMBOLIC_LINK_CHECK", "링크 검사", "기억 사이 링크가 규칙에 맞는지 검사한다."),
    sw("MEMENTO_SYMBOLIC_POLARITY_CONFLICT", "긍정과 부정이 부딪히는지 검사", "같은 대상에 반대되는 내용이 있으면 경고를 남긴다."),
    sw("MEMENTO_SYMBOLIC_POLICY_RULES", "저장 규칙 검사", "근거가 없는 결정처럼 규칙에 어긋난 저장에 경고를 붙인다."),
    sw("MEMENTO_SYMBOLIC_CBR_FILTER", "사례 검색에 규칙 적용", "비슷한 사례를 찾을 때 규칙에 맞지 않는 사례를 뺀다."),
    sw("MEMENTO_SYMBOLIC_PROACTIVE_GATE", "자동 연결에 규칙 적용", "내용이 반대인 기억은 자동으로 잇지 않는다."),
    str("MEMENTO_SYMBOLIC_RULE_VERSION", "규칙 버전 이름", "뽑은 주장에 함께 적는 규칙의 버전.", "text", { default: "v1" })
  ],

  /* 정리와 보존 */
  cleanup: [
    sw("MEMENTO_RETENTION_MODE", "오래 쓰지 않은 기억의 자동 정리", "정리 작업이 쓰지 않는 기억을 스스로 지우거나 닫을지 정한다.", { say: { auto: "자동으로 정리한다", manual: "자동으로 지우지 않는다" }, words: "삭제 자동 삭제 보존 지워짐 사라짐" }),
    str("MEMENTO_RETENTION_AUTO_AFTER", "자동 정리를 시작하는 때", "이 시각 전에는 자동 정리를 하지 않는다. 비우면 바로 한다.", "time"),
    sw("MEMENTO_RETENTION_PROTECT_PART_OF", "묶음에 든 기억 보호", "아직 쓰고 있는 묶음에 든 기억은 자동 정리에서 뺀다."),
    num("CONSOLIDATE_INTERVAL_MS", "정리하는 간격", "중복 합치기, 요약, 만료 삭제를 하는 간격.", 28800000, { ...ms(60000, 604800000), words: "consolidate 주기" }),
    pick("MEMENTO_CONSOLIDATE_GATE_MODE", "정리할 일이 있을 때만 정리하기", "새 기억, 새 링크, 해결하지 않은 사례가 쌓였는지 보고 정리할지 정한다.", "any", { off: "항상 정리한다", any: "하나라도 쌓이면 정리한다", all: "모두 쌓여야 정리한다" }),
    num("MEMENTO_TRASH_RETENTION_DAYS", "휴지통 보관 기간", "휴지통에 넣은 기억을 이 기간이 지나면 완전히 지운다. 바꾼 값은 그 뒤에 넣는 기억부터 적용된다.", 30, { min: 1, max: 3650, unit: "일", words: "휴지통 복구" }),
    sw("MEMENTO_GC_THROUGHPUT", "만료된 기억을 한도까지 지우기", "끄면 정리할 때마다 50건만 지운다."),
    num("MEMENTO_GC_MAX_DELETE_PER_CYCLE", "정리 한 번에 지우는 수", "정리 한 번에 지우는 만료 기억의 최대 수.", 4000, { min: 100, max: 100000, unit: "건" }),
    num("MEMENTO_GC_TIME_BUDGET_MS", "만료 삭제에 쓰는 시간", "정리 한 번에서 만료된 기억을 지우는 데 쓰는 시간.", 60000, ms(1000, 600000)),
    sw("MEMENTO_CONSOLIDATE_SPLIT_LONG", "긴 기억 나누기", "300자를 넘는 기억을 LLM으로 여러 기억으로 나눈다."),
    sw("MEMENTO_CONSOLIDATE_DETECT_CONTRADICT", "서로 어긋나는 기억 찾기", "정리할 때 내용이 반대인 기억을 찾아 표시한다.", { words: "모순" }),
    sw("MEMENTO_CONSOLIDATE_COMPRESS_OLD", "오래된 기억 합치기", "오래 쓰지 않은 비슷한 기억을 LLM으로 하나로 줄인다."),
    num("COMPRESS_AGE_DAYS", "오래된 기억으로 보는 기간", "이 기간 동안 쓰지 않은 기억만 합친다.", 30, { min: 1, max: 3650, unit: "일" }),
    num("COMPRESS_MIN_GROUP", "합칠 때 필요한 기억 수", "비슷한 기억이 이 수보다 적으면 합치지 않는다.", 3, { min: 2, max: 1000, unit: "건" }),
    sw("MEMENTO_SPLIT_RETRY_BACKOFF", "나누지 못한 기억은 천천히 다시 시도", "거듭 실패한 기억을 뒤로 미루고 새 기억을 먼저 나눈다."),
    sw("MEMENTO_SPLIT_SUBJECT_GATE", "주어가 빠진 조각 버리기", "나눈 조각에 원문의 주어가 없으면 저장하지 않는다."),
    sw("MEMENTO_SPLIT_MODALITY_GATE", "뜻이 바뀐 조각 버리기", "나눈 조각에 원문에 없던 예정, 추측, 의무 표현이 생기면 저장하지 않는다."),
    num("DEDUP_BATCH_SIZE", "중복을 한 번에 비교하는 수", "뜻이 같은 기억을 찾을 때 한 번에 비교하는 수.", 100, { min: 1, max: 10000, unit: "건" }),
    num("DEDUP_MIN_FRAGMENTS", "중복 검사에 필요한 기억 수", "한 주제의 기억이 이 수보다 적으면 중복 검사를 건너뛴다.", 5, { min: 2, max: 10000, unit: "건" }),
    num("DEDUP_TIME_BUDGET_MS", "중복 검사에 쓰는 시간", "정리 한 번에서 중복 검사에 쓰는 시간. 넘으면 남은 주제는 다음에 본다.", 1200000, ms(60000, 86400000)),
    sw("MEMENTO_DEDUP_SKIP_UNCHANGED", "바뀌지 않은 묶음 건너뛰기", "지난번에 검사했고 그 뒤로 그대로인 묶음은 다시 비교하지 않는다."),
    sw("MEMENTO_AUTO_PROMOTE_ANCHORS", "자주 쓰는 기억을 앵커로 올리기", "자주 쓰고 중요한 기억을 세션마다 항상 넣는 앵커로 올린다."),
    sw("MEMENTO_EMA_DECAY", "쓰지 않은 기억의 활성도 내리기", "30일 넘게 쓰지 않은 기억의 활성도를 절반으로, 60일이 넘으면 0으로 내린다."),
    num("MEMENTO_DECAY_MIN_DELTA", "중요도를 다시 적는 최소 변화", "중요도 변화가 이보다 작으면 DB에 다시 쓰지 않는다.", 0.01, { min: 0, max: 1, float: true }),
    num("MEMENTO_UTILITY_MIN_DELTA", "활용 점수를 다시 적는 최소 변화", "활용 점수 변화가 이보다 작으면 DB에 다시 쓰지 않는다.", 0.01, { min: 0, max: 1, float: true }),
    num("MEMENTO_SCORE_UPDATE_BATCH", "점수를 한 번에 고치는 수", "중요도와 활용 점수를 한 번에 고치는 기억 수. 0이면 나누지 않는다.", 200, { min: 0, max: 10000, unit: "건" }),
    sw("MEMENTO_SESSION_LESSONS", "지난 세션에서 교훈 뽑기", "정리할 때 최근 사례 기록을 LLM에 보내 교훈을 제안받는다. 제안은 검토 대기에 들어간다."),
    num("MEMENTO_OUTBOX_RETENTION_DAYS", "처리한 작업 기록 보관 기간", "끝난 배경 작업의 기록을 이 기간이 지나면 지운다.", 7, { min: 1, max: 3650, unit: "일" }),
    num("MEMENTO_OUTBOX_UNHANDLED_DAYS", "처리하지 못한 작업을 포기하는 때", "처리할 서버가 없는 배경 작업을 이 기간이 지나면 실패로 옮긴다.", 7, { min: 1, max: 3650, unit: "일" })
  ],

  /* 사용량 한도 */
  limits: [
    num("RATE_LIMIT_PER_KEY", "키 하나가 1분에 부를 수 있는 횟수", "넘은 요청에는 429로 답한다.", 100, { min: 1, unit: "회", words: "429 too many requests 막힘 한도 rate limit" }),
    num("RATE_LIMIT_WINDOW_MS", "호출 횟수를 세는 시간", "이 시간마다 호출 횟수를 다시 센다.", 60000, ms(1000, 3600000)),
    num("RATE_LIMIT_PER_IP", "인증하지 않은 주소의 요청 수", "키 없이 들어온 요청을 주소마다 이 수까지 받는다.", 30, { min: 1, unit: "회", confirm: true, words: "429" }),
    num("MEMENTO_ROTATE_RATE_LIMIT_PER_MIN", "세션 교체 횟수", "주소 하나가 1분에 세션 id를 새로 받을 수 있는 횟수.", 5, { min: 1, unit: "회" }),
    num("DEFAULT_DAILY_LIMIT", "새 키의 하루 호출 한도", "키를 만들 때 한도를 정하지 않으면 주는 값. 이미 있는 키는 바뀌지 않는다.", 10000, { min: 1, unit: "회" }),
    num("DEFAULT_FRAGMENT_LIMIT", "새 키의 저장 개수 한도", "키를 만들 때 정하지 않으면 주는 저장 개수. 이미 있는 키는 바뀌지 않는다.", null, { min: 1, unit: "건", fallback: "제한하지 않음" }),
    num("MEMENTO_QUOTA_WARN_RATIO", "저장 한도가 가까울 때 알리는 비율", "남은 저장 개수가 한도의 이 비율 아래로 내려가면 응답에 알린다.", 0.1, { min: 0, max: 1, float: true }),
    num("QUOTA_NEAR_LIMIT_MARGIN", "저장 한도를 정확히 세기 시작하는 때", "남은 개수가 이 수 아래면 잠금을 걸고 정확히 센다.", 10, { min: 0, unit: "건" }),
    num("SESSION_TTL_MINUTES", "쓰지 않는 세션을 끝내는 때", "마지막으로 쓴 뒤 이 시간이 지나면 세션을 끝낸다.", 43200, { min: 1, max: 525600, unit: "분", words: "세션 만료 로그아웃 Session not found" }),
    num("CACHE_SESSION_TTL", "Redis에 세션을 두는 시간", "세션을 Redis에 두는 시간.", null, { min: 0, unit: "초", fallback: "세션 유효 시간과 같다" }),
    num("DB_MAX_CONNECTIONS", "DB 연결 수", "서버가 동시에 여는 DB 연결의 최대 수.", 20, { min: 2, max: 1000, unit: "개" }),
    num("DB_MIN_CONNECTIONS", "남겨 두는 DB 연결 수", "쓰지 않을 때도 열어 두는 연결 수.", 2, { min: 0, max: 999, unit: "개" }),
    num("DB_BACKGROUND_MAX_CONNECTIONS", "배경 작업이 쓰는 DB 연결 수", "정리와 색인 작업이 동시에 쓰는 연결의 최대 수.", null, { min: 1, max: 1000, unit: "개", fallback: "DB 연결 수의 40%" }),
    num("DB_BACKGROUND_WAIT_MAX_MS", "배경 작업이 DB를 기다리는 시간", "이 시간 안에 연결을 얻지 못하면 다음 차례에 다시 한다.", 120000, ms(1, 3600000)),
    num("DB_CONN_TIMEOUT_MS", "DB 연결 대기 시간", "새 DB 연결을 기다리는 시간. 0이면 계속 기다린다.", 10000, ms(0, 600000)),
    num("DB_IDLE_TIMEOUT_MS", "쓰지 않는 DB 연결을 닫는 때", "이 시간 동안 쓰지 않은 연결을 닫는다.", 30000, ms(0, 86400000)),
    num("DB_STATEMENT_TIMEOUT_MS", "DB 질의 시간 한도", "이용자 요청의 질의 하나가 이 시간을 넘으면 멈춘다. 0이면 제한하지 않는다.", 30000, ms(0, 3600000)),
    num("MEMENTO_DB_LOCK_RETRY_MAX", "DB 잠금 충돌 때 다시 시도하는 횟수", "저장이 서로 부딪혀 실패하면 처음부터 다시 하는 횟수.", 3, { min: 0, max: 10, unit: "회" })
  ],

  /* 서버와 로그 */
  server: [
    str("MEMENTO_PUBLIC_URL", "밖에서 접속하는 주소", "이용자가 접속하는 https 주소. OAuth 로그인 안내에 쓴다.", "origins", { security: true, confirm: true, words: "도메인 공개 주소 public url oauth" }),
    pick("LOG_LEVEL", "로그 자세한 정도", "아래로 갈수록 더 많이 남긴다.", "", { error: "오류만", warn: "경고까지", info: "주요 동작까지", http: "요청까지", verbose: "자세히", debug: "개발용으로 모두" }, { fallback: "주요 동작까지, 개발 환경은 개발용으로 모두", words: "로그 log" }),
    num("MEMENTO_AUDIT_RETENTION_DAYS", "감사 기록 보관 기간", "누가 무엇을 바꿨는지 적은 기록을 이 기간이 지나면 지운다.", 400, { min: 1, max: 3650, unit: "일", security: true, words: "감사 로그 audit" }),
    sw("MEMENTO_LOG_STDERR", "로그를 표준 오류로 보내기", "콘솔에 나오는 로그를 모두 표준 오류로 보낸다."),
    sw("MEMENTO_AUDIT_DB", "감사 기록을 DB에 남기기", "누가 무엇을 바꿨는지 파일과 함께 DB에도 남긴다.", { security: true }),
    sw("MEMENTO_CONFIG_STRICT", "설정이 틀리면 기동 멈추기", "값이 잘못된 설정이 하나라도 있으면 서버를 시작하지 않는다."),
    sw("CACHE_ENABLED", "Redis에 결과 저장", "질의 결과를 Redis에 두고 다시 쓴다. 정하지 않으면 Redis를 쓸 때 켜진다."),
    sw("MEMENTO_OUTBOX", "배경 작업 대기열", "저장과 함께 배경 작업을 DB 대기열에 넣고 처리한다."),
    sw("MEMENTO_OUTBOX_WORKER", "이 서버에서 배경 작업 처리", "대기열의 배경 작업을 이 서버가 처리한다."),
    num("MEMENTO_OUTBOX_MAX_ATTEMPTS", "배경 작업 다시 시도 횟수", "이 횟수만큼 실패하면 실패로 옮긴다.", 12, { min: 1, max: 100, unit: "회" }),
    sw("MEMENTO_HOOK_ENDPOINTS", "에이전트 훅 주소", "Claude Code 같은 도구가 세션 시작과 끝에 부르는 주소를 연다."),
    sw("MEMENTO_METRICS_DEFAULT", "프로세스 지표 수집", "CPU와 메모리 같은 기본 지표를 모은다."),
    num("MEMENTO_ADMIN_STATS_CACHE_MS", "관리자 화면 집계를 다시 쓰는 시간", "개요 화면의 DB 집계를 이 시간 동안 다시 쓴다. 0이면 볼 때마다 다시 센다.", 60000, ms(0, 3600000)),
    sw("MEMENTO_ADMIN_METRICS_SAMPLING", "관리자 화면의 지표 기록", "관리자 화면의 그래프에 쓰는 지표를 주기적으로 기록한다."),
    sw("UPDATE_CHECK_DISABLED", "새 버전 확인 끄기", "새 버전이 나왔는지 확인하지 않는다."),
    num("UPDATE_CHECK_INTERVAL_HOURS", "새 버전을 확인하는 간격", "새 버전이 나왔는지 확인하는 간격.", 24, { min: 1, float: true, unit: "시간" }),
    num("MEMENTO_HEALTH_READY_DB_TIMEOUT_MS", "상태 확인 때 DB 대기 시간", "/health/ready가 DB의 답을 기다리는 시간.", 2000, ms(100, 4500)),
    num("MEMENTO_SHUTDOWN_DEADLINE_MS", "종료할 때 기다리는 시간", "하던 일을 마칠 때까지 기다리는 시간. 0이면 끝날 때까지 기다린다.", 60000, ms(0, 3600000)),
    num("REQUEST_TIMEOUT_MS", "요청을 받는 시간 한도", "요청 하나를 다 받을 때까지의 시간. 0이면 제한하지 않는다.", 60000, ms(0, 3600000)),
    num("HEADERS_TIMEOUT_MS", "요청 헤더를 받는 시간 한도", "연결 유지 시간보다 길게 둔다.", 76000, ms(1000, 3600000)),
    num("KEEP_ALIVE_TIMEOUT_MS", "연결 유지 시간", "다음 요청을 기다리며 연결을 열어 두는 시간. 앞단 프록시의 설정과 맞춘다.", 75000, ms(0, 3600000)),
    num("SSE_HEARTBEAT_INTERVAL_MS", "연결 확인 신호 간격", "열린 연결이 살아 있는지 확인하는 신호를 보내는 간격.", 25000, ms(1000, 3600000)),
    num("SSE_MAX_HEARTBEAT_FAILURES", "연결을 끊는 신호 실패 횟수", "연결 확인 신호가 이 횟수만큼 연속으로 실패하면 세션을 끝낸다.", 10, { min: 1, max: 1000, unit: "회" }),
    num("COMPRESSION_LEVEL", "응답 압축 정도", "0은 압축하지 않고 9는 가장 많이 줄인다.", 6, { min: 0, max: 9 }),
    num("MIN_COMPRESS_SIZE", "압축할 최소 크기", "응답이 이보다 작으면 압축하지 않는다.", 1024, { min: 0, unit: "바이트" }),
    num("MEMENTO_REFLECT_SLOW_LOG_MS", "느린 reflect를 기록하는 기준", "세션 정리가 이 시간보다 오래 걸리면 단계별 시간을 로그에 남긴다.", 5000, ms(0, 600000))
  ]
});

/** 입력만 하고 저장한 값은 볼 수 없는 외부 서비스 비밀값 */
export const SECRET_SETTINGS = Object.freeze([
  ["models", "LLM_FALLBACKS", "예비 LLM 목록", "먼저 부르는 LLM이 답하지 않으면 차례로 부르는 모델 목록.", "providers"],
  ["models", "MEMENTO_SPLIT_LLM_FALLBACKS", "긴 기억을 나눌 때 쓰는 예비 모델", "긴 기억을 나누는 모델이 답하지 않으면 차례로 부르는 모델 목록.", "providers"],
  ["models", "EMBEDDING_API_KEY", "임베딩 API 키", "검색용 벡터를 만드는 서비스의 키. 비우면 제공자별 키를 쓴다.", "text"],
  ["models", "OPENAI_API_KEY", "OpenAI API 키", "OpenAI로 벡터를 만들 때 쓴다.", "text"],
  ["models", "GEMINI_API_KEY", "Gemini API 키", "Gemini로 벡터를 만들 때 쓴다.", "text"],
  ["models", "CF_API_TOKEN", "Cloudflare API 토큰", "Cloudflare로 벡터를 만들 때 쓴다.", "text"],
  ["models", "CLOUDFLARE_API_TOKEN", "Cloudflare API 토큰(다른 이름)", "CF_API_TOKEN이 없을 때 쓴다.", "text"],
  ["server", "MEMENTO_METRICS_TOKEN", "지표 수집 토큰", "GET /metrics만 열 수 있는 토큰. 비우면 마스터 키로만 연다.", "text"]
]);

/** 저장된 벡터를 모두 다시 계산해야 바꿀 수 있는 값. 전용 작업으로만 바꾼다 */
export const EMBEDDING_SETTINGS = Object.freeze([
  ["EMBEDDING_PROVIDER", "벡터를 만드는 제공자", "검색용 벡터를 만드는 서비스.", "openai"],
  ["EMBEDDING_MODEL", "벡터를 만드는 모델", "비우면 제공자의 기본 모델을 쓴다.", ""],
  ["EMBEDDING_DIMENSIONS", "벡터 차원 수", "모델이 만드는 벡터의 길이.", ""],
  ["EMBEDDING_STORAGE", "벡터 저장 형식", "halfvec은 저장 공간과 색인이 절반쯤으로 준다.", "vector"],
  ["EMBEDDING_SUPPORTS_DIMS_PARAM", "차원 수를 지정해 요청하기", "제공자가 dimensions 값을 받는지 여부.", ""]
]);

/** 기동 전에 필요하거나 화면에서 바꾸면 서버 전체가 넘어갈 수 있는 값. 설정 여부만 보여 준다 */
export const STARTUP_SETTINGS = Object.freeze([
  ["POSTGRES_HOST", "DB 주소"], ["POSTGRES_PORT", "DB 포트"], ["POSTGRES_DB", "DB 이름"], ["POSTGRES_USER", "DB 접속 계정"], ["POSTGRES_PASSWORD", "DB 비밀번호"],
  ["DB_HOST", "DB 주소(다른 이름)"], ["DB_PORT", "DB 포트(다른 이름)"], ["DB_NAME", "DB 이름(다른 이름)"], ["DB_USER", "DB 접속 계정(다른 이름)"], ["DB_PASSWORD", "DB 비밀번호(다른 이름)"],
  ["DATABASE_URL", "명령이 쓰는 DB 접속 주소"], ["BATCH_DATABASE_URL", "배경 작업용 DB 접속 주소"], ["PGSSLMODE", "DB 연결 암호화"], ["PGVECTOR_SCHEMA", "pgvector를 설치한 스키마"],
  ["MEMENTO_DB_OWNER_URL", "표 소유자 계정의 DB 접속 주소"], ["MEMENTO_DB_REQUIRE_RLS", "키별 접근 제한이 없으면 기동하지 않기"],
  ["REDIS_ENABLED", "Redis 사용"], ["REDIS_HOST", "Redis 주소"], ["REDIS_PORT", "Redis 포트"], ["REDIS_PASSWORD", "Redis 비밀번호"], ["REDIS_DB", "Redis DB 번호"],
  ["REDIS_SENTINEL_ENABLED", "Redis Sentinel 사용"], ["REDIS_MASTER_NAME", "Redis Sentinel 마스터 이름"], ["REDIS_SENTINELS", "Redis Sentinel 주소 목록"],
  ["MEMENTO_ACCESS_KEY", "마스터 키"], ["MEMENTO_ADMIN_SEAL_KEY", "비밀값 봉인 키"], ["MEMENTO_AUTH_DISABLED", "인증 끄기"],
  ["PORT", "서버 포트"], ["MEMENTO_BIND_HOST", "서버가 받는 주소"], ["NODE_ENV", "실행 환경"], ["MEMENTO_RUNTIME", "설치 방식 표시"], ["WORKER_ID", "서버 이름 표시"],
  ["DOTENV_CONFIG_PATH", ".env 파일 위치"], ["MEMENTO_SETTINGS_SOURCE", "저장한 설정을 쓰지 않기(env)"]
]);

/** 화면에서 바꿀 수 있으면 관리자 계정 탈취가 서버 명령 실행이나 파일 쓰기로 이어지는 값 */
export const COMMAND_SETTINGS = Object.freeze([
  ["LOG_DIR", "로그 폴더"], ["MEMENTO_REPORT_DIR", "보고서 폴더"], ["MEMENTO_MODEL_CACHE_DIR", "모델 파일 폴더"], ["XDG_CACHE_HOME", "사용자 캐시 폴더"],
  ["MEMENTO_BACKUP_DIR", "백업 폴더"], ["MEMENTO_BACKUP_KEEP_DAYS", "백업 보관 일수"],
  ["MEMENTO_WATCHDOG_BASE_URL", "감시 스크립트가 확인하는 주소"], ["MEMENTO_WATCHDOG_SERVICE", "감시 스크립트가 재시작하는 서비스"], ["MEMENTO_WATCHDOG_RESTART_CMD", "감시 스크립트의 재시작 명령"],
  ["MEMENTO_WATCHDOG_STATE_FILE", "감시 스크립트 상태 파일"], ["MEMENTO_WATCHDOG_LOCK_FILE", "감시 스크립트 잠금 파일"],
  ["MEMENTO_WATCHDOG_BACKOFF_BASE_SEC", "감시 스크립트의 첫 대기 시간"], ["MEMENTO_WATCHDOG_BACKOFF_MAX_SEC", "감시 스크립트의 최대 대기 시간"],
  ["MEMENTO_WATCHDOG_STARTUP_GRACE_SEC", "감시 스크립트가 기동을 기다리는 시간"], ["MEMENTO_WATCHDOG_SERVICE_AGE_SEC", "감시 스크립트 시험용 경과 시간"],
  ["MEMENTO_WATCHDOG_ACTIVE_ENTER_TIMESTAMP", "감시 스크립트 시험용 기동 시각"], ["MEMENTO_WATCHDOG_NOW", "감시 스크립트 시험용 현재 시각"],
  ["MEMENTO_LLM_CLI_TOOL_APPROVAL", "LLM 명령의 도구 실행 승인"], ["MEMENTO_LLM_CLI_ENV_PASSTHROUGH", "LLM 명령에 넘기는 환경 변수"],
  ["MEMENTO_CLI_REMOTE", "명령이 접속하는 원격 서버"], ["MEMENTO_CLI_KEY", "명령이 쓰는 원격 서버 키"],
  ["GITHUB_TOKEN", "새 버전 확인용 GitHub 토큰"], ["UPDATE_REQUIRE_SIGNED_TAG", "업데이트할 때 서명 확인"], ["MIGRATION_LINT_FROM", "마이그레이션 검사 시작 번호"],
]);

/** 저장하면 재시작 없이 다음 요청부터 적용되는 이름. 호출할 때마다 환경을 읽는 것을 확인한 항목만 적는다 */
export const LIVE_SETTINGS = Object.freeze(new Set([
  "DB_STATEMENT_TIMEOUT_MS", "ENABLE_RECONSOLIDATION", "ENABLE_SPREADING_ACTIVATION", "RERANKER_MIN_SCORE", "RERANKER_TOP_K", "RERANKER_WINDOW",
  "MEMENTO_ADMIN_AUTH_BACKOFF", "MEMENTO_ADMIN_STATS_CACHE_MS", "MEMENTO_ADMIN_USERS", "MEMENTO_ANCHOR_LIMIT_PER_KEY", "MEMENTO_ANCHOR_PERMISSION", "MEMENTO_ANCHOR_TOKEN_BUDGET_MODE",
  "MEMENTO_AUDIT_RETENTION_DAYS", "MEMENTO_CASE_BACKPROP_ENABLED", "MEMENTO_CONTENT_OVERFLOW", "MEMENTO_CONTEXT_ANCHOR_TOKEN_BUDGET", "MEMENTO_CONTEXT_ANNOTATE",
  "MEMENTO_CORS_MODE", "MEMENTO_DB_LOCK_RETRY_MAX", "MEMENTO_DCR_MAX_PER_HOUR", "MEMENTO_DECAY_MIN_DELTA", "MEMENTO_UTILITY_MIN_DELTA", "MEMENTO_DEDUP_SCOPE",
  "MEMENTO_DIGEST", "MEMENTO_DIRECTIVE_ORIGIN_GATE", "MEMENTO_EGRESS_POLICY", "MEMENTO_EGRESS_UNKNOWN_KEY", "MEMENTO_EMA_DECAY", "MEMENTO_EMBEDDING_MEMORY_CACHE_SIZE", "MEMENTO_EVENT_TIME_EXTRACT",
  "MEMENTO_FORGET_CASCADE", "MEMENTO_FRAME_OPTIONS", "MEMENTO_GC_MAX_DELETE_PER_CYCLE", "MEMENTO_GC_THROUGHPUT", "MEMENTO_GC_TIME_BUDGET_MS", "MEMENTO_HOOK_ENDPOINTS",
  "MEMENTO_INPUT_ERROR_FORMAT", "MEMENTO_KEY_LAST_USED_INTERVAL_SEC", "MEMENTO_KEY_ROTATION_GRACE_HOURS", "MEMENTO_LESSON_INDEX", "MEMENTO_LEXICAL_CHANNEL",
  "MEMENTO_LEXICAL_TIMEOUT_MS", "MEMENTO_LINK_SUGGEST_MAX", "MEMENTO_LINK_SUGGEST_MIN_MARGIN", "MEMENTO_LINK_SUGGEST_MIN_OVERLAP", "MEMENTO_MISSING_WORKSPACE",
  "MEMENTO_OAUTH_REDIRECT_CHECK", "MEMENTO_OUTBOX_MAX_ATTEMPTS", "MEMENTO_OUTBOX_RETENTION_DAYS", "MEMENTO_OUTBOX_UNHANDLED_DAYS", "MEMENTO_PROVENANCE",
  "MEMENTO_QUERY_PROFILE_ENABLED", "MEMENTO_QUOTA_WARN_RATIO", "MEMENTO_RECALL_MIN_SIM_CEIL", "MEMENTO_RECALL_MIN_SIM_FLOOR", "MEMENTO_RECALL_OTHER_WORKSPACES",
  "MEMENTO_REMEMBER_ATOMIC", "MEMENTO_REMEMBER_DUPLICATE_GUARD", "MEMENTO_RESERVED_AGENT_IDS", "MEMENTO_RETENTION_AUTO_AFTER", "MEMENTO_RETENTION_MODE",
  "MEMENTO_RETENTION_PROTECT_PART_OF", "MEMENTO_REVIEW_QUEUE", "MEMENTO_SCORE_UPDATE_BATCH", "MEMENTO_SEMANTIC_THRESHOLD_MODE", "MEMENTO_SENSITIVE_SCAN",
  "MEMENTO_SESSION_CREDENTIAL_CHECK", "MEMENTO_SESSION_ID_POLICY", "MEMENTO_SESSION_KEY_RECHECK_MS", "MEMENTO_SESSION_LESSONS", "MEMENTO_SESSION_WORKSPACE",
  "MEMENTO_SPLIT_LLM_PRIMARY", "MEMENTO_SPLIT_LLM_FALLBACKS", "MEMENTO_SSE_QUERY_KEY", "MEMENTO_TOOL_ARGS_ALLOW_UNKNOWN", "MEMENTO_TOOL_ARGS_VALIDATION",
  "MEMENTO_TRASH_RETENTION_DAYS", "MEMENTO_USE_SIGNAL", "MEMENTO_VECTOR_FORCE_INDEX", "MEMENTO_WM_FALLBACK_MAX_ROWS", "MEMENTO_WM_PG_FALLBACK",
  "MEMENTO_WORKSPACE_GATE", "MEMENTO_WORKSPACE_READ_AUTHZ", "MEMENTO_WORKSPACE_REJECT_PATTERNS", "MEMENTO_WRITE_GATE"
]));
