/**
 * 영어 Porter 어간 추출
 *
 * 작성자: 최진호
 * 작성일: 2026-12-01
 *
 * natural 8.2.6의 PorterStemmer와 AggressiveTokenizer, 영어 불용어 목록을 옮겼다.
 * 기존 lexical 색인 토큰과 같은 결과를 내도록 규칙과 단계 순서를 바꾸지 않았다.
 * 원본: Copyright (c) 2011, Chris Umbel. MIT License.
 */

const STOPWORDS = new Set([
  "about", "above", "after", "again", "all", "also", "am", "an", "and", "another",
  "any", "are", "as", "at", "be", "because", "been", "before", "being", "below",
  "between", "both", "but", "by", "came", "can", "cannot", "come", "could", "did",
  "do", "does", "doing", "during", "each", "few", "for", "from", "further", "get",
  "got", "has", "had", "he", "have", "her", "here", "him", "himself", "his", "how",
  "if", "in", "into", "is", "it", "its", "itself", "like", "make", "many", "me",
  "might", "more", "most", "much", "must", "my", "myself", "never", "now", "of", "on",
  "only", "or", "other", "our", "ours", "ourselves", "out", "over", "own",
  "said", "same", "see", "she", "should", "since", "so", "some", "still", "such", "take", "than",
  "that", "the", "their", "theirs", "them", "themselves", "then", "there", "these", "they",
  "this", "those", "through", "to", "too", "under", "until", "up", "very", "was",
  "way", "we", "well", "were", "what", "where", "when", "which", "while", "who",
  "whom", "with", "would", "why", "you", "your", "yours", "yourself",
  "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n",
  "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z", "$", "1",
  "2", "3", "4", "5", "6", "7", "8", "9", "0", "_"
]);

/** String.prototype.substr(-n, len)과 같은 결과. 원본 규칙의 경계 동작을 그대로 따른다. */
function fromEnd(text, n, len = n) {
  const start = Math.max(text.length - n, 0);
  return text.slice(start, start + len);
}

/** 연속한 자음 묶음을 C, 모음 묶음을 V로 표시한다. */
function categorizeGroups(token) {
  return token.replace(/[^aeiouy]+y/g, "CV").replace(/[aeiou]+/g, "V").replace(/[^V]+/g, "C");
}

/** 글자 하나씩 자음을 C, 모음을 V로 표시한다. */
function categorizeChars(token) {
  return token.replace(/[^aeiouy]y/g, "CV").replace(/[aeiou]/g, "V").replace(/[^V]/g, "C");
}

/** 어간의 measure M. 앞의 C와 뒤의 V를 뺀 VC 반복 수다. */
function measure(token) {
  if (!token) return -1;
  return categorizeGroups(token).replace(/^C/, "").replace(/V$/, "").length / 2;
}

function endsWithDoubleConsonant(token) {
  return /([^aeiou])\1$/.test(token);
}

/** 패턴이 맞으면 바꾼 결과를, 맞지 않으면 null을 돌려준다. */
function attemptReplace(token, pattern, replacement, callback) {
  let result = null;
  if (typeof pattern === "string" && token.endsWith(pattern)) {
    result = token.replace(new RegExp(`${pattern}$`), replacement);
  } else if (pattern instanceof RegExp && pattern.test(token)) {
    result = token.replace(pattern, replacement);
  }
  return result && callback ? callback(result) : result;
}

/** 접미사 목록을 차례로 적용한다. measureThreshold가 있으면 바꾼 뒤 measure가 그보다 커야 적용한다. */
function attemptReplacePatterns(token, replacements, measureThreshold) {
  let replacement = token;
  for (const [suffix, probe, target] of replacements) {
    if (measureThreshold == null || measure(attemptReplace(token, suffix, probe)) > measureThreshold) {
      replacement = attemptReplace(replacement, suffix, target) || replacement;
    }
  }
  return replacement;
}

function replaceRegex(token, regex, includeParts, minimumMeasure) {
  let result = "";
  const parts = regex.exec(token);
  if (parts) for (const i of includeParts) result += parts[i];
  return measure(result) > minimumMeasure ? result : null;
}

