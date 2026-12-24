import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildFirstTurnSnapshot } from '../src/inject.mjs'
import { DEFAULT_LANG, detectSystemLang, normalizeLang, resolvePromptLang } from '../src/i18n.mjs'
import { loadConfig, PLUGIN_ROOT } from '../src/paths.mjs'
import { keyedValue, loadPromptText, promptFallbackLangs, resolveSlotText } from '../src/prompts.mjs'
import { buildReflectPrompt } from '../src/reflect.mjs'
import { isGlobalProject } from '../src/scope.mjs'
import { recordLatestContext } from '../src/session.mjs'
import { HakimemStore } from '../src/store.mjs'
import { formatDurationSpan } from '../src/time.mjs'
import { createMemoryTools } from '../src/tools.mjs'

function parseKeyed(raw) {
  const map = new Map()
  let currentKey = null
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue
    if (line.startsWith('- ')) {
      const sep = line.indexOf(': ', 2)
      if (sep !== -1) {
        currentKey = line.slice(2, sep).trim()
        map.set(currentKey, line.slice(sep + 2))
        continue
      }
    }
    if (currentKey !== null && line.startsWith('  ')) {
      map.set(currentKey, `${map.get(currentKey)}\n${line.slice(2)}`)
    }
  }
  return map
}

function placeholders(text) {
  return [...new Set([...text.matchAll(/\{([A-Za-z0-9_.-]+)\}/g)].map((m) => m[1]))].sort()
}

test('i18n language normalization, auto detection, and env override', () => {
  assert.equal(DEFAULT_LANG, 'zh')
  assert.equal(normalizeLang('en-US'), 'en')
  assert.equal(normalizeLang('EN_gb'), 'en')
  assert.equal(normalizeLang('zh_CN'), 'zh')
  assert.equal(normalizeLang('ZH-Hans-CN'), 'zh')
  assert.equal(normalizeLang('English'), 'en')
  assert.equal(normalizeLang(''), 'zh')
  assert.equal(normalizeLang('../../etc/passwd'), 'etcpasswd')

  assert.equal(resolvePromptLang('en', {}), 'en')
  assert.equal(resolvePromptLang('zh', { HAKIMEM_PROMPT_LANG: 'en-US' }), 'en')
  assert.equal(resolvePromptLang('en', { HAKIMEM_PROMPT_LANG: 'zh-CN' }), 'zh')
  assert.equal(resolvePromptLang(undefined, {}), 'zh')
  assert.equal(resolvePromptLang('auto', { LANG: 'en_US.UTF-8' }), 'en')
  assert.equal(resolvePromptLang('auto', { HAKIMEM_PROMPT_LANG: 'auto', LANG: 'en_US.UTF-8' }), 'en')
  assert.equal(detectSystemLang({ LANG: 'zh_CN.UTF-8' }), 'zh')
  assert.equal(detectSystemLang({ LANG: 'en@boldquot' }), 'en')
  assert.equal(detectSystemLang({ LANG: 'zh@hans' }), 'zh')
  assert.equal(resolvePromptLang('auto', { LANG: 'en@boldquot' }), 'en')
  assert.equal(resolvePromptLang('en', { HAKIMEM_PROMPT_LANG: 'C' }), 'en')
  assert.equal(resolvePromptLang('en', { HAKIMEM_PROMPT_LANG: 'POSIX' }), 'en')
  assert.equal(resolvePromptLang('en', { HAKIMEM_PROMPT_LANG: 'C', HAKIMEM_LANG: 'zh' }), 'zh')
})

