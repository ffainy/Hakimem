import test from 'node:test'
import assert from 'node:assert/strict'
import { ACCESS_WEIGHT, decayWeight, findSimilar, identifierInQuery, jaccardSimilarity, keywordHitScore, recencyWeight, search, stemEn, tokenize } from '../src/bm25.mjs'

test('tokenize handles CJK bigrams and EN Porter stemming', () => {
  assert.deepEqual(tokenize('记忆系统', 'zh'), ['记忆', '忆系', '系统'])
  assert.equal(stemEn('caching'), 'cach')
  const enToks = tokenize('The caching layers are running fast', 'en')
  assert.ok(!enToks.includes('the'))
  assert.ok(enToks.includes('cach'))
  assert.ok(enToks.includes('run'))
})

test('search applies Ebbinghaus decay while exempting importance>=3', () => {
  const now = Date.now()
  const oldMs = now - 200 * 86_400_000
  const docs = [
    { id: '1', level: 'fact', title: null, content: 'SQLite WAL 并发配置 额外无关长句填充词降低分值比例', keywords: ['SQLite'], importance: 1, created_at: oldMs, updated_at: oldMs },
    { id: '2', level: 'rules', title: null, content: 'SQLite WAL 备份规范', keywords: ['SQLite', 'WAL'], importance: 3, created_at: oldMs, updated_at: oldMs },
    { id: '3', level: 'fact', title: null, content: 'SQLite WAL 规范说明 SQLite WAL', keywords: ['SQLite', 'WAL'], importance: 1, created_at: now, updated_at: now },
  ]
  const hits = search('SQLite WAL', docs, { k: 3, now, explain: true })
  const h1 = hits.find((h) => h.id === '1')
  const h2 = hits.find((h) => h.id === '2')
  assert.ok(h1 && h2)
  assert.equal(h2.explain.recencyWeight, 1)
  assert.ok(h1.explain.recencyWeight < 0.2)
  assert.ok(recencyWeight(200 * 86_400_000) < 0.1)
})

test('keywordHitScore enforces Rule D (2+ keywords or 3+ char identifier)', () => {
  const now = Date.now()
  // keywordHitScore 约定 caller 将 keywords 串放在 doc.content 中
  const docs = [
    { id: 'hit-kw', level: 'lesson', title: null, content: '端口 协议 鉴权 超时', keywords: ['端口', '协议', '鉴权', '超时'], importance: 2, created_at: now, updated_at: now },
    { id: 'hit-id', level: 'fact', title: null, content: '3081 服务', keywords: ['3081', '服务'], importance: 1, created_at: now, updated_at: now },
    { id: 'noise', level: 'fact', title: null, content: '天气 测试', keywords: ['天气', '测试'], importance: 1, created_at: now, updated_at: now },
  ]
  const hits1 = keywordHitScore('请排查端口超时和鉴权问题', docs, { k: 2, now })
  assert.equal(hits1.length, 1)
  assert.equal(hits1[0].id, 'hit-kw')

  const hits2 = keywordHitScore('为什么 3081 连不上', docs, { k: 2, now })
  assert.equal(hits2.length, 1)
  assert.equal(hits2[0].id, 'hit-id')

  assert.ok(jaccardSimilarity('记忆插件采用双库隔离架构', '记忆插件采用双库隔离架构设计') > 0.7)
  const sim = findSimilar('端口 鉴权 超时', docs, 2)
  assert.equal(sim[0].id, 'hit-kw')
})

