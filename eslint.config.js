import js from "@eslint/js";
import noSilentCatch from "./scripts/eslint-rules/no-silent-catch.js";

export default [
  { ignores: ["node_modules/**", ".*/**", "assets/admin/vendor/**"] },
  js.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        process:       "readonly",
        console:       "readonly",
        Buffer:        "readonly",
        setTimeout:    "readonly",
        setImmediate:  "readonly",
        clearTimeout:  "readonly",
        clearImmediate:"readonly",
        setInterval:   "readonly",
        clearInterval: "readonly",
        global:        "readonly",
        globalThis:    "readonly",
        performance:   "readonly",
        crypto:        "readonly",
        structuredClone:"readonly",
        URL:             "readonly",
        URLSearchParams: "readonly",
        fetch:           "readonly",
        AbortController: "readonly",
        AbortSignal:     "readonly",
      }
    },
    rules: {
      /**
       * 조건 블록마다 자리표시자 번호를 올리는 패턴을 허용한다.
       *
       * SQL 조건을 순서대로 붙이는 코드는 마지막 블록에서도 번호를 올려 둔다.
       * 그 값은 그 시점에 읽히지 않지만, 다음 조건이 추가될 때 올리는 것을
       * 잊으면 바인딩이 한 칸씩 밀려 조용히 틀린 질의가 된다. 마지막 하나만
       * 지우는 규칙은 그 함정을 만든다.
       */
      "no-useless-assignment": "off",
      /**
       * 미사용 변수를 실패로 다룬다.
       *
       * 경고로 두면 130건까지 쌓여도 CI가 통과하고, 그 안에 섞인 실제 결함이
       * 묻힌다. 의도적으로 쓰지 않는 인자와 catch 변수는 밑줄 접두로 표시한다.
       */
      "no-unused-vars": ["error", { "argsIgnorePattern": "^_", "varsIgnorePattern": "^_", "caughtErrorsIgnorePattern": "^_" }],
      "no-empty": ["error", { "allowEmptyCatch": true }],
      "no-undef": "error"
    }
  },
  {
    files  : ["lib/**/*.js", "server.js", "bin/**/*.js", "scripts/**/*.{js,mjs}", "config/**/*.js"],
    plugins: { local: { rules: { "no-silent-catch": noSilentCatch } } },
    rules  : {
      "complexity"              : ["warn", { max: 20 }],
      "max-lines-per-function"  : ["warn", { max: 120, skipBlankLines: true, skipComments: true }],
      "max-lines"               : ["warn", { max: 800, skipBlankLines: true, skipComments: true }],
      "max-depth"               : ["warn", 5],
      "local/no-silent-catch"   : "warn",
      "no-restricted-properties": ["error", { object: "process", property: "env", message: "환경 변수는 lib/config.js에서 읽는다" }]
    }
  },
  {
    /**
     * process.env를 직접 다뤄도 되는 곳: 중앙 설정 모듈, .env 적재기, CLI 진입점(.env를 읽지 않는 명령이 있어서
     * lib/config.js를 불러오지 않는다), 스크립트, LLM CLI에 넘길 자식 환경을 고르는 cli-env.js(변수를 읽지 않고 환경을 거른다),
     * 관리자 화면에서 저장한 설정을 환경에 얹는 모듈.
     */
    files: ["lib/config.js", "lib/env-file.js", "config/**/*.js", "bin/**/*.js", "lib/cli/**/*.js", "lib/llm/util/cli-env.js", "lib/settings/{boot-env,overlay}.js", "scripts/**/*.{js,mjs}"],
    rules: { "no-restricted-properties": "off" }
  },
  {
    files: ["assets/**/*.js"],
    languageOptions: {
      globals: {
        document:              "readonly",
        window:                "readonly",
        sessionStorage:        "readonly",
        localStorage:          "readonly",
        navigator:             "readonly",
        Node:                  "readonly",
        location:              "readonly",
        history:               "readonly",
        Element:               "readonly",
        HTMLElement:            "readonly",
        customElements:        "readonly",
        Event:                 "readonly",
        CustomEvent:           "readonly",
        MutationObserver:      "readonly",
        IntersectionObserver:  "readonly",
        requestAnimationFrame: "readonly",
        cancelAnimationFrame:  "readonly",
        getComputedStyle:      "readonly",
        DOMParser:             "readonly",
        XMLSerializer:         "readonly",
        btoa:                  "readonly",
        atob:                  "readonly",
        self:                  "readonly",
        confirm:               "readonly",
        alert:                 "readonly",
        prompt:                "readonly",
        d3:                    "readonly",
      }
    }
  },
  {
    files: ["tests/**/*.test.js"],
    languageOptions: {
      globals: {
        describe:   "readonly",
        it:         "readonly",
        test:       "readonly",
        expect:     "readonly",
        beforeAll:  "readonly",
        afterAll:   "readonly",
        beforeEach: "readonly",
        afterEach:  "readonly",
        jest:       "readonly",
        module:     "readonly",
      }
    }
  }
];
