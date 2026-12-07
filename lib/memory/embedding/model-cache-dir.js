/**
 * 로컬 모델 캐시 경로 결정
 *
 * 작성자: 최진호
 * 작성일: 2026-12-07
 *
 * 메인 스레드(transformers-runtime.js)와 모델 작업 스레드(model-worker-thread.js)가 같은 규칙을 쓴다.
 * 작업 스레드가 설정 모듈 전체를 다시 적재하지 않도록 node 내장 모듈만 가져온다.
 *
 * 순서
 *   1. MEMENTO_MODEL_CACHE_DIR
 *   2. 이전 버전이 받아 둔 node_modules 안 캐시가 있으면 그 경로(다시 받지 않도록)
 *   3. XDG_CACHE_HOME(없으면 ~/.cache) 아래 anchormind/models
 */

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** 디렉터리가 있고 비어 있지 않으면 true */
function hasEntries(dir) {
  try {
    return existsSync(dir) && readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * @param {string} packageDefault - transformers가 기본으로 쓰는 경로(패키지 안 .cache)
 * @param {{ modelCacheDir?: string, xdgCacheHome?: string }} env
 * @returns {string}
 */
export function pickModelCacheDir(packageDefault, { modelCacheDir = "", xdgCacheHome = "" } = {}) {
  if (modelCacheDir) return modelCacheDir;
  if (packageDefault && hasEntries(packageDefault)) return packageDefault;
  return join(xdgCacheHome || join(homedir(), ".cache"), "anchormind", "models");
}
