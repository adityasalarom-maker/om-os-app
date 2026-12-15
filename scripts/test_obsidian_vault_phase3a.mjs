#!/usr/bin/env node
/**
 * ॐ Om Knowledge OS — Notes Studio Pro: TASK-30 Phase 3A Verification Suite
 * (Node VM Mock Handle Tests & Static Source Guardrails — Real Browser & NTFS tests remain separate)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = path.join(rootDir, 'public', 'notes-studio-pro.html');
const html = await fs.readFile(htmlPath, 'utf8');

const marker = '/* ==========================================================================\n   NOTES STUDIO PRO — OBSIDIAN VAULT ADAPTER & MANAGER (WP-2)';
const startIdx = html.indexOf(marker);
assert.notEqual(startIdx, -1, 'Module C block exists in notes-studio-pro.html');
const endIdx = html.indexOf('</script>', startIdx);
assert.notEqual(endIdx, -1, 'Module C script end boundary found');

const moduleCode = html.slice(startIdx, endIdx);

// Static Source & Scope Guardrails: Zero live DB / eval / Hard Delete leakage in Module C
assert.equal(moduleCode.includes('OmKnowledgeOS_DB'), false, 'Zero OmKnowledgeOS_DB reference');
assert.equal(moduleCode.includes('om_notes_studio_pro_local_vault_v1'), false, 'Zero live Workbench localStorage reference');
assert.equal(moduleCode.includes('om_os_notes_pro_vault_db'), false, 'Zero live Projects IndexedDB reference');
assert.equal(/\beval\s*\(/.test(moduleCode), false, 'No eval() in Module C');
assert.equal(/\bnew\s+Function\s*\(/.test(moduleCode), false, 'No new Function() in Module C');
assert.equal(/hard[_-]?delete|purgeVault/i.test(moduleCode), false, 'Zero Hard Delete / purge implementation in Module C');

// DOM Landmark Guardrails for Phase 3A banners
assert.match(
  html,
  /id="obsNestedVaultBanner"[^>]*data-ag-id="ObsidianVaultManager_Banner_NestedVaultAlert"/,
  'Nested vault banner includes canonical data-ag-id'
);
assert.match(
  html,
  /id="obsRecoveryBanner"[^>]*data-ag-id="ObsidianVaultManager_Banner_RecoveryStatus"/,
  'Recovery status banner includes canonical data-ag-id'
);

function createMockDirHandle(initialTree = {}, permState = { read: 'granted', readwrite: 'granted' }, hooks = {}) {
  const tree = initialTree;
  function makeFileHandle(parentObj, fileName, fullRel) {
    return {
      kind: 'file',
      name: fileName,
      async getFile() {
        if (typeof hooks.onReadFile === 'function') hooks.onReadFile(fullRel);
        if (hooks.throwOnReadRel && hooks.throwOnReadRel === fullRel) {
          throw new Error(`Simulated read failure on ${fullRel}`);
        }
        let text = parentObj[fileName];
        if (hooks.corruptNextReadRel === fullRel) {
          hooks.corruptNextReadRel = null;
          text = 'CORRUPTED_READBACK';
        }
        return {
          size: Buffer.byteLength(text, 'utf8'),
          async text() { return text; }
        };
      },
      async createWritable() {
        let buffer = '';
        let closed = false;
        return {
          async write(chunk) { buffer += String(chunk); },
          async close() {
            if (closed) return;
            closed = true;
            parentObj[fileName] = buffer;
            if (typeof hooks.onWriteClose === 'function') hooks.onWriteClose(fullRel, buffer);
          },
          async abort() { buffer = ''; }
        };
      }
    };
  }
  function makeDirHandle(dirObj, dirName = 'Test_Obsidian_Vault', dirPrefix = '') {
    return {
      kind: 'directory',
      name: dirName,
      async queryPermission({ mode }) { return permState[mode] || 'denied'; },
      async requestPermission({ mode }) { return permState[mode] || 'denied'; },
      async *entries() {
        if (dirPrefix && Array.isArray(hooks.traversedDirs)) hooks.traversedDirs.push(dirPrefix);
        for (const [k, v] of Object.entries(dirObj)) {
          const childRel = dirPrefix ? `${dirPrefix}/${k}` : k;
          if (typeof v === 'string') yield [k, makeFileHandle(dirObj, k, childRel)];
          else yield [k, makeDirHandle(v, k, childRel)];
        }
      },
      async getDirectoryHandle(name, { create = false } = {}) {
        const childRel = dirPrefix ? `${dirPrefix}/${name}` : name;
        if (!(name in dirObj)) {
          if (!create) throw new Error(`Directory not found: ${name}`);
          dirObj[name] = {};
        }
        if (typeof dirObj[name] === 'string') throw new Error(`Not a directory: ${name}`);
        return makeDirHandle(dirObj[name], name, childRel);
      },
      async getFileHandle(name, { create = false } = {}) {
        const childRel = dirPrefix ? `${dirPrefix}/${name}` : name;
        if (!(name in dirObj)) {
          if (!create) throw new Error(`File not found: ${name}`);
          dirObj[name] = '';
        }
        if (typeof dirObj[name] !== 'string') throw new Error(`Not a file: ${name}`);
        return makeFileHandle(dirObj, name, childRel);
      },
      async removeEntry(name) {
        if (!(name in dirObj)) throw new Error(`Entry not found: ${name}`);
        delete dirObj[name];
      }
    };
  }
  return { handle: makeDirHandle(tree), tree, permState, hooks };
}

function makeFakeElement(id) {
  const listeners = new Map();
  let _innerHTML = '';
  const el = {
    id,
    value: '',
    textContent: '',
    hidden: false,
    disabled: false,
    className: '',
    children: [],
    dataset: {},
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      toggle(c, force) { force ? this.set.add(c) : this.set.delete(c); },
      contains(c) { return this.set.has(c); }
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    async click() {
      for (const fn of (listeners.get('click') || [])) await fn({ preventDefault() {} });
    },
    async trigger(ev, payload = {}) {
      for (const fn of (listeners.get(ev) || [])) await fn(payload);
    },
    appendChild(child) { this.children.push(child); }
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return _innerHTML; },
    set(v) { _innerHTML = String(v); el.children = []; }
  });
  return el;
}

function loadModuleInVm({ enableCrypto = true, initialLocalStorage = {}, persistedHandle = null } = {}) {
  const storeMem = new Map(Object.entries(initialLocalStorage));
  const elements = new Map();
  for (const id of [
    'obsStatePill', 'obsStatusBanner', 'obsNestedVaultBanner', 'obsRecoveryBanner',
    'obsCapabilitySummary', 'obsConnectBtn', 'obsRequestPermBtn', 'obsRefreshBtn',
    'obsNewTestNoteBtn', 'obsWebkitDirInput', 'obsFileList', 'obsFileCount',
    'obsVaultNameLabel', 'obsActiveFileLabel', 'obsPathInput', 'obsSectionTypeSelect',
    'obsLegacyTypeInput', 'obsBodyInput', 'obsSaveBtn', 'obsSaveConflictCopyBtn',
    'obsExportStagedBtn'
  ]) {
    elements.set(id, makeFakeElement(id));
  }
  const fakeIndexedDb = persistedHandle ? {
    open() {
      const req = { onupgradeneeded: null, onsuccess: null, onerror: null, result: null };
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore() {},
        transaction() {
          return {
            objectStore() {
              return {
                get() {
                  const getReq = { onsuccess: null, onerror: null, result: persistedHandle };
                  queueMicrotask(() => getReq.onsuccess && getReq.onsuccess());
                  return getReq;
                }
              };
            }
          };
        }
      };
      req.result = db;
      queueMicrotask(() => req.onsuccess && req.onsuccess());
      return req;
    }
  } : undefined;
  const context = vm.createContext({
    crypto: enableCrypto ? webcrypto : undefined,
    indexedDB: fakeIndexedDb,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    localStorage: {
      getItem: (k) => (storeMem.has(k) ? storeMem.get(k) : null),
      setItem: (k, v) => { storeMem.set(k, String(v)); },
      removeItem: (k) => { storeMem.delete(k); }
    },
    window: { isSecureContext: true },
    document: {
      readyState: 'complete',
      createElement: () => makeFakeElement('tmp'),
      getElementById: (id) => elements.get(id) || null,
      addEventListener: () => {}
    },
    Blob: class {},
    URL: { createObjectURL: () => '', revokeObjectURL: () => {} }
  });
  vm.runInContext(moduleCode, context, { filename: 'wp3-phase3a-vault.js' });
  return { api: context.window.__OmObsidian, elements };
}

const { api } = loadModuleInVm({ enableCrypto: true });
assert.ok(api, '__OmObsidian API exported');

async function sha256(text) {
  return api.computeStrictSha256(text);
}

// =========================================================================
// 1. Windows-safe path validation & reserved names
// =========================================================================
for (const reserved of ['CON', 'con.md', 'PRN.txt', 'AUX', 'nul.md', 'COM1', 'com9.json', 'LPT1', 'lpt4.md']) {
  assert.throws(
    () => api.normalizeLexicalVaultPath(`Notes Studio Pro/01-Workbench/Notes/${reserved}`),
    (err) => err?.code === 'RESERVED_WINDOWS_NAME',
    `Rejects Windows reserved device name: ${reserved}`
  );
}
for (const unsafeSeg of ['bad<name.md', 'bad>name.md', 'bad:name.md', 'bad"name.md', 'bad|name.md', 'bad?name.md', 'bad*name.md', 'trailing-dot.', 'trailing-space ']) {
  assert.throws(
    () => api.normalizeLexicalVaultPath(`Notes/${unsafeSeg}`),
    (err) => err?.code === 'INVALID_WINDOWS_NAME',
    `Rejects Windows-unsafe filename: ${unsafeSeg}`
  );
}
for (const badPath of ['../secret.md', 'Notes/./a.md', '//server/share/x.md', '/abs/file.md', 'C:\\Windows\\win.ini', 'a\0b.md']) {
  assert.throws(() => api.normalizeLexicalVaultPath(badPath), /violation|Invalid path/, `Rejects traversal/UNC/drive/null path: ${badPath}`);
}

// =========================================================================
// 2. Correction A — Tier A pruning, direct/staged path blocks, Tier B allowlists
// =========================================================================
for (const protectedUserPath of [
  '.obsidian/app.json',
  'Notes Studio Pro/00-System/vault-manifest.json',
  'Notes Studio Pro/00-System/operation-log.jsonl',
  'Notes Studio Pro/90-Recovery/Transactions/op_1234/mirror.md'
]) {
  assert.throws(
    () => api.normalizeUserVaultRelPath(protectedUserPath),
    (err) => err?.code === 'PROTECTED_SYSTEM_PATH',
    `Tier A blocks user path: ${protectedUserPath}`
  );
  // Also blocked via direct user readVaultFileDirect and writeVaultFileVerified defaults
  const tmpMock = createMockDirHandle({
    '.obsidian': { 'app.json': '{}' },
    'Notes Studio Pro': {
      '00-System': { 'vault-manifest.json': '{}', 'operation-log.jsonl': '' },
      '90-Recovery': { 'Transactions': { 'op_1234': { 'mirror.md': 'secret mirror' } } }
    }
  });
  await assert.rejects(
    () => api.readVaultFileDirect(tmpMock.handle, protectedUserPath),
    (e) => e?.code === 'PROTECTED_SYSTEM_PATH',
    `readVaultFileDirect enforces Tier A on: ${protectedUserPath}`
  );
  await assert.rejects(
    () => api.writeVaultFileVerified(tmpMock.handle, protectedUserPath, 'overwrite', null),
    (e) => e?.code === 'PROTECTED_SYSTEM_PATH',
    `writeVaultFileVerified default enforces Tier A on: ${protectedUserPath}`
  );
}

// Staged read-only normalization blocks protected paths with or without wrapper dir prefix
assert.equal(api.normalizeStagedRelativePath('VaultRoot/Notes Studio Pro/01-Workbench/Notes/n.md'), 'Notes Studio Pro/01-Workbench/Notes/n.md');
for (const badStaged of [
  'VaultRoot/.obsidian/app.json',
  'VaultRoot/Notes Studio Pro/00-System/vault-manifest.json',
  'VaultRoot/Notes Studio Pro/90-Recovery/Transactions/op_1/a.md',
  'Notes Studio Pro/00-System/operation-log.jsonl'
]) {
  assert.throws(
    () => api.normalizeStagedRelativePath(badStaged),
    (e) => e?.code === 'PROTECTED_SYSTEM_PATH',
    `Staged path guard rejects protected path: ${badStaged}`
  );
}

// Protected directory traversal MUST prune before entering directory entries()
{
  const traversedDirs = [];
  const pruneMock = createMockDirHandle({
    '.obsidian': { 'app.json': '{"secret":true}', 'inner.md': '# never read' },
    'Notes Studio Pro': {
      '00-System': { 'vault-manifest.json': '{}', 'notes-in-sys.md': '# hidden' },
      '90-Recovery': {
        'Transactions': { 'op_x': { 'mirror.md': '# recovery copy' } },
        'Conflicts': { 'note__conflict_1.md': '# conflict' }
      },
      '01-Workbench': { 'Notes': { 'ok.md': '# Ok\n' } }
    },
    'Welcome.md': '# Welcome\n'
  }, undefined, { traversedDirs });
  const listed = await api.listEligibleFilesDirect(pruneMock.handle);
  assert.equal(Array.isArray(listed), true);
  assert.equal(listed.some(f => f.relativePath.includes('00-System') || f.relativePath.includes('Transactions') || f.relativePath.includes('.obsidian')), false);
  assert.equal(listed.some(f => f.relativePath === 'Notes Studio Pro/01-Workbench/Notes/ok.md'), true);
  assert.equal(listed.some(f => f.relativePath === 'Welcome.md'), true);
  assert.equal(traversedDirs.some(d => d.includes('.obsidian') || d.includes('00-System') || d.includes('Transactions')), false, 'entries() never invoked inside protected dirs');
}

// UI Staged fallback & Save handlers reject protected paths cleanly
{
  const uiVm = loadModuleInVm({ enableCrypto: true });
  const stagedInput = uiVm.elements.get('obsWebkitDirInput');
  await stagedInput.trigger('change', {
    target: {
      files: [
        { name: 'ok.md', size: 5, webkitRelativePath: 'MyVault/ok.md', async text() { return '# ok'; } },
        { name: 'operation-log.jsonl', size: 10, webkitRelativePath: 'MyVault/Notes Studio Pro/00-System/operation-log.jsonl', async text() { return '{}'; } },
        { name: 'mirror.md', size: 10, webkitRelativePath: 'MyVault/Notes Studio Pro/90-Recovery/Transactions/op_1/mirror.md', async text() { return 'mirror'; } }
      ]
    }
  });
  assert.equal(uiVm.api.getState().accessMode, 'webkit-staged');
  assert.equal(uiVm.api.getState().eligibleCount, 1, 'Staged webkitdirectory excludes 00-System & Transactions cleanly');
}

// Five isolated Tier B resolvers (happy path + cross-module rejects)
assert.equal(api.resolveManifestWritePath('Notes Studio Pro/00-System/vault-manifest.json'), 'Notes Studio Pro/00-System/vault-manifest.json');
assert.throws(() => api.resolveManifestWritePath('Notes Studio Pro/00-System/operation-log.jsonl'), (e) => e?.code === 'ALLOWLIST_VIOLATION');
assert.equal(api.resolveJournalWritePath('Notes Studio Pro/00-System/operation-log.jsonl'), 'Notes Studio Pro/00-System/operation-log.jsonl');
assert.throws(() => api.resolveJournalWritePath('Notes Studio Pro/00-System/vault-manifest.json'), (e) => e?.code === 'ALLOWLIST_VIOLATION');
assert.equal(api.resolveTrashEnginePath('Notes Studio Pro/90-Recovery/Trash/note__tr_1.md'), 'Notes Studio Pro/90-Recovery/Trash/note__tr_1.md');
assert.throws(() => api.resolveTrashEnginePath('Notes Studio Pro/90-Recovery/Trash/sub/nested.md'), (e) => e?.code === 'ALLOWLIST_VIOLATION');
assert.throws(() => api.resolveTrashEnginePath('Notes Studio Pro/00-System/vault-manifest.json'), (e) => e?.code === 'ALLOWLIST_VIOLATION');
assert.equal(api.resolveConflictCopyPath('Notes Studio Pro/90-Recovery/Conflicts/note__conflict_2026.md'), 'Notes Studio Pro/90-Recovery/Conflicts/note__conflict_2026.md');
assert.throws(() => api.resolveConflictCopyPath('Notes Studio Pro/90-Recovery/Conflicts/plain.md'), (e) => e?.code === 'ALLOWLIST_VIOLATION');
assert.equal(api.resolveTransactionRecoveryPath('op_move_001', 'ref_a.md'), 'Notes Studio Pro/90-Recovery/Transactions/op_move_001/ref_a.md');
assert.throws(() => api.resolveTransactionRecoveryPath('bad op!', 'ref_a.md'), (e) => e?.code === 'ALLOWLIST_VIOLATION');
assert.throws(() => api.resolveTransactionRecoveryPath('op_move_001', 'Notes Studio Pro/90-Recovery/Transactions/op_other/ref_a.md'), (e) => e?.code === 'ALLOWLIST_VIOLATION');
assert.throws(() => api.resolveTransactionRecoveryPath('op_move_001', 'Notes Studio Pro/00-System/operation-log.jsonl'), (e) => e?.code === 'ALLOWLIST_VIOLATION');

// =========================================================================
// 3. Strict SHA-256 enforcement & weak-hash rejection
// =========================================================================
const { api: apiNoCrypto } = loadModuleInVm({ enableCrypto: false });
await assert.rejects(
  () => apiNoCrypto.computeStrictSha256('critical payload'),
  (e) => e?.code === 'CRYPTO_UNAVAILABLE',
  'computeStrictSha256 rejects missing crypto.subtle'
);
assert.match(await apiNoCrypto.computeTextSha256('payload', { requireStrong: false }), /^fnv1a-/);

const mockStrict = createMockDirHandle({});
await assert.rejects(
  () => api.appendJournalEvent(mockStrict.handle, {
    event_version: 1, op_id: 'op_weak_test_01', op_type: 'move_rename', state: 'PREFLIGHT_VERIFIED', expected_src_sha256: 'fnv1a-deadbeef-7'
  }),
  (e) => e?.code === 'WEAK_HASH_REJECTED'
);

// =========================================================================
// 4. Nested .obsidian/ detection & WP-2 Array listing
// =========================================================================
const nestedMock = createMockDirHandle({
  '.obsidian': { 'app.json': '{"root":true}' },
  'Archive': { 'SubVault': { '.obsidian': { 'workspace.json': '{"secret":"ignore-me"}' }, 'inside.md': '# Nested note\n' } },
  'Notes Studio Pro': { '01-Workbench': { 'Notes': { 'top.md': '# Top\n' } } }
});
const detectedNested = await api.detectNestedObsidianRoots(nestedMock.handle);
assert.deepEqual(JSON.parse(JSON.stringify(detectedNested)), ['Archive/SubVault/.obsidian']);

// =========================================================================
// 5. withPathLock & concurrent reversed withOrderedPathLocks deadlock avoidance
// =========================================================================
{
  const trace = [];
  await Promise.all([
    api.withPathLock('Notes Studio Pro/01-Workbench/Notes/concurrent.md', async () => {
      trace.push('start-1');
      await new Promise(r => setTimeout(r, 15));
      trace.push('end-1');
    }),
    api.withPathLock('Notes Studio Pro/01-Workbench/Notes/concurrent.md', async () => {
      trace.push('start-2');
      await new Promise(r => setTimeout(r, 5));
      trace.push('end-2');
    })
  ]);
  assert.deepEqual(trace, ['start-1', 'end-1', 'start-2', 'end-2']);

  const orderTrace = [];
  await Promise.all([
    api.withOrderedPathLocks(['Notes/b.md', 'Notes/a.md'], async () => {
      orderTrace.push('tx1-in');
      await new Promise(r => setTimeout(r, 12));
      orderTrace.push('tx1-out');
    }),
    api.withOrderedPathLocks(['Notes/a.md', 'Notes/b.md'], async () => {
      orderTrace.push('tx2-in');
      await new Promise(r => setTimeout(r, 4));
      orderTrace.push('tx2-out');
    })
  ]);
  assert.deepEqual(orderTrace, ['tx1-in', 'tx1-out', 'tx2-in', 'tx2-out'], 'Opposite-order multi-path locks serialize cleanly without deadlock');
}

// =========================================================================
// 6. Correction C — Manifest §4.1 Schema, Stats, 5 States, Readback Fail, Concurrency, RO Skip
// =========================================================================
{
  // Reject partial/invalid stats (must NOT default omitted fields to 0)
  const partialMock = createMockDirHandle({});
  await assert.rejects(
    () => api.writeVaultManifestVerified(partialMock.handle, { stats: { eligible_md: 5 } }),
    (e) => e?.code === 'INVALID_MANIFEST_STATS',
    'Never defaults omitted manifest stats keys to zero'
  );
  await assert.rejects(
    () => api.writeVaultManifestVerified(partialMock.handle, { stats: { eligible_md: -1, attachments: 0, trash_count: 0, conflict_count: 0 } }),
    (e) => e?.code === 'INVALID_MANIFEST_STATS'
  );

  // Absent -> compute accurate stats (disjoint Trash minus .trash-meta.json & Conflicts) -> wp3-v1 manifest
  const manMock = createMockDirHandle({
    'Welcome.md': '# Hi\n',
    'diagram.png': 'pngdata',
    'Notes Studio Pro': {
      '01-Workbench': { 'Notes': { 'n1.md': '# N1\n' } },
      '90-Recovery': {
        'Trash': { 'old__deleted_1.md': '# Old', 'old__deleted_1.md.trash-meta.json': '{}' },
        'Conflicts': { 'n1__conflict_1.md': '# Conflict' },
        'Transactions': { 'op_1': { 'mirror.md': '# Pruned' } }
      },
      '00-System': { 'operation-log.jsonl': '' }
    }
  });
  const m1 = await api.reconcileVaultManifestSafe(manMock.handle, ['Archive/.obsidian'], { accessModeOverride: 'direct-rw' });
  assert.equal(m1.ok, true);
  assert.equal(m1.manifest.schema_version, 1);
  assert.equal(m1.manifest.adapter_version, 'wp3-v1');
  assert.deepEqual(JSON.parse(JSON.stringify(m1.manifest.stats)), {
    eligible_md: 2, attachments: 1, trash_count: 1, conflict_count: 1
  });

  // Valid -> incremental update when new file added
  manMock.tree['added.md'] = '# Added\n';
  const m2 = await api.reconcileVaultManifestSafe(manMock.handle, ['Archive/.obsidian'], { accessModeOverride: 'direct-rw' });
  assert.equal(m2.ok, true);
  assert.equal(m2.manifest.stats.eligible_md, 3);

  // Externally modified manifest -> preserved intact (NEVER overwritten)
  const externalRaw = JSON.stringify({
    schema_version: 1,
    vault_label: 'External Edit',
    adapter_version: 'wp3-v1',
    last_reconciled_at: '2026-12-15T00:00:00.000Z',
    nested_obsidian_roots: [],
    stats: { eligible_md: 99, attachments: 0, trash_count: 0, conflict_count: 0 }
  });
  manMock.tree['Notes Studio Pro']['00-System']['vault-manifest.json'] = externalRaw;
  const mExt = await api.reconcileVaultManifestSafe(manMock.handle, [], { accessModeOverride: 'direct-rw' });
  assert.equal(mExt.ok, false);
  assert.equal(mExt.preserved, true);
  assert.equal(mExt.status, 'externally_modified');
  assert.equal(manMock.tree['Notes Studio Pro']['00-System']['vault-manifest.json'], externalRaw);

  // Corrupt manifest -> preserved intact
  const corruptMock = createMockDirHandle({
    'Notes Studio Pro': { '00-System': { 'vault-manifest.json': '{not-valid-json' } }
  });
  const mCorrupt = await api.reconcileVaultManifestSafe(corruptMock.handle, [], { accessModeOverride: 'direct-rw' });
  assert.equal(mCorrupt.preserved, true);
  assert.equal(mCorrupt.status, 'corrupt');
  assert.equal(corruptMock.tree['Notes Studio Pro']['00-System']['vault-manifest.json'], '{not-valid-json');

  // Wrong-version manifest -> preserved intact
  const wrongVerRaw = JSON.stringify({ schema_version: 2, adapter_version: 'wp9', stats: { eligible_md: 1, attachments: 0, trash_count: 0, conflict_count: 0 } });
  const wrongMock = createMockDirHandle({
    'Notes Studio Pro': { '00-System': { 'vault-manifest.json': wrongVerRaw } }
  });
  const mWrong = await api.reconcileVaultManifestSafe(wrongMock.handle, [], { accessModeOverride: 'direct-rw' });
  assert.equal(mWrong.preserved, true);
  assert.equal(mWrong.status, 'wrong_version');
  assert.equal(wrongMock.tree['Notes Studio Pro']['00-System']['vault-manifest.json'], wrongVerRaw);

  // Failed read-back on manifest write -> throws VERIFY_MISMATCH
  const rbHooks = {};
  const rbMock = createMockDirHandle({ 'Welcome.md': '# Hi\n' }, undefined, rbHooks);
  rbHooks.onWriteClose = (rel) => {
    if (rel === 'Notes Studio Pro/00-System/vault-manifest.json') rbHooks.corruptNextReadRel = rel;
  };
  await assert.rejects(
    () => api.writeVaultManifestVerified(rbMock.handle, { stats: { eligible_md: 1, attachments: 0, trash_count: 0, conflict_count: 0 } }),
    (e) => e?.code === 'VERIFY_MISMATCH'
  );

  // Concurrent manifest reconciles serialize cleanly
  const concMock = createMockDirHandle({ 'a.md': '# A\n' });
  const [cr1, cr2] = await Promise.all([
    api.reconcileVaultManifestSafe(concMock.handle, [], { accessModeOverride: 'direct-rw' }),
    api.reconcileVaultManifestSafe(concMock.handle, [], { accessModeOverride: 'direct-rw' })
  ]);
  assert.equal(cr1.ok, true);
  assert.equal(cr2.ok, true);

  // Read-only & webkit-staged modes NEVER write manifest
  const roMock = createMockDirHandle({ 'a.md': '# A\n' }, { read: 'granted', readwrite: 'prompt' });
  const roRes = await api.reconcileVaultManifestSafe(roMock.handle, [], { accessModeOverride: 'direct-ro' });
  assert.equal(roRes.skipped, true);
  assert.equal(roRes.reason, 'read_only_mode');
  assert.equal('Notes Studio Pro' in roMock.tree, false, 'Read-only never creates 00-System manifest');
  const stagedRes = await api.reconcileVaultManifestSafe(createMockDirHandle({}).handle, [], { accessModeOverride: 'webkit-staged' });
  assert.equal(stagedRes.skipped, true);
  assert.equal(stagedRes.reason, 'read_only_mode');
}

// =========================================================================
// 7. Recovery Lock Reconciliation, Sibling Ops, Recovery States, Pre-Cleanup & Hash Matrix
// =========================================================================
const srcOrig = '# Source Note\nLinks to target.\n';
const srcHash = await sha256(srcOrig);
const destNew = '# Moved Note\nContent intact.\n';
const destHash = await sha256(destNew);
const refPre = 'See [[Source Note]] here.\n';
const refPreHash = await sha256(refPre);
const refPost = 'See [[Moved Note]] here.\n';
const refPostHash = await sha256(refPost);

// 7a. Strict RESOLVED_BY_USER evidence + in-session lock invalidation WITHOUT discover call
{
  const vmRun = loadModuleInVm({ enableCrypto: true });
  const a = vmRun.api;
  const m = createMockDirHandle({ 'Notes': { 'locked.md': srcOrig, 'locked_dest.md': destNew } });
  await a.appendJournalEvent(m.handle, {
    event_version: 1, op_id: 'op_lock_01', op_type: 'move_rename', state: 'NEEDS_USER_RESOLUTION',
    src_path: 'Notes/locked.md', dest_path: 'Notes/locked_dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash
  });
  assert.equal(a.getState().lockedPaths.includes('Notes/locked.md'), true, 'appendJournalEvent automatically synced lock state');
  await assert.rejects(
    () => a.writeVaultFileVerified(m.handle, 'Notes/locked.md', 'blocked', null),
    (e) => e?.code === 'OPERATION_LOCKED'
  );
  // Bare resolve_by_user rejected (does NOT clear lock)
  const opRec = a.foldOperationsById(await a.readJournalEvents(m.handle))[0];
  const bareRes = await a.replayRecoveryOperation(m.handle, opRec, 'resolve_by_user');
  assert.equal(bareRes.code, 'RESOLUTION_EVIDENCE_REQUIRED');
  assert.equal(bareRes.locked, true);
  assert.equal(a.getState().lockedPaths.includes('Notes/locked.md'), true);

  // Verified live hash resolution clears lock immediately in the SAME session
  const resolved = await a.replayRecoveryOperation(m.handle, opRec, 'resolve_by_user', {
    resolutionEvidence: {
      confirmedByUser: true,
      strategy: 'keep_external',
      reasonNote: 'User inspected both files and chose external state',
      expectedLiveSnapshot: { 'Notes/locked.md': srcHash, 'Notes/locked_dest.md': destHash }
    }
  });
  assert.equal(resolved.state, 'RESOLVED_BY_USER');
  assert.equal(a.getState().lockedPaths.includes('Notes/locked.md'), false, 'Lock cleared immediately post-terminal without extra discover call');
  const writeNow = await a.writeVaultFileVerified(m.handle, 'Notes/locked.md', '# New content after resolution\n', srcHash);
  assert.equal(writeNow.state, 'Saved to Vault');
}

// 7b. Failed journal re-read AFTER successful append MUST retain existing locks & warn
{
  const vmRun = loadModuleInVm({ enableCrypto: true });
  const a = vmRun.api;
  let journalReadCount = 0;
  const hooks = {};
  const m = createMockDirHandle({ 'Notes': { 'keep_locked.md': srcOrig } }, undefined, hooks);
  await a.appendJournalEvent(m.handle, {
    event_version: 1, op_id: 'op_ret_01', op_type: 'move_rename', state: 'NEEDS_USER_RESOLUTION',
    src_path: 'Notes/keep_locked.md', dest_path: 'Notes/keep_locked_dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash
  });
  hooks.onReadFile = (rel) => {
    if (rel === 'Notes Studio Pro/00-System/operation-log.jsonl') {
      journalReadCount += 1;
      // Inside 2nd appendJournalEvent: read #1 (existing check), #2 (writeVaultFileVerified pre-check),
      // #3 (writeVaultFileVerified read-back verify), #4 (reconcileRecoveryStateFromJournal re-read)
      if (journalReadCount >= 4) hooks.throwOnReadRel = rel;
    }
  };
  const appendRes = await a.appendJournalEvent(m.handle, {
    event_version: 1, op_id: 'op_ret_01', op_type: 'move_rename', state: 'COMPLETED',
    src_path: 'Notes/keep_locked.md', dest_path: 'Notes/keep_locked_dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash
  });
  assert.equal(appendRes.event.state, 'COMPLETED', 'Journal append + read-back verification succeeded before reconcile read failed');
  assert.equal(appendRes.reconcile.ok, false);
  assert.equal(appendRes.reconcile.retainedExistingLocks, true);
  assert.equal(a.getState().recoveryStateStale, true);
  assert.equal(a.getState().lockedPaths.includes('Notes/keep_locked.md'), true, 'Prior locks retained on post-append re-read failure');
  await assert.rejects(
    () => a.writeVaultFileVerified(m.handle, 'Notes/keep_locked.md', 'should block', null),
    (e) => e?.code === 'OPERATION_LOCKED'
  );
}

// 7c. Two operations sharing a path: op_1 resolves -> op_2 lock keeps shared path protected
{
  const vmRun = loadModuleInVm({ enableCrypto: true });
  const a = vmRun.api;
  const m = createMockDirHandle({ 'Notes': { 'shared.md': srcOrig, 'dest1.md': destNew, 'dest2.md': destNew } });
  await a.appendJournalEvent(m.handle, {
    event_version: 1, op_id: 'op_share_1', op_type: 'move_rename', state: 'NEEDS_USER_RESOLUTION',
    src_path: 'Notes/shared.md', dest_path: 'Notes/dest1.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash
  });
  await a.appendJournalEvent(m.handle, {
    event_version: 1, op_id: 'op_share_2', op_type: 'move_rename', state: 'FAILED_RECOVERABLE',
    src_path: 'Notes/shared.md', dest_path: 'Notes/dest2.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash
  });
  const ops = (await a.discoverIncompleteOperations(m.handle)).incompleteOperations;
  assert.equal(ops.length, 2);
  // Mutating replay on op_2 blocked because op_1 shares Notes/shared.md
  const blocked2 = await a.replayRecoveryOperation(m.handle, ops[1], 'rollback');
  assert.equal(blocked2.code, 'OPERATION_LOCKED');
  assert.equal(blocked2.blockedBySiblingOpId, 'op_share_1');

  // Resolve op_1 explicitly -> Notes/shared.md stays locked by sibling op_2!
  const res1 = await a.replayRecoveryOperation(m.handle, ops[0], 'resolve_by_user', {
    resolutionEvidence: {
      confirmedByUser: true,
      strategy: 'keep_disk',
      reasonNote: 'Close op_1',
      expectedLiveSnapshot: { 'Notes/shared.md': srcHash }
    }
  });
  assert.equal(res1.state, 'RESOLVED_BY_USER');
  assert.equal(a.getState().lockedPaths.includes('Notes/shared.md'), true, 'Shared path lock preserved for unresolved sibling op_2');
  await assert.rejects(
    () => a.writeVaultFileVerified(m.handle, 'Notes/shared.md', 'unsafe write', null),
    (e) => e?.code === 'OPERATION_LOCKED'
  );
}

// 7d. All 8 non-terminal states, pre-SOURCE_CLEANED gate, missing/corrupt recovery copy, FAILED_RECOVERABLE boundary
{
  // PREFLIGHT_VERIFIED -> ABORTED_BEFORE_MUTATION (clears lock)
  const mPre = createMockDirHandle({ 'Notes': { 'src.md': srcOrig } });
  await api.appendJournalEvent(mPre.handle, {
    event_version: 1, op_id: 'op_pre_01', op_type: 'move_rename', state: 'PREFLIGHT_VERIFIED',
    src_path: 'Notes/src.md', expected_src_sha256: srcHash
  });
  const discPre = await api.discoverIncompleteOperations(mPre.handle);
  assert.equal((await api.replayRecoveryOperation(mPre.handle, discPre.incompleteOperations[0], 'auto')).state, 'ABORTED_BEFORE_MUTATION');
  assert.equal(api.getState().lockedPaths.includes('Notes/src.md'), false);

  // RECOVERY_COPIES_VERIFIED + externally modified source -> NEEDS_USER_RESOLUTION
  const mExt = createMockDirHandle({ 'Notes': { 'src.md': '# External edit!' } });
  await api.appendJournalEvent(mExt.handle, {
    event_version: 1, op_id: 'op_ext_src', op_type: 'move_rename', state: 'RECOVERY_COPIES_VERIFIED',
    src_path: 'Notes/src.md', expected_src_sha256: srcHash
  });
  const dExt = await api.discoverIncompleteOperations(mExt.handle);
  assert.equal((await api.replayRecoveryOperation(mExt.handle, dExt.incompleteOperations[0])).state, 'NEEDS_USER_RESOLUTION');
  assert.equal(mExt.tree['Notes']['src.md'], '# External edit!');

  // JOURNAL_COMMITTED lacking PREFLIGHT_VERIFIED / source recovery mirror -> MUST NOT remove src_path
  const mIncompleteHist = createMockDirHandle({ 'Notes': { 'src.md': srcOrig, 'dest.md': destNew } });
  await api.appendJournalEvent(mIncompleteHist.handle, {
    event_version: 1, op_id: 'op_jc_nohist', op_type: 'move_rename', state: 'JOURNAL_COMMITTED',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash
  });
  const dNoHist = await api.discoverIncompleteOperations(mIncompleteHist.handle);
  const rNoHist = await api.replayRecoveryOperation(mIncompleteHist.handle, dNoHist.incompleteOperations[0]);
  assert.equal(rNoHist.state, 'NEEDS_USER_RESOLUTION');
  assert.equal('src.md' in mIncompleteHist.tree['Notes'], true, 'Source never removed without full pre-cleanup proof');

  // JOURNAL_COMMITTED with complete verified history + recovery mirror -> SOURCE_CLEANED -> COMPLETED
  const mFullHist = createMockDirHandle({
    'Notes': { 'src.md': srcOrig, 'dest.md': destNew },
    'Notes Studio Pro': { '90-Recovery': { 'Transactions': { 'op_jc_ok': { 'src.md': srcOrig } } } }
  });
  await api.appendJournalEvent(mFullHist.handle, {
    event_version: 1, op_id: 'op_jc_ok', op_type: 'move_rename', state: 'RECOVERY_COPIES_VERIFIED',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash,
    per_file_progress: [{ role: 'source', rel_path: 'Notes/src.md', pre_sha256: srcHash, recovery_rel_path: 'Notes Studio Pro/90-Recovery/Transactions/op_jc_ok/src.md' }]
  });
  await api.appendJournalEvent(mFullHist.handle, {
    event_version: 1, op_id: 'op_jc_ok', op_type: 'move_rename', state: 'JOURNAL_COMMITTED',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash,
    per_file_progress: [{ role: 'source', rel_path: 'Notes/src.md', pre_sha256: srcHash, recovery_rel_path: 'Notes Studio Pro/90-Recovery/Transactions/op_jc_ok/src.md' }]
  });
  const dFull = await api.discoverIncompleteOperations(mFullHist.handle);
  assert.equal((await api.replayRecoveryOperation(mFullHist.handle, dFull.incompleteOperations[0])).state, 'COMPLETED');
  assert.equal('src.md' in mFullHist.tree['Notes'], false);
  assert.equal(api.getState().lockedPaths.includes('Notes/src.md'), false);

  // SOURCE_CLEANED -> COMPLETED only when all preconditions hold
  const mSc = createMockDirHandle({
    'Notes': { 'dest.md': destNew },
    'Notes Studio Pro': { '90-Recovery': { 'Transactions': { 'op_sc_1': { 'src.md': srcOrig } } } }
  });
  const scProgress = [{ role: 'source', rel_path: 'Notes/src.md', pre_sha256: srcHash, recovery_rel_path: 'Notes Studio Pro/90-Recovery/Transactions/op_sc_1/src.md' }];
  await api.appendJournalEvent(mSc.handle, {
    event_version: 1, op_id: 'op_sc_1', op_type: 'move_rename', state: 'RECOVERY_COPIES_VERIFIED',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash, per_file_progress: scProgress
  });
  await api.appendJournalEvent(mSc.handle, {
    event_version: 1, op_id: 'op_sc_1', op_type: 'move_rename', state: 'JOURNAL_COMMITTED',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash, per_file_progress: scProgress
  });
  await api.appendJournalEvent(mSc.handle, {
    event_version: 1, op_id: 'op_sc_1', op_type: 'move_rename', state: 'SOURCE_CLEANED',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash, per_file_progress: scProgress
  });
  const dSc = await api.discoverIncompleteOperations(mSc.handle);
  assert.equal((await api.replayRecoveryOperation(mSc.handle, dSc.incompleteOperations[0])).state, 'COMPLETED');

  // LINKS_REWRITTEN valid Rollback + hash-mismatched recovery copy halting rollback
  const mRb = createMockDirHandle({
    'Notes': { 'src.md': srcOrig, 'dest.md': destNew, 'ref.md': refPost },
    'Notes Studio Pro': { '90-Recovery': { 'Transactions': { 'op_rb_1': { 'src.md': srcOrig, 'ref.md': refPre } } } }
  });
  const rbProgress = [
    { role: 'source', rel_path: 'Notes/src.md', pre_sha256: srcHash, recovery_rel_path: 'Notes Studio Pro/90-Recovery/Transactions/op_rb_1/src.md' },
    { role: 'referrer', rel_path: 'Notes/ref.md', pre_sha256: refPreHash, expected_post_sha256: refPostHash, recovery_rel_path: 'Notes Studio Pro/90-Recovery/Transactions/op_rb_1/ref.md' }
  ];
  await api.appendJournalEvent(mRb.handle, {
    event_version: 1, op_id: 'op_rb_1', op_type: 'move_rename', state: 'RECOVERY_COPIES_VERIFIED',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash, per_file_progress: rbProgress
  });
  await api.appendJournalEvent(mRb.handle, {
    event_version: 1, op_id: 'op_rb_1', op_type: 'move_rename', state: 'LINKS_REWRITTEN',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash, per_file_progress: rbProgress
  });
  const dRb = await api.discoverIncompleteOperations(mRb.handle);
  assert.equal((await api.replayRecoveryOperation(mRb.handle, dRb.incompleteOperations[0], 'rollback')).state, 'ROLLED_BACK');
  assert.equal(mRb.tree['Notes']['ref.md'], refPre);
  assert.equal('dest.md' in mRb.tree['Notes'], false);
  assert.equal(api.getState().lockedPaths.includes('Notes/src.md'), false);

  // Corrupt recovery copy halts rollback into NEEDS_USER_RESOLUTION
  const mCorruptMirror = createMockDirHandle({
    'Notes': { 'src.md': srcOrig, 'dest.md': destNew, 'ref.md': refPost },
    'Notes Studio Pro': { '90-Recovery': { 'Transactions': { 'op_rb_bad': { 'src.md': 'CORRUPTED_COPY', 'ref.md': refPre } } } }
  });
  const badMirrorProgress = [
    { role: 'source', rel_path: 'Notes/src.md', pre_sha256: srcHash, recovery_rel_path: 'Notes Studio Pro/90-Recovery/Transactions/op_rb_bad/src.md' }
  ];
  await api.appendJournalEvent(mCorruptMirror.handle, {
    event_version: 1, op_id: 'op_rb_bad', op_type: 'move_rename', state: 'TARGETS_WRITTEN',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash, per_file_progress: badMirrorProgress
  });
  const dCorMir = await api.discoverIncompleteOperations(mCorruptMirror.handle);
  assert.equal((await api.replayRecoveryOperation(mCorruptMirror.handle, dCorMir.incompleteOperations[0], 'rollback')).state, 'NEEDS_USER_RESOLUTION');
  assert.equal('dest.md' in mCorruptMirror.tree['Notes'], true, 'Does not remove target when recovery copy is corrupt');

  // FAILED_RECOVERABLE unsupported resume in Phase 3A -> NEEDS_USER_RESOLUTION
  const mFail = createMockDirHandle({
    'Notes': { 'src.md': srcOrig },
    'Notes Studio Pro': { '90-Recovery': { 'Transactions': { 'op_fail_3a': { 'src.md': srcOrig } } } }
  });
  const failProgress = [{ role: 'source', rel_path: 'Notes/src.md', pre_sha256: srcHash, recovery_rel_path: 'Notes Studio Pro/90-Recovery/Transactions/op_fail_3a/src.md' }];
  await api.appendJournalEvent(mFail.handle, {
    event_version: 1, op_id: 'op_fail_3a', op_type: 'move_rename', state: 'PREFLIGHT_VERIFIED',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash, per_file_progress: failProgress
  });
  await api.appendJournalEvent(mFail.handle, {
    event_version: 1, op_id: 'op_fail_3a', op_type: 'move_rename', state: 'FAILED_RECOVERABLE',
    src_path: 'Notes/src.md', dest_path: 'Notes/dest.md', expected_src_sha256: srcHash, expected_dest_sha256: destHash, per_file_progress: failProgress
  });
  const dFail = await api.discoverIncompleteOperations(mFail.handle);
  const autoFail = await api.replayRecoveryOperation(mFail.handle, dFail.incompleteOperations[0], 'auto');
  assert.equal(autoFail.readyForUserChoice, true);
  assert.deepEqual(JSON.parse(JSON.stringify(autoFail.supportedActions)), ['rollback']);
  const resumeFail = await api.replayRecoveryOperation(mFail.handle, dFail.incompleteOperations[0], 'resume');
  assert.equal(resumeFail.state, 'NEEDS_USER_RESOLUTION');
  assert.equal(resumeFail.reason, 'resume_unsupported_in_phase3a');
}

// =========================================================================
// 8. 4-State Live-Disk Hash Matrix
// =========================================================================
{
  const mHash = createMockDirHandle({
    'Notes': { 'orig.md': srcOrig, 'post.md': destNew, 'other.md': 'completely different content' }
  });
  const cOrig = await api.classifyLiveDiskHash({ dirHandle: mHash.handle, relPath: 'Notes/orig.md', expectedPreSha256: srcHash, expectedPostSha256: destHash });
  const cPost = await api.classifyLiveDiskHash({ dirHandle: mHash.handle, relPath: 'Notes/post.md', expectedPreSha256: srcHash, expectedPostSha256: destHash });
  const cUnexp = await api.classifyLiveDiskHash({ dirHandle: mHash.handle, relPath: 'Notes/other.md', expectedPreSha256: srcHash, expectedPostSha256: destHash });
  const cAbsUnauth = await api.classifyLiveDiskHash({ dirHandle: mHash.handle, relPath: 'Notes/missing.md', opEvents: [{ state: 'TARGETS_WRITTEN' }] });
  const cAbsAuth = await api.classifyLiveDiskHash({ dirHandle: mHash.handle, relPath: 'Notes/missing.md', opEvents: [{ state: 'JOURNAL_COMMITTED' }] });
  assert.equal(cOrig.state, 'original_hash');
  assert.equal(cPost.state, 'expected_post_hash');
  assert.equal(cUnexp.state, 'unexpected_hash');
  assert.equal(cAbsUnauth.state, 'absent');
  assert.equal(cAbsUnauth.authorizedAbsent, false);
  assert.equal(cAbsAuth.state, 'absent');
  assert.equal(cAbsAuth.authorizedAbsent, true);
}

// =========================================================================
// 9. T10 Regression — Startup Status-Pill with Existing Recoverable Drafts
// =========================================================================
{
  const startupMock = createMockDirHandle({
    'Notes': { 'pending.md': '# Original pending\n' },
    'Welcome.md': '# Welcome\n'
  });
  const startupVm = loadModuleInVm({
    enableCrypto: true,
    initialLocalStorage: {
      om_os_obsidian_wp2_drafts_v1: JSON.stringify({
        'Notes/pending.md': { body: '# Local unsaved draft\n', sectionTypeId: 'general', savedAt: 123456 }
      })
    },
    persistedHandle: startupMock.handle
  });
  // Allow startup loadPersistedVaultHandle() promise chain + refreshObsVault() to complete
  await new Promise(r => setTimeout(r, 30));
  assert.equal(startupVm.api.getState().uiState, 'Saved to Vault', 'Startup handle restore sets Saved to Vault even when drafts exist in localStorage');
  assert.equal(startupVm.elements.get('obsStatePill').textContent, '● Saved to Vault');
  assert.match(startupVm.elements.get('obsStatusBanner').textContent, /1 local draft saved/);

  // Clicking pending.md opens its draft -> Unsaved draft; clicking Refresh preserves Unsaved draft pill
  const fileBtns = startupVm.elements.get('obsFileList').children;
  const pendingBtn = fileBtns.find(b => b.children.some(c => c.textContent === 'Notes/pending.md'));
  assert.ok(pendingBtn, 'Pending draft note rendered in sidebar');
  await pendingBtn.click();
  assert.equal(startupVm.api.getState().uiState, 'Unsaved draft');
  await startupVm.elements.get('obsRefreshBtn').click();
  assert.equal(startupVm.api.getState().uiState, 'Unsaved draft', 'Active editor draft keeps Unsaved draft pill across manual refresh');
}

// =========================================================================
// 10. Manifest Stats Regression — 90-Recovery/ Backups Excluded from Attachments
// =========================================================================
{
  const recStatsMock = createMockDirHandle({
    'Welcome.md': '# Welcome\n',
    'diagram.png': 'binary-png-bytes',
    'Notes Studio Pro': {
      '01-Workbench': { 'Notes': { 'note1.md': '# Note 1\n' } },
      '90-Recovery': {
        't8_vault-manifest.bak.json': '{}',
        't9_operation-log.bak.jsonl': '{}',
        'stray-recovery-note.md': '# Not user eligible',
        'Trash': { 'old__deleted_1.md': '# Trashed', 'old__deleted_1.md.trash-meta.json': '{}' },
        'Conflicts': { 'note1__conflict_1.md': '# Conflict' },
        'Transactions': { 'op_1': { 'mirror.md': '# Mirror' } }
      }
    }
  });
  const computed = await api.computeVaultManifestStats(recStatsMock.handle);
  assert.deepEqual(JSON.parse(JSON.stringify(computed)), {
    eligible_md: 2,
    attachments: 1,
    trash_count: 1,
    conflict_count: 1
  }, 'System/recovery backups inside 90-Recovery/ never inflate attachments or eligible_md');
  const recOut = await api.reconcileVaultManifestSafe(recStatsMock.handle, [], { accessModeOverride: 'direct-rw' });
  assert.equal(recOut.ok, true);
  assert.equal(recOut.manifest.stats.attachments, 1);
}

console.log('TASK-30 Phase 3A Verification Suite (Node VM Mocks + Static Checks): ALL CHECKS PASSED');
