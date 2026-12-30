/**
 * OutsideTopic - topic 필터 때문에 결과가 없는 검색에서, topic만 빼고 찾은 파편을 따로 알린다
 *
 * 작성자: 최진호
 * 작성일: 2026-12-29
 *
 * topic은 정확히 같은 이름만 맞는 필터라 이름이 조금 다르거나 다른 topic에 저장한 기억은 나오지 않는다. 필터의 뜻을
 * 지키려고 fragments는 빈 배열로 두고, 찾은 파편은 _meta.outside_topic에 싣는다.
 */

/** 싣는 파편 수 상한 */
export const OUTSIDE_TOPIC_LIMIT = 3;

/**
 * @param {Object} response recall 응답
 * @param {Object[]|undefined} found topic을 빼고 찾은 파편
 * @param {string|undefined} topic 요청한 topic
 * @returns {Object}
 */
export function withOutsideTopic(response, found, topic) {
  if (!found?.length) return response;
  const names = [...new Set(found.map(f => f.topic))].map(name => `"${name}"`).join(", ");
  const hint  = {
    signal    : "found_outside_topic",
    suggestion: `topic "${topic}"에는 결과가 없어 topic을 빼고 찾은 ${found.length}건을 _meta.outside_topic에 실었습니다. ` +
                `찾던 내용이면 topic을 빼거나 저장된 이름(${names})으로 바꿔 다시 찾으세요.`,
    basis     : { found: found.length }
  };
  return {
    ...response,
    _meta: {
      ...response._meta,
      hints        : [hint, ...(response._meta?.hints ?? [])],
      outside_topic: found.map(f => ({
        id        : f.id,
        topic     : f.topic,
        type      : f.type,
        content   : f.content,
        created_at: f.created_at,
        ...(f.similarity !== undefined ? { similarity: f.similarity } : {})
      }))
    }
  };
}
