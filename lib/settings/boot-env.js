/**
 * 프로세스가 처음 받은 환경 변수
 *
 * 이 모듈은 .env 적재보다 먼저 불러와야 한다(server.js 맨 앞). 화면에서 재시작할 때는 여기 담은 값으로
 * 프로세스를 다시 실행한다. .env나 DB에서 채운 값까지 넘기면, 나중에 지운 설정이 환경 변수로 남아 계속 적용된다.
 *
 * systemd의 EnvironmentFile처럼 감시 프로그램이 .env를 읽어 환경 변수로 넘기는 설치에서는 처음 받은 값에도
 * .env의 값이 들어 있다. 그런 값은 재시작할 때 그 시점의 .env 값으로 바꾼다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

import { readEnvFile } from "../env-file.js";

const BOOT_ENV  = Object.freeze({ ...process.env });
const BOOT_FILE = Object.freeze(readEnvFile() ?? {});

/**
 * 다시 실행할 프로세스에 넘길 환경 변수를 정한다.
 *
 * @param {Record<string, string>} bootEnv 처음 받은 환경 변수
 * @param {Record<string, string>} bootFile 처음 떴을 때의 .env
 * @param {Record<string, string>|null} file 지금의 .env. 파일이 없으면 처음 받은 값을 그대로 넘긴다
 * @returns {Record<string, string>}
 */
export function envForRestart(bootEnv, bootFile, file) {
  const env = { ...bootEnv };
  if (file === null) return env;
  for (const [name, value] of Object.entries(bootFile)) {
    if (env[name] !== value) continue;
    if (file[name] === undefined) delete env[name];
    else env[name] = file[name];
  }
  return env;
}

export const nextBootEnv = () => envForRestart(BOOT_ENV, BOOT_FILE, readEnvFile());
