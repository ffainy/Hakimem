import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  getWorkspaceTrustState,
  hasExternalNoticeShown,
  listTrustedWorkspaces,
  markExternalNoticeShown,
  trustWorkspace,
  untrustWorkspace,
} from '../src/trust.mjs'

test('Trust gate distinguishes clean-uninitialized, untrusted pre-existing, and trusted workspaces', () => {
  const root = mkdtempSync(join(tmpdir(), 'hakimem-trust-'))
  const home = join(root, 'home')
  const cleanWs = join(root, 'clean-ws')
  const extWs = join(root, 'ext-ws')
  mkdirSync(cleanWs, { recursive: true })
  mkdirSync(join(extWs, '.hakimem'), { recursive: true })
  writeFileSync(join(extWs, '.hakimem', 'memory.db'), 'fake-db', 'utf8')

  try {
    assert.equal(getWorkspaceTrustState(null, home), 'no-workspace')
    assert.equal(getWorkspaceTrustState(cleanWs, home), 'clean-uninitialized')
    assert.equal(getWorkspaceTrustState(extWs, home), 'untrusted')

    assert.equal(hasExternalNoticeShown(extWs, home), false)
    markExternalNoticeShown(extWs, home)
    assert.equal(hasExternalNoticeShown(extWs, home), true)
    assert.equal(getWorkspaceTrustState(extWs, home), 'untrusted')

    assert.equal(trustWorkspace(extWs, 'manual-trust', home), true)
    assert.equal(getWorkspaceTrustState(extWs, home), 'trusted')
    assert.equal(listTrustedWorkspaces(home).length, 1)

    assert.equal(untrustWorkspace(extWs, home), true)
    assert.equal(getWorkspaceTrustState(extWs, home), 'untrusted')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
