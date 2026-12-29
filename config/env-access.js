/**
 * 환경 변수 직접 접근 대장
 *
 * 새 환경 변수는 lib/config.js나 config/ 아래 중앙 모듈에서 envInt, envBool, envEnum 같은 도우미로 읽는다.
 * 이 파일은 그 밖의 파일이 process.env를 직접 읽는 예외를 사유와 함께 적는다.
 * scripts/env-access-report.mjs가 코드를 구문 분석해 이 대장과 맞는지 검사하고,
 * tests/structure/env-access.test.js가 같은 검사를 시험으로 돌린다.
 *
 * 분류(kind)는 코드에서 판정한 값과 일치해야 한다.
 *   startup: 모듈 최상위에서 읽는다. 적재 때 한 번 고정되므로 이후 환경 변경이 반영되지 않는다.
 *   runtime: 함수 안에서 읽는다. 호출할 때마다 읽으므로 환경 변경이 바로 반영된다.
 *   cli    : lib/cli와 bin의 CLI 진입점이 읽거나 process.env에 쓴다.
 * vars의 "(env)"는 process.env를 통째로 도우미 함수에 넘기는 지점이다. 읽는 변수는 그 도우미가 정한다.
 *
 * runtime 항목을 startup으로 옮기면 런타임 토글이 먹통이 된다. 옮기려면 호출 시점 변경 시험을 함께 둔다.
 *
 * 작성자: 최진호
 * 작성일: 2026-10-05
 */

/** 모든 직접 읽기를 허용하는 중앙 모듈. config/ 아래 파일은 모두 중앙 모듈이다. */
export const CENTRAL_MODULES = Object.freeze(["lib/config.js"]);

export const ENV_ACCESS = Object.freeze([
  {
    file  : "bin/memento.js",
    kind  : "cli",
    vars  : ["(env)", "PATH", "PATHEXT", "MEMENTO_LOG_STDERR", "MEMENTO_CLI_REMOTE", "MEMENTO_CLI_KEY", "UPDATE_CHECK_DISABLED", "UPDATE_CHECK_INTERVAL_HOURS", "GITHUB_TOKEN"],
    reason: "CLI 진입점이다. 명령에 따라 환경을 읽고 로그 출력 위치(MEMENTO_LOG_STDERR)를 정한다. 환경 전체는 훅 원격 주소 해석과 admin 명령에 넘긴다."
  },
  {
    file  : "lib/cli/_database-url.js",
    kind  : "cli",
    vars  : ["(env)"],
    reason: "migrate, backfill, cleanup 명령이 부른다. DATABASE_URL이 없으면 POSTGRES_* 값으로 조립해 process.env에 쓴다. 이후 DB 모듈이 읽는다."
  },
  ...["inspect", "recall", "remember", "session", "stats"].map((name) => ({
    file  : `lib/cli/${name}.js`,
    kind  : "cli",
    vars  : ["MEMENTO_CLI_REMOTE", "MEMENTO_CLI_KEY"],
    reason: "원격 모드의 주소와 키다. 플래그가 없을 때만 환경 변수를 쓴다."
  })),
  ...["db", "settings"].map((name) => ({
    file  : `lib/cli/${name}.js`,
    kind  : "cli",
    vars  : ["DOTENV_CONFIG_PATH"],
    reason: "--write가 값을 적을 .env 파일의 위치다. 없으면 현재 디렉터리의 .env에 적는다."
  })),
  {
    file  : "lib/settings/boot-env.js",
    kind  : "startup",
    vars  : ["(env)"],
    reason: "서버를 다시 실행할 때 넘길 처음 환경을 .env와 저장한 설정을 얹기 전에 기억한다."
  },
  {
    file  : "lib/settings/overlay.js",
    kind  : "runtime",
    vars  : ["(env)", "(dynamic)"],
    reason: "관리자 화면에서 저장한 설정을 process.env에 얹고, 지우면 원래 값으로 돌린다. 이름은 설정 대장이 정한다."
  },
  {
    file  : "lib/cli/update.js",
    kind  : "cli",
    vars  : ["GITHUB_TOKEN", "(env)"],
    reason: "업데이트 확인에 쓰는 GitHub 토큰과, 설치 방식을 다시 판정할 때 넘기는 환경이다."
  },
  {
    file  : "lib/env-file.js",
    kind  : "runtime",
    vars  : ["DOTENV_CONFIG_PATH", "(dynamic)"],
    reason: ".env 적재기다. 읽을 파일 경로(DOTENV_CONFIG_PATH)를 보고, 파일에 적힌 이름의 변수가 비어 있을 때만 채운다."
  },
  {
    file  : "lib/llm/util/cli-env.js",
    kind  : "runtime",
    vars  : ["(env)"],
    reason: "CLI provider에 넘길 환경을 호출 시점의 환경에서 만든다(env 인자의 기본값)."
  }
]);

/** 관리자 화면에서 바꾸는 설정이 아닌 환경 변수와 그 이유 */
export const NOT_SETTINGS = Object.freeze({
  PATH   : "CLI가 설치된 명령을 찾을 때 읽는 운영체제 값이다.",
  PATHEXT: "Windows에서 실행 파일로 보는 확장자 목록이다."
});
