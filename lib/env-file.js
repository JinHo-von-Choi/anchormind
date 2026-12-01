/**
 * .env 파일 적재
 *
 * 작성자: 최진호
 * 작성일: 2026-11-30
 *
 * DOTENV_CONFIG_PATH(없으면 현재 디렉터리의 .env)를 읽어 아직 설정되지 않은 환경 변수만 채운다.
 * 이미 있는 값은 덮어쓰지 않는다. 파일이 없으면 아무것도 하지 않는다. 해석은 Node의 util.parseEnv를 쓴다.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/**
 * env 파일을 읽어 process.env의 빈 자리를 채운다.
 *
 * @param {string} [file] 읽을 파일. 없으면 DOTENV_CONFIG_PATH, 그것도 없으면 현재 디렉터리의 .env
 * @returns {number} 새로 채운 변수 수. 파일이 없으면 0
 */
export function loadEnvFile(file = process.env.DOTENV_CONFIG_PATH || ".env") {
  let text;
  try {
    text = readFileSync(path.resolve(process.cwd(), file), "utf8");
  } catch (err) {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") return 0;
    throw err;
  }
  let filled = 0;
  for (const [name, value] of Object.entries(parseEnv(text))) {
    if (process.env[name] !== undefined) continue;
    process.env[name] = value;
    filled++;
  }
  return filled;
}
