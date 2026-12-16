/**
 * Hakimem 检索与分词算法层（1:1 复刻 meow-memory v0.33.4）。
 * - 类别路由分词：NFKC + CJK 相邻 bigram + Unicode 字母数字整词（en 模式附加 Porter 词干）
 * - BM25 × 艾宾浩斯近期权重（importance ≥ 3 或 ≥0.85×最高分豁免衰减）
 * - 每轮关键词命中打分 keywordHitScore（#122/#126 规则 D）
 * - bigram Jaccard 去重与余弦相似度查找
 */

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3005\u30fc]/u
const WORD = /[\p{L}\p{N}]/u

function classify(cp) {
  if (CJK.test(cp)) return 'cjk'
  if (WORD.test(cp)) return 'word'
  return 'skip'
}

const EN_STOPWORDS = new Set([
  'a', 'about', 'above', 'after', 'again', 'against', 'all', 'am', 'an', 'and', 'any', 'are', 'as', 'at',
  'be', 'because', 'been', 'before', 'being', 'below', 'between', 'both', 'but', 'by',
  'can', 'cannot', 'could', 'd', 'did', 'do', 'does', 'doing', 'don', 'down', 'during',
  'each', 'few', 'for', 'from', 'further', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers',
  'herself', 'him', 'himself', 'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'itself',
  'just', 'll', 'm', 'me', 'more', 'most', 'my', 'myself', 'no', 'nor', 'not', 'now',
  'of', 'off', 'on', 'once', 'only', 'or', 'other', 'ought', 'our', 'ours', 'ourselves', 'out', 'over', 'own',
  're', 's', 'same', 'she', 'should', 'so', 'some', 'such', 't', 'than', 'that', 'the', 'their', 'theirs',
  'them', 'themselves', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too',
  'under', 'until', 'up', 've', 'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while',
  'who', 'whom', 'why', 'will', 'with', 'would', 'you', 'your', 'yours', 'yourself', 'yourselves',
])

const ZH_HIT_STOPWORDS = new Set([
  '自己', '什么', '有点', '不是', '还是', '还有', '已经', '这个', '那个', '现在',
  '然后', '所以', '但是', '如果', '可以', '需要', '怎么', '继续', '时候', '地方',
  '没有', '就是', '只是', '只有', '关于', '因为', '应该', '可能', '一下', '一点',
  '直接', '开始', '最后', '接着', '其他', '其它', '当前', '以及', '并且', '或者',
  '两个', '我们', '你们', '他们', '她们', '它们',
])

const PORTER_STEP2 = {
  ational: 'ate', tional: 'tion', enci: 'ence', anci: 'ance', izer: 'ize', bli: 'ble',
  alli: 'al', entli: 'ent', eli: 'e', ousli: 'ous', ization: 'ize', ation: 'ate',
  ator: 'ate', alism: 'al', iveness: 'ive', fulness: 'ful', ousness: 'ous', aliti: 'al',
  iviti: 'ive', biliti: 'ble', logi: 'log',
}
const PORTER_STEP3 = {
  icate: 'ic', ative: '', alize: 'al', iciti: 'ic', ical: 'ic', ful: '', ness: '',
}

const CONS = '[^aeiou]'
const VOW = '[aeiouy]'
const CONS_SEQ = `${CONS}[^aeiouy]*`
const VOW_SEQ = `${VOW}[aeiou]*`
const MGR0 = new RegExp(`^(${CONS_SEQ})?${VOW_SEQ}${CONS_SEQ}`)
const MEQ1 = new RegExp(`^(${CONS_SEQ})?${VOW_SEQ}${CONS_SEQ}(${VOW_SEQ})?$`)
const MGR1 = new RegExp(`^(${CONS_SEQ})?${VOW_SEQ}${CONS_SEQ}${VOW_SEQ}${CONS_SEQ}`)
const HAS_VOWEL = new RegExp(`^(${CONS_SEQ})?${VOW}`)

