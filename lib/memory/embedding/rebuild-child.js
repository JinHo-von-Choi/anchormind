/**
 * 새 모델로 벡터를 만드는 프로세스
 *
 * 임베딩 설정은 모듈을 불러올 때 굳으므로, 서버가 지금 모델로 검색하는 동안 새 모델은 따로 띄운 프로세스가
 * 맡는다. 부모(rebuild-encoder.js)가 보낸 문장 묶음마다 벡터를 돌려준다. DB와 Redis에는 연결하지 않는다.
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 */

const { generateBatchEmbeddings, prepareTextForEmbedding } = await import("./embedding.js");
const { EMBEDDING_PROVIDER, EMBEDDING_MODEL, EMBEDDING_STORAGE } = await import("../../config.js");

/** 서버가 저장할 때와 같은 길이로 자른다. */
const MAX_TOKENS = 500;

async function encode(texts) {
  return generateBatchEmbeddings(texts.map((text) => prepareTextForEmbedding(text, MAX_TOKENS) || " "), 32);
}

process.on("message", async ({ id, texts }) => {
  try {
    process.send({ id, vectors: await encode(texts) });
  } catch (err) {
    process.send({ id, error: String(err?.message ?? err), status: err?.status ?? null });
  }
});

process.on("disconnect", () => process.exit(0));
process.send({ ready: { provider: EMBEDDING_PROVIDER, model: EMBEDDING_MODEL, storage: EMBEDDING_STORAGE } });
