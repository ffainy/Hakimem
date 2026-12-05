import test from 'node:test'
import assert from 'node:assert/strict'
import { findSimilar, jaccardSimilarity, keywordHitScore, recencyWeight, search, stemEn, tokenize } from '../src/bm25.mjs'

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