export function stemEn(word) {
  let w = word
  if (w.length <= 2) return w

  if (/(ss|i)es$/.test(w)) w = w.replace(/(ss|i)es$/, '$1')
  else if (/([^s])s$/.test(w)) w = w.replace(/([^s])s$/, '$1')

  if (/eed$/.test(w)) {
    const stem = w.slice(0, -3)
    if (MGR0.test(stem)) w = w.slice(0, -1)
  } else if (/(ed|ing)$/.test(w)) {
    const stem = w.replace(/(ed|ing)$/, '')
    if (HAS_VOWEL.test(stem)) {
      w = stem
      if (/(at|bl|iz)$/.test(w)) w += 'e'
      else if (/([^aeiouylsz])\1$/.test(w)) w = w.slice(0, -1)
      else if (new RegExp(`^${CONS_SEQ}${VOW}[^aeiouwxy]$`).test(w)) w += 'e'
    }
  }

  if (/y$/.test(w)) {
    const stem = w.slice(0, -1)
    if (HAS_VOWEL.test(stem)) w = `${stem}i`
  }

  for (const [suffix, repl] of Object.entries(PORTER_STEP2)) {
    if (w.endsWith(suffix)) {
      const stem = w.slice(0, -suffix.length)
      if (MGR0.test(stem)) w = stem + repl
      break
    }
  }
  for (const [suffix, repl] of Object.entries(PORTER_STEP3)) {
    if (w.endsWith(suffix)) {
      const stem = w.slice(0, -suffix.length)
      if (MGR0.test(stem)) w = stem + repl
      break
    }
  }

  const step4 = /(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/
  if (step4.test(w)) {
    const stem = w.replace(step4, '')
    if (MGR1.test(stem)) w = stem
  } else if (/(s|t)(ion)$/.test(w)) {
    const stem = w.replace(/(s|t)(ion)$/, '$1')
    if (MGR1.test(stem)) w = stem
  }

  if (/e$/.test(w)) {
    const stem = w.slice(0, -1)
    if (MGR1.test(stem) || (MEQ1.test(stem) && !new RegExp(`^${CONS_SEQ}${VOW}[^aeiouwxy]$`).test(stem))) w = stem
  }
  if (/ll$/.test(w) && MGR1.test(w)) w = w.slice(0, -1)

  return w
}

function normalizeEn(tokens) {
  const out = []
  for (const t of tokens) {
    if (EN_STOPWORDS.has(t)) continue
    out.push(/^[a-z]+$/.test(t) ? stemEn(t) : t)
  }
  return out
}

export function tokenize(text, lang = 'zh') {
  const baseLang = String(lang || 'zh').toLowerCase().split(/[-_]/)[0]
  const cps = Array.from(String(text ?? '').normalize('NFKC'))
  const out = []
  let i = 0
  while (i < cps.length) {
    const cls = classify(cps[i])
    if (cls === 'skip') {
      i++
      continue
    }
    let j = i + 1
    while (j < cps.length && classify(cps[j]) === cls) j++
    const run = cps.slice(i, j)
    if (cls === 'cjk') {
      if (run.length >= 2) {
        for (let k = 0; k + 1 < run.length; k++) out.push(run[k] + run[k + 1])
      }
    } else {
      out.push(run.join('').toLowerCase())
    }
    i = j
  }
  return baseLang === 'en' ? normalizeEn(out) : out
}

function makeHitKeep(stopwords, lang = 'zh') {
  const expanded = new Set(stopwords)
  for (const w of stopwords) {
    for (const t of tokenize(w, lang)) expanded.add(t)
  }
  return (ts) => ts.filter((t) => t.length >= 2 && !/^\d{1,2}$/.test(t) && !ZH_HIT_STOPWORDS.has(t) && !expanded.has(t))
}

/**
 * 标识符关键词是否整词出现在用户消息里（#140）。
 * 含 ASCII 字母或数字的关键词（型号7 / X7 / db_id / 3081）且非 1~2 位纯数字/2 字母英文虚词，
 * 左右均不为 `[a-z0-9_]` 时视为强信号放行。
 */
export function identifierInQuery(keyword, query) {
  const k = String(keyword ?? '').trim().toLowerCase()
  if (k.length < 2) return false
  if (!/[a-z0-9]/.test(k)) return false
  if (/^\d{1,2}$/.test(k)) return false
  if (k.length === 2 && /^[a-z]{2}$/.test(k) && EN_STOPWORDS.has(k)) return false
  const hay = String(query ?? '').toLowerCase()
  let from = 0
  while (from <= hay.length - k.length) {
    const i = hay.indexOf(k, from)
    if (i < 0) return false
    const before = i === 0 ? '' : hay[i - 1]
    const after = i + k.length >= hay.length ? '' : hay[i + k.length]
    if (!/[a-z0-9_]/.test(before) && !/[a-z0-9_]/.test(after)) return true
    from = i + 1
  }
  return false
}

function docText(d) {
  return [d.title ?? '', d.content, ...(d.keywords ?? [])].join(' ')
}

export function recencyWeight(ageMs) {
  const days = ageMs / 86_400_000
  if (days < 1) return 1.0
  if (days < 2) return 0.9
  if (days < 4) return 0.8
  if (days < 7) return 0.65
  if (days < 15) return 0.5
  if (days < 30) return 0.35
  if (days < 60) return 0.25
  if (days < 180) return 0.15
  return 0.08
}

export const ACCESS_WEIGHT = 0.25

export function decayWeight(now, updatedAt, accessedAt) {
  const wContent = recencyWeight(Math.max(0, now - updatedAt))
  const effectiveAccess = accessedAt != null ? Math.max(updatedAt, accessedAt) : updatedAt
  const wAccess = recencyWeight(Math.max(0, now - effectiveAccess))
  return (1 - ACCESS_WEIGHT) * wContent + ACCESS_WEIGHT * wAccess
}

export function search(query, docs, opts = {}) {
  const k = opts.k ?? 5
  const now = opts.now === undefined ? Date.now() : opts.now
  const lang = opts.lang ?? 'zh'
  const q = tokenize(query, lang)
  if (q.length === 0 || docs.length === 0) return []

  const n = docs.length
  const docToks = docs.map((d) => tokenize(docText(d), lang))
  const avgdl = docToks.reduce((s, t) => s + t.length, 0) / n || 1

  const df = new Map()
  const tf = []
  for (const toks of docToks) {
    const m = new Map()
    const seen = new Set()
    for (const t of toks) {
      m.set(t, (m.get(t) ?? 0) + 1)
      if (!seen.has(t)) {
        seen.add(t)
        df.set(t, (df.get(t) ?? 0) + 1)
      }
    }
    tf.push(m)
  }

  const k1 = 1.5
  const b = 0.75
  const raw = docs.map((_, di) => {
    let s = 0
    const len = docToks[di].length
    for (const term of q) {
      const f = tf[di].get(term)
      if (!f) continue
      const idf = Math.log(1 + (n - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5))
      s += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * len) / avgdl)))
    }
    return s
  })

  const maxRaw = Math.max(...raw)
  const hits = []
  for (let di = 0; di < docs.length; di++) {
    if (raw[di] <= 0) continue
    let w = 1
    if (now !== null && docs[di].importance < 3 && !(raw[di] >= 0.85 * maxRaw)) {
      w = decayWeight(now, docs[di].updated_at, docs[di].last_accessed_at)
    }
    hits.push({
      id: docs[di].id,
      level: docs[di].level,
      title: docs[di].title,
      content: docs[di].content,
      importance: docs[di].importance,
      updated_at: docs[di].updated_at,
      score: raw[di] * w,
      ...(opts.explain === true
        ? {
            explain: {
              bm25: Math.round(raw[di] * 1000) / 1000,
              importance: docs[di].importance,
              recencyWeight: Math.round(w * 1000) / 1000,
              score: Math.round(raw[di] * w * 1000) / 1000,
            },
          }
        : {}),
    })
  }
  hits.sort((a, b) => b.score - a.score)
  return hits.slice(0, k)
}

