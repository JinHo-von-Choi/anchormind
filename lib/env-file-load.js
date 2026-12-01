/**
 * 가져오는 순간 .env를 적재한다. 설정 모듈(lib/config.js)과 CLI 진입점, 운영 스크립트가 맨 앞에서 가져온다.
 *
 * 작성자: 최진호
 * 작성일: 2026-11-30
 */

import { loadEnvFile } from "./env-file.js";

loadEnvFile();