test('identifierInQuery and keywordHitScore handle mixed/short identifiers with underscore boundaries', () => {
  assert.equal(identifierInQuery('型号7', '请排查型号7异常'), true)
  assert.equal(identifierInQuery('X7', '兼容 X7-Pro 协议'), true)
  assert.equal(identifierInQuery('X7', '兼容 X70 协议'), false)
  assert.equal(identifierInQuery('7', '第 7 步'), false)
  assert.equal(identifierInQuery('db', '检查 my_db_config 配置'), false)
  assert.equal(identifierInQuery('db_id', '传入 db_id 参数'), true)
  assert.equal(identifierInQuery('db_id', '传入 my_db_id 参数'), false)
  assert.equal(identifierInQuery('in', 'put it in box'), false)
  assert.equal(identifierInQuery('测试', '这是一次压力测试'), false)

  const now = Date.now()
  const docs = [
    { id: 'id-m7', level: 'fact', title: null, content: '型号7 适配说明', keywords: ['型号7'], importance: 1, created_at: now, updated_at: now },
    { id: 'id-x7', level: 'fact', title: null, content: 'X7 协议', keywords: ['X7'], importance: 1, created_at: now, updated_at: now },
    { id: 'id-db', level: 'fact', title: null, content: 'db_id 主键规范', keywords: ['db_id'], importance: 1, created_at: now, updated_at: now },
    { id: 'id-cn', level: 'fact', title: null, content: '测试', keywords: ['测试'], importance: 1, created_at: now, updated_at: now },
  ]

  assert.deepEqual(keywordHitScore('型号7 报错怎么办', docs, { k: 5, now }).map((h) => h.id), ['id-m7'])
  assert.deepEqual(keywordHitScore('看看 X7-Pro 能不能过', docs, { k: 5, now }).map((h) => h.id), ['id-x7'])
  assert.deepEqual(keywordHitScore('看看 X70 能不能过', docs, { k: 5, now }), [])
  assert.deepEqual(keywordHitScore('需要 db_id 吗', docs, { k: 5, now }).map((h) => h.id), ['id-db'])
  assert.deepEqual(keywordHitScore('做一次压力测试', docs, { k: 5, now }), [])
})

test('decayWeight applies 75% content age + 25% access age and stops stale hit self-reinforcement', () => {
  assert.equal(ACCESS_WEIGHT, 0.25)
  const now = 1_800_000_000_000
  const ninetyDaysAgo = now - 90 * 86_400_000
  const tenDaysAgo = now - 10 * 86_400_000

  // 90-day old content (recency 0.15) accessed just now (recency 1.0) => 0.75*0.15 + 0.25*1.0 = 0.3625
  assert.ok(Math.abs(decayWeight(now, ninetyDaysAgo, now) - 0.3625) < 1e-9)
  // Freshly updated content with stale access timestamp clamps access >= updatedAt => 1.0
  assert.equal(decayWeight(now, now, ninetyDaysAgo), 1.0)
  // Never accessed => falls back to updatedAt
  assert.equal(decayWeight(now, now, null), 1.0)

  const docs = [
    {
      id: 'anchor',
      level: 'fact',
      title: null,
      content: '缓存策略 本地内存 缓存策略 本地内存 缓存策略 本地内存',
      keywords: ['缓存策略', '本地内存'],
      importance: 1,
      created_at: now,
      updated_at: now,
      last_accessed_at: null,
    },
    {
      id: 'old-hot',
      level: 'fact',
      title: null,
      content: '缓存策略采用本地内存 其他冗余说明词降低相关度',
      keywords: ['缓存策略'],
      importance: 1,
      created_at: ninetyDaysAgo,
      updated_at: ninetyDaysAgo,
      last_accessed_at: now,
    },
    {
      id: 'new-cold',
      level: 'fact',
      title: null,
      content: '缓存策略采用本地内存 其他冗余说明词降低相关度',
      keywords: ['缓存策略'],
      importance: 1,
      created_at: tenDaysAgo,
      updated_at: tenDaysAgo,
      last_accessed_at: null,
    },
  ]
  const hits = search('缓存策略 本地内存', docs, { k: 3, now, explain: true })
  const idxNew = hits.findIndex((h) => h.id === 'new-cold')
  const idxOld = hits.findIndex((h) => h.id === 'old-hot')
  assert.ok(idxNew >= 0 && idxOld >= 0 && idxNew < idxOld)
  assert.ok(hits[idxNew].score > hits[idxOld].score)
})