export function keywordHitScore(query, docs, opts = {}) {
  const k = opts.k ?? 2
  const now = opts.now === undefined ? Date.now() : opts.now
  const lang = opts.lang ?? 'zh'
  const hitKeep = makeHitKeep(new Set(opts.stopwords ?? []), lang)
  const q = hitKeep(tokenize(query, lang))
  if (q.length === 0 || docs.length === 0) return []

  const kwTokCache = new Map()
  const kwTokensOf = (kw) => {
    let ts = kwTokCache.get(kw)
    if (ts === undefined) {
      ts = hitKeep(tokenize(kw, lang))
      kwTokCache.set(kw, ts)
    }
    return ts
  }

  const qTf = new Map()
  for (const t of q) qTf.set(t, (qTf.get(t) ?? 0) + 1)

  const n = docs.length
  const docToks = docs.map((d) => hitKeep(tokenize([d.content, d.title ?? ''].join(' '), lang)))
  const df = new Map()
  const tf = []
  for (const toks of docToks) {
    const m = new Map()
    const seen = new Set()
    for (const t of toks) {
      m.set(t, (m.get(t) ?? 0) + 1)
      if (!seen.has(t)) {
        seen.add(t)
        df.set(t, (df.get(t) ?? 0) + 1)
      }
    }
    tf.push(m)
  }

  const idf = (t) => Math.log(1 + (n - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5))
  const raw = docs.map((_, di) => {
    let s = 0
    for (const [t, f] of qTf) {
      if (tf[di].has(t)) s += idf(t) * f
    }
    return s
  })
  const maxRaw = Math.max(...raw)
  const out = []
  const qLen = q.length

  for (let di = 0; di < docs.length; di++) {
    if (raw[di] <= 0) continue
    let overlap = 0
    let anyLong = false
    for (const t of qTf.keys()) {
      if (tf[di].has(t)) {
        overlap++
        if (t.length >= 3) anyLong = true
      }
    }
    const kws = docs[di].keywords ?? []
    let pass
    if (kws.length > 0) {
      let kwHit = 0
      let anyIdHit = false
      for (const kw of kws) {
        if (identifierInQuery(kw, query)) {
          anyIdHit = true
          break
        }
        const ts = kwTokensOf(kw)
        if (ts.length === 0) continue
        if (ts.some((t) => qTf.has(t))) kwHit++
      }
      pass = anyIdHit || kwHit >= 2 || anyLong
    } else {
      pass = overlap >= 2 || anyLong
    }
    if (!pass) continue

    const len = docToks[di].length
    const coverage = len > 0 ? overlap / Math.min(len, qLen) : 0
    let w = 1
    if (now !== null && docs[di].importance < 3 && !(raw[di] >= 0.85 * maxRaw)) {
      w = decayWeight(now, docs[di].updated_at, docs[di].last_accessed_at)
    }
    const impW = 1 + (docs[di].importance - 1) * 0.25
    const titleHit = tokenize(docs[di].title ?? '', lang).some((t) => qTf.has(t))
    out.push({
      id: docs[di].id,
      level: docs[di].level,
      title: docs[di].title,
      content: docs[di].content,
      importance: docs[di].importance,
      updated_at: docs[di].updated_at,
      score: raw[di] * coverage * w * impW * (titleHit ? 1.2 : 1),
    })
  }
  out.sort((a, b) => b.score - a.score)
  return out.slice(0, k)
}

