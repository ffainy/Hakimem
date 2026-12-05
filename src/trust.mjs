/**
 * 工作区记忆库信任门注册表（存于 HAKIMEM_HOME，外部仓库不可伪造）。
 */

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  atomicWriteFile,
  getHakimemHome,
  normalizePathKey,
  trustedDir,
  workspaceDbPath,
  workspaceDirPath,
} from './paths.mjs'

const CREATION_DIR_IGNORE = new Set([
  'memory.db',
  'memory.db-wal',
  'memory.db-shm',
  'memory.db.tmp',
  'dream-debug.log',
])

function markerPath(wsRoot, home = getHakimemHome()) {
  const hash = createHash('sha256').update(normalizePathKey(wsRoot)).digest('hex')
  return join(trustedDir(home), `${hash}.json`)
}

function readMarker(wsRoot, home = getHakimemHome()) {
  try {
    const raw = JSON.parse(readFileSync(markerPath(wsRoot, home), 'utf8'))
    if (!raw || typeof raw !== 'object' || typeof raw.path !== 'string') return undefined
    return raw
  } catch {
    return undefined
  }
}

function writeMarker(wsRoot, marker, home = getHakimemHome()) {
  atomicWriteFile(markerPath(wsRoot, home), JSON.stringify(marker, null, 2))
}

/**
 * 判定当前工作区信任状态：
 * - 'no-workspace'
 * - 'trusted'
 * - 'clean-uninitialized' (.hakimem 不存在或为空目录，可安全懒创建)
 * - 'untrusted' (存在预置文件/memory.db 且不在本机信任列表)
 */
export function getWorkspaceTrustState(wsRoot, home = getHakimemHome()) {
  if (!wsRoot) return 'no-workspace'
  const marker = readMarker(wsRoot, home)
  if (marker && typeof marker.trustedAt === 'number') return 'trusted'

  const dir = workspaceDirPath(wsRoot)
  if (!existsSync(dir)) return 'clean-uninitialized'

  try {
    const entries = readdirSync(dir)
    if (entries.length === 0 && !existsSync(workspaceDbPath(wsRoot))) {
      return 'clean-uninitialized'
    }
    return 'untrusted'
  } catch {
    return 'untrusted'
  }
}

export function isTrustedWorkspace(wsRoot, home = getHakimemHome()) {
  return getWorkspaceTrustState(wsRoot, home) === 'trusted'
}

export function trustWorkspace(wsRoot, source = 'manual-trust', home = getHakimemHome()) {
  if (!wsRoot) return false
  try {
    const existing = readMarker(wsRoot, home)
    if (existing && typeof existing.trustedAt === 'number') return true
    writeMarker(
      wsRoot,
      {
        ...existing,
        path: wsRoot,
        normalizedPath: normalizePathKey(wsRoot),
        trustedAt: Date.now(),
        trustedSource: source,
      },
      home,
    )
    return true
  } catch {
    return false
  }
}

export function untrustWorkspace(wsRoot, home = getHakimemHome()) {
  if (!wsRoot) return false
  try {
    const file = markerPath(wsRoot, home)
    if (existsSync(file)) rmSync(file, { force: true })
    return true
  } catch {
    return false
  }
}

export function registerCreatedWorkspace(wsRoot, home = getHakimemHome()) {
  if (!wsRoot) return false
  if (isTrustedWorkspace(wsRoot, home)) return true
  try {
    const dir = workspaceDirPath(wsRoot)
    if (existsSync(dir)) {
      for (const entry of readdirSync(dir)) {
        if (!CREATION_DIR_IGNORE.has(entry)) return false
      }
    }
    return trustWorkspace(wsRoot, 'created-empty', home)
  } catch {
    return false
  }
}

export function hasExternalNoticeShown(wsRoot, home = getHakimemHome()) {
  if (!wsRoot) return true
  return typeof readMarker(wsRoot, home)?.noticedAt === 'number'
}

export function markExternalNoticeShown(wsRoot, home = getHakimemHome()) {
  if (!wsRoot) return
  try {
    const existing = readMarker(wsRoot, home)
    if (!existing) {
      writeMarker(wsRoot, { path: wsRoot, normalizedPath: normalizePathKey(wsRoot), noticedAt: Date.now() }, home)
    } else if (typeof existing.noticedAt !== 'number') {
      writeMarker(wsRoot, { ...existing, noticedAt: Date.now() }, home)
    }
  } catch {
    /* ignore */
  }
}

export function hasFirstCreateNoticeShown(wsRoot, home = getHakimemHome()) {
  if (!wsRoot) return true
  return typeof readMarker(wsRoot, home)?.firstCreateNoticedAt === 'number'
}

export function markFirstCreateNoticeShown(wsRoot, home = getHakimemHome()) {
  if (!wsRoot) return
  try {
    const existing = readMarker(wsRoot, home)
    if (!existing) {
      writeMarker(
        wsRoot,
        { path: wsRoot, normalizedPath: normalizePathKey(wsRoot), firstCreateNoticedAt: Date.now() },
        home,
      )
    } else if (typeof existing.firstCreateNoticedAt !== 'number') {
      writeMarker(wsRoot, { ...existing, firstCreateNoticedAt: Date.now() }, home)
    }
  } catch {
    /* ignore */
  }
}

export function listTrustedWorkspaces(home = getHakimemHome()) {
  const dir = trustedDir(home)
  if (!existsSync(dir)) return []
  const out = []
  try {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.json')) continue
      try {
        const parsed = JSON.parse(readFileSync(join(dir, f), 'utf8'))
        if (parsed && typeof parsed.trustedAt === 'number' && typeof parsed.path === 'string') {
          out.push(parsed)
        }
      } catch {
        /* ignore corrupt file */
      }
    }
  } catch {
    return []
  }
  return out.sort((a, b) => b.trustedAt - a.trustedAt)
}
