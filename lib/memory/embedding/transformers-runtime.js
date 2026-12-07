/**
 * 로컬 모델 실행 모듈 적재
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 *
 * @huggingface/transformers는 선택 설치다. 로컬 임베딩, 내장 재순위화, 내장 NLI가 이 모듈 하나를 함께 쓰므로
 * 적재와 모델 캐시 경로 설정을 여기서 한 번만 한다.
 *
 * 모델 캐시 경로 규칙은 model-cache-dir.js에 있다.
 */

import { MODEL_CACHE_DIR, XDG_CACHE_HOME } from "../../config.js";
import { pickModelCacheDir } from "./model-cache-dir.js";

export const TRANSFORMERS_PACKAGE      = "@huggingface/transformers";
export const TRANSFORMERS_INSTALL_HINT = `npm install ${TRANSFORMERS_PACKAGE}`;

let _loading = null;

/**
 * 모델 캐시 디렉터리를 정한다. 규칙은 model-cache-dir.js에 있다.
 * @param {string} packageDefault - transformers가 기본으로 쓰는 경로(패키지 안 .cache)
 * @returns {string}
 */
export function resolveModelCacheDir(packageDefault) {
  return pickModelCacheDir(packageDefault, { modelCacheDir: MODEL_CACHE_DIR, xdgCacheHome: XDG_CACHE_HOME });
}

/** 모듈이 없을 때 던지는 오류. 메시지에 설치 명령을 담는다. */
function missingModuleError(cause) {
  const err = new Error(`${TRANSFORMERS_PACKAGE}가 설치되어 있지 않습니다. 로컬 모델을 쓰려면 \`${TRANSFORMERS_INSTALL_HINT}\`를 실행합니다.`);
  err.code  = "MODEL_RUNTIME_MISSING";
  err.cause = cause;
  return err;
}

/**
 * @huggingface/transformers를 한 번만 적재하고 모델 캐시 경로를 설정한다.
 * 모듈이 없으면 code가 MODEL_RUNTIME_MISSING인 오류를 던진다.
 * @returns {Promise<typeof import("@huggingface/transformers")>}
 */
export function loadTransformers() {
  if (!_loading) {
    _loading = import("@huggingface/transformers")
      .then((mod) => {
        if (mod.env) mod.env.cacheDir = resolveModelCacheDir(mod.env.cacheDir);
        return mod;
      })
      .catch((err) => {
        _loading = null;
        const missing = err?.code === "ERR_MODULE_NOT_FOUND" && String(err.message).includes(TRANSFORMERS_PACKAGE);
        throw missing ? missingModuleError(err) : err;
      });
  }
  return _loading;
}