function tfVector(toks) {
  const m = new Map()
  for (const t of toks) m.set(t, (m.get(t) ?? 0) + 1)
  return m
}

function cosine(a, b) {
  let dot = 0
  let na = 0
  let nb = 0
  for (const v of a.values()) na += v * v
  for (const v of b.values()) nb += v * v
  if (na === 0 || nb === 0) return 0
  const [small, big] = a.size <= b.size ? [a, b] : [b, a]
  for (const [k, v] of small) {
    const w = big.get(k)
    if (w) dot += v * w
  }
  return dot / Math.sqrt(na * nb)
}

export function findSimilar(target, docs, k = 5, lang = 'zh') {
  const targetVec = tfVector(tokenize(target, lang))
  if (targetVec.size === 0) return []
  const scored = []
  for (const d of docs) {
    const v = tfVector(tokenize(docText(d), lang))
    const s = cosine(targetVec, v)
    if (s <= 0) continue
    scored.push({
      id: d.id,
      level: d.level,
      title: d.title,
      content: d.content,
      similarity: Math.round(s * 1000) / 1000,
    })
  }
  scored.sort((a, b) => b.similarity - a.similarity)
  return scored.slice(0, k)
}

export function jaccardSimilarity(a, b, lang = 'zh') {
  const sa = new Set(tokenize(a, lang))
  const sb = new Set(tokenize(b, lang))
  if (sa.size === 0 || sb.size === 0) return 0
  let inter = 0
  for (const t of sa) if (sb.has(t)) inter++
  return inter / (sa.size + sb.size - inter)
}

export function extractKeywords(content, n = 10, lang = 'zh') {
  const freq = new Map()
  for (const t of tokenize(content, lang)) {
    if (/^[0-9]+$/.test(t)) continue
    freq.set(t, (freq.get(t) ?? 0) + 1)
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([t]) => t)
}