function step1a(token) {
  if (/(ss|i)es$/.test(token)) return token.replace(/(ss|i)es$/, "$1");
  if (fromEnd(token, 1) === "s" && fromEnd(token, 2, 1) !== "s" && token.length > 2) return token.replace(/s?$/, "");
  return token;
}

function step1bTail(token) {
  if (!categorizeGroups(token).includes("V")) return null;
  const result = attemptReplacePatterns(token, [["at", "", "ate"], ["bl", "", "ble"], ["iz", "", "ize"]]);
  if (result !== token) return result;
  if (endsWithDoubleConsonant(token) && /[^lsz]$/.test(token)) return token.replace(/([^aeiou])\1$/, "$1");
  if (measure(token) === 1 && fromEnd(categorizeChars(token), 3) === "CVC" && /[^wxy]$/.test(token)) return `${token}e`;
  return token;
}

function step1b(token) {
  if (token.endsWith("eed")) {
    return measure(token.slice(0, -3)) > 0 ? token.replace(/eed$/, "ee") : token;
  }
  return attemptReplace(token, /(ed|ing)$/, "", step1bTail) || token;
}

function step1c(token) {
  const groups = categorizeGroups(token);
  if (token.endsWith("y") && groups.slice(0, -1).includes("V")) return token.replace(/y$/, "i");
  return token;
}

const STEP2 = [["ational", "", "ate"], ["tional", "", "tion"], ["enci", "", "ence"], ["anci", "", "ance"],
  ["izer", "", "ize"], ["abli", "", "able"], ["bli", "", "ble"], ["alli", "", "al"], ["entli", "", "ent"], ["eli", "", "e"],
  ["ousli", "", "ous"], ["ization", "", "ize"], ["ation", "", "ate"], ["ator", "", "ate"], ["alism", "", "al"],
  ["iveness", "", "ive"], ["fulness", "", "ful"], ["ousness", "", "ous"], ["aliti", "", "al"],
  ["iviti", "", "ive"], ["biliti", "", "ble"], ["logi", "", "log"]];

const STEP3 = [["icate", "", "ic"], ["ative", "", ""], ["alize", "", "al"],
  ["iciti", "", "ic"], ["ical", "", "ic"], ["ful", "", ""], ["ness", "", ""]];

const step2 = token => attemptReplacePatterns(token, STEP2, 0) || token;
const step3 = token => attemptReplacePatterns(token, STEP3, 0) || token;

function step4(token) {
  return replaceRegex(token, /^(.+?)(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/, [1], 1) ||
    replaceRegex(token, /^(.+?)(s|t)(ion)$/, [1, 2], 1) ||
    token;
}

function step5a(token) {
  const m = measure(token.replace(/e$/, ""));
  if (m > 1 || (m === 1 && !(fromEnd(categorizeChars(token), 4, 3) === "CVC" && /[^wxy].$/.test(token)))) {
    return token.replace(/e$/, "");
  }
  return token;
}

function step5b(token) {
  return measure(token) > 1 ? token.replace(/ll$/, "l") : token;
}

/**
 * 낱말 하나의 어간을 돌려준다. 세 글자 미만은 그대로 둔다.
 * @param {string} token
 * @returns {string}
 */
export function stem(token) {
  if (token.length < 3) return token;
  return step5b(step5a(step4(step3(step2(step1c(step1b(step1a(token.toLowerCase()))))))));
}

/**
 * 영문 텍스트를 소문자로 바꿔 낱말로 나누고, 불용어를 뺀 뒤 어간으로 바꾼다.
 * 영문자, 숫자, 작은따옴표, 하이픈, 슬래시가 낱말을 이룬다.
 * @param {string} text
 * @returns {string[]}
 */
export function tokenizeAndStem(text) {
  const out = [];
  for (const token of text.toLowerCase().split(/[^a-zA-Z0-9'\-/]+/)) {
    if (token !== "" && !STOPWORDS.has(token)) out.push(stem(token));
  }
  return out;
}