test('prompt language packs stay complete and placeholder-compatible', () => {
  const promptsRoot = join(PLUGIN_ROOT, 'prompts')
  const langs = readdirSync(promptsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
  assert.ok(langs.includes('zh'))
  assert.ok(langs.includes('en'))

  const zhDir = join(promptsRoot, 'zh')
  const zhFiles = readdirSync(zhDir).filter((f) => f.endsWith('.md')).sort()
  for (const lang of langs) {
    const dir = join(promptsRoot, lang)
    const files = readdirSync(dir).filter((f) => f.endsWith('.md')).sort()
    assert.deepEqual(files, zhFiles, `${lang} pack must mirror zh slots`)
    for (const file of files) {
      const text = readFileSync(join(dir, file), 'utf8')
      if (lang !== 'zh') {
        assert.doesNotMatch(text, /[\u4e00-\u9fff]/, `${lang}/${file} should not contain CJK characters`)
      }
    }
  }

  for (const slot of ['labels', 'tools']) {
    const zhMap = parseKeyed(readFileSync(join(zhDir, `${slot}.md`), 'utf8'))
    for (const lang of langs) {
      const map = parseKeyed(readFileSync(join(promptsRoot, lang, `${slot}.md`), 'utf8'))
      assert.deepEqual([...map.keys()].sort(), [...zhMap.keys()].sort(), `${lang}/${slot}.md key parity`)
      for (const key of zhMap.keys()) {
        assert.deepEqual(placeholders(map.get(key)), placeholders(zhMap.get(key)), `${lang}/${slot}.md key "${key}" placeholders`)
      }
    }
  }

  for (const file of zhFiles.filter((f) => f !== 'labels.md' && f !== 'tools.md')) {
    const expected = placeholders(readFileSync(join(zhDir, file), 'utf8'))
    for (const lang of langs) {
      const actual = placeholders(readFileSync(join(promptsRoot, lang, file), 'utf8'))
      assert.deepEqual(actual, expected, `${lang}/${file} placeholders`)
    }
  }
})

test('prompt loader normalizes locale, falls back per file/key, and reads en pack', () => {
  assert.deepEqual(promptFallbackLangs('en-US'), ['en', 'zh'])
  assert.deepEqual(promptFallbackLangs('fr-FR'), ['fr', 'zh'])
  assert.equal(keyedValue('labels', 'project.global', 'en'), 'global')
  assert.equal(keyedValue('labels', 'inject.title', 'en-US'), '===== Long-term Memory =====')
  assert.equal(keyedValue('labels', 'project.global', 'fr'), '全局')
  assert.equal(keyedValue('labels', 'list.separator', 'en'), ', ')
  assert.equal(keyedValue('labels', 'list.semicolon', 'en'), '; ')
  assert.match(loadPromptText('reflect-preinvocation', 'fr'), /记忆反思旁白提醒/)
  assert.match(resolveSlotText('first-create-notice', { dbPath: '/tmp/demo.db' }, 'en'), /\/tmp\/demo\.db/)
  assert.match(resolveSlotText('reflect-preinvocation', { projectList: 'demo' }, 'en'), /existing projects: demo/)
})

test('loadConfig resolves promptLang with config, auto and env precedence', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-i18n-cfg-'))
  try {
    assert.equal(loadConfig(root, {}).promptLang, 'zh')
    writeFileSync(join(root, 'config.json'), JSON.stringify({ promptLang: 'en-US' }), 'utf8')
    assert.equal(loadConfig(root, {}).promptLang, 'en')
    assert.equal(loadConfig(root, { HAKIMEM_PROMPT_LANG: 'zh' }).promptLang, 'zh')
    writeFileSync(join(root, 'config.json'), JSON.stringify({ promptLang: 'auto' }), 'utf8')
    assert.equal(loadConfig(root, { LANG: 'en_US.UTF-8' }).promptLang, 'en')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('English promptLang drives tool descriptions, replies, injection and dream output', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-i18n-en-'))
  const home = join(root, 'home')
  const ws = join(root, 'ws')
  mkdirSync(join(ws, '.git'), { recursive: true })
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'config.json'), JSON.stringify({ promptLang: 'en' }), 'utf8')
  recordLatestContext(home, { conversationId: 'conv-i18n-en', wsRoot: ws, cwd: ws, workspacePaths: [ws] })
  const store = new HakimemStore({ home })
  try {
    const tools = new Map(createMemoryTools(store, { getRoots: () => [ws] }).map((t) => [t.name, t]))
    for (const t of tools.values()) {
      assert.doesNotMatch(`${t.description} ${JSON.stringify(t.inputSchema)}`, /[\u4e00-\u9fff]/, `${t.name} spec`)
    }

    const remember = tools.get('memory_remember')
    await assert.rejects(
      () => remember.execute({ project: 'global', importance: 2 }),
      /content is required/,
    )

    const rGlobal = await remember.execute({
      level: 'user',
      project: 'global',
      content: 'Prefers concise replies in English',
      keywords: ['concise', 'english', 'preference'],
      importance: 3,
    })
    assert.match(rGlobal, /✅ Memory saved \(global \| user/)
    assert.match(rGlobal, /No need to call this tool again/)

    const rWs = await remember.execute({
      level: 'project',
      subcategory: 'decisions',
      project: 'hakimem',
      content: 'Uses Node 25 built-in node:sqlite with zero dependencies',
      keywords: ['sqlite', 'zero-dependency', 'architecture', 'Node25'],
      importance: 3,
    })
    assert.match(rWs, /\(workspace \| project/)
    const idMatch = rWs.match(/id=([0-9a-z-]+)/)
    assert.ok(idMatch)
    const wsId = idMatch[1]

    const search = tools.get('memory_search')
    const searchRes = await search.execute({ query: 'sqlite architecture', level: 'project', explain: true })
    assert.match(searchRes, new RegExp(wsId))
    assert.match(searchRes, /About:/)
    assert.match(searchRes, /bm25=/)
    await assert.rejects(() => search.execute({ query: '' }), /query is required/)

    const readRes = await tools.get('memory_read').execute({ id: wsId })
    assert.match(readRes, /Last updated:/)
    assert.match(readRes, /Project: hakimem/)
    assert.match(readRes, /Keywords:/)

    const updRes = await tools.get('memory_update').execute({ id: wsId, importance: 4 })
    assert.match(updRes, /✅ Updated \(workspace \| project/)

    const projRes = await tools.get('memory_project').execute({ project: 'hakimem' })
    assert.match(projRes, /\[Project: hakimem\]/)
    assert.match(projRes, /Technical Decisions/)
    assert.match(projRes, /Global DB:/)

    const prep = await tools.get('memory_dream').execute({ action: 'prepare' })
    assert.match(prep, /Memory Consolidation Task \(dream\)/)
    assert.match(prep, /Round 1\//)
    assert.doesNotMatch(prep, /[\u4e00-\u9fff]/)

    const snapshot = buildFirstTurnSnapshot(store, ws, 'conv-i18n-snap', { now: Date.now() })
    assert.ok(snapshot)
    assert.match(snapshot.text, /===== Long-term Memory =====/)
    assert.match(snapshot.text, /About the user/)
    assert.match(snapshot.text, /Current workspace root:/)
    assert.doesNotMatch(snapshot.text, /[\u4e00-\u9fff]/)

    const reflectPrompt = buildReflectPrompt(store, ws, { mode: 'preinvocation' })
    assert.match(reflectPrompt, /^\[hakimem-reflect\]/)
    assert.doesNotMatch(reflectPrompt, /[\u4e00-\u9fff]/)

    assert.equal(formatDurationSpan(90 * 60_000, 'en'), '1h 30m')
    assert.equal(formatDurationSpan(30 * 1000, 'en'), 'less than 1 minute')

    assert.equal(isGlobalProject('global', 'zh'), true)
    assert.equal(isGlobalProject('全局', 'en'), true)

    const finish = await tools.get('memory_dream').execute({ action: 'finish', summary: 'test' })
    assert.match(finish, /Dream sealed/)

    const backup = await tools.get('memory_status').execute({ action: 'backup' })
    assert.match(backup, /Incremental backup result:/)
  } finally {
    store.closeAll()
    rmSync(root, { recursive: true, force: true })
  }
})
