#!/usr/bin/env node
/**
 * ॐ Om Knowledge OS — Notes Studio Pro: WP-2 Obsidian Vault Adapter Verification Suite (TASK-29)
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
assert.notEqual(startIdx, -1, 'WP-2 Obsidian Vault Adapter block exists in notes-studio-pro.html');
const endIdx = html.indexOf('</script>', startIdx);
assert.notEqual(endIdx, -1, 'WP-2 script end boundary found');

const moduleCode = html.slice(startIdx, endIdx);

// Verify zero coupling to live Workbench/Projects/OmOS stores inside WP-2 module
assert.equal(moduleCode.includes('OmKnowledgeOS_DB'), false, 'WP-2 does not touch OmKnowledgeOS_DB');
assert.equal(moduleCode.includes('om_notes_studio_pro_local_vault_v1'), false, 'WP-2 does not touch live Workbench localStorage vault');
assert.equal(moduleCode.includes('om_os_notes_pro_vault_db'), false, 'WP-2 does not touch live Projects IndexedDB');

// Verify DOM landmarks & 11 options in HTML
assert.match(html, /id="viewObsidianModuleBtn"/, 'Module switcher includes Vault tab');
assert.match(html, /id="obsidianWorkspaceRoot"[^>]*data-ag-id="ObsidianVaultManager_Root_Container"/, 'Obsidian root landmark has canonical data-ag-id');

// Mock minimal browser environment for VM execution
function createMockDirHandle(initialTree = {}, permState = { read: 'granted', readwrite: 'granted' }, hooks = {}) {
  const tree = initialTree;
  function makeFileHandle(parentObj, fileName) {
    return {
      kind: 'file',
      name: fileName,
      async getFile() {
        let text = parentObj[fileName];
        if (hooks.corruptNextReadBack && fileName === hooks.corruptTarget) {
          hooks.corruptNextReadBack = false;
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
          async write(chunk) {
            if (hooks.throwOnWrite) throw new Error('Simulated disk write failure');
            buffer += String(chunk);
          },
          async close() {
            if (closed) return;
            closed = true;
            parentObj[fileName] = buffer;
          },
          async abort() {
            buffer = '';
          }
        };
      }
    };
  }
  function makeDirHandle(dirObj, dirName = 'Test_Obsidian_Vault') {
    return {
      kind: 'directory',
      name: dirName,
      async queryPermission({ mode }) {
        return permState[mode] || 'denied';
      },
      async requestPermission({ mode }) {
        return permState[mode] || 'denied';
      },
      async *entries() {
        for (const [k, v] of Object.entries(dirObj)) {
          if (typeof v === 'string') yield [k, makeFileHandle(dirObj, k)];
          else yield [k, makeDirHandle(v, k)];
        }
      },
      async getDirectoryHandle(name, { create = false } = {}) {
        if (!(name in dirObj)) {
          if (!create) throw new Error(`Directory not found: ${name}`);
          dirObj[name] = {};
        }
        if (typeof dirObj[name] === 'string') throw new Error(`Not a directory: ${name}`);
        return makeDirHandle(dirObj[name], name);
      },
      async getFileHandle(name, { create = false } = {}) {
        if (!(name in dirObj)) {
          if (!create) throw new Error(`File not found: ${name}`);
          dirObj[name] = '';
        }
        if (typeof dirObj[name] !== 'string') throw new Error(`Not a file: ${name}`);
        return makeFileHandle(dirObj, name);
      }
    };
  }
  return { handle: makeDirHandle(tree), tree, permState, hooks };
}

const storeMem = new Map();
const context = vm.createContext({
  crypto: webcrypto,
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
    createElement: () => ({}),
    getElementById: () => null,
    addEventListener: () => {}
  },
  Blob: class {},
  URL: { createObjectURL: () => '', revokeObjectURL: () => {} }
});

vm.runInContext(moduleCode, context, { filename: 'wp2-obsidian-vault-adapter.js' });
const api = context.window.__OmObsidian;
assert.ok(api, '__OmObsidian API exported');

// 1. Capability detection: no showDirectoryPicker -> canWriteThrough is false
const capsNoPicker = api.detectCapabilities();
assert.equal(capsNoPicker.hasDirectoryPicker, false);
assert.equal(capsNoPicker.canWriteThrough, false, 'Unsupported browser never reports canWriteThrough: true');

// 2. Path confinement tests
for (const badPath of ['../secret.md', 'Notes/../../escape.md', 'C:\\Windows\\win.ini', '/etc/passwd', '.obsidian', '.obsidian/app.json', 'a\0b.md', '   ']) {
  assert.throws(() => api.normalizeVaultRelPath(badPath), /violation|Invalid path/, `Rejects unsafe path: ${badPath}`);
}
assert.equal(
  api.normalizeVaultRelPath('Notes Studio Pro\\01-Workbench\\Notes\\sample-note__test001.md'),
  'Notes Studio Pro/01-Workbench/Notes/sample-note__test001.md',
  'Normalizes valid relative path'
);

// 3. Listing excludes .obsidian and flags unmanaged files
const mock = createMockDirHandle({
  '.obsidian': { 'app.json': '{"sentinel":true}' },
  'unmanaged-note.md': '# Unmanaged\n',
  'Notes Studio Pro': {
    '01-Workbench': {
      'Notes': {
        'sample-note__test001.md': '---\nid: "note_test001"\ntitle: "Sample"\nsection_type_id: "decision"\nlegacy_section_type: "Specification"\ncustom_user_field: "keep-me"\n---\n\nHello\n'
      }
    }
  }
});
const listed = await api.listEligibleFilesDirect(mock.handle);
assert.equal(listed.some(f => f.relativePath.includes('.obsidian')), false, '.obsidian excluded from default listing');
assert.equal(listed.find(f => f.relativePath === 'unmanaged-note.md')?.isUnmanaged, true, 'Unmanaged file flagged');

// 4 & 5. Frontmatter preservation + taxonomy collision preservation
const readSample = await api.readVaultFileDirect(mock.handle, 'Notes Studio Pro/01-Workbench/Notes/sample-note__test001.md');
assert.equal(readSample.meta.section_type_id, 'decision');
assert.equal(readSample.meta.legacy_section_type, 'Specification');
assert.deepEqual(JSON.parse(JSON.stringify(readSample.unknownLines)), ['custom_user_field: "keep-me"']);

const roundTripText = api.serializeFrontmatter(readSample.meta, readSample.body, readSample.unknownLines);
const reparsed = api.parseFrontmatter(roundTripText);
assert.equal(reparsed.meta.section_type_id, 'decision', 'Collision pair decision/Specification preserved');
assert.equal(reparsed.meta.legacy_section_type, 'Specification');
assert.deepEqual(JSON.parse(JSON.stringify(reparsed.unknownLines)), ['custom_user_field: "keep-me"'], 'Unknown YAML property preserved');

// Collision check: next_steps vs recommendation vs general all sharing legacy "Notes"
for (const canonical of ['next_steps', 'recommendation', 'general']) {
  const s = api.serializeFrontmatter({ id: `id_${canonical}`, title: 'T', section_type_id: canonical, legacy_section_type: 'Notes' }, 'Body');
  const p = api.parseFrontmatter(s);
  assert.equal(p.meta.section_type_id, canonical, `Preserves ${canonical} alongside legacy Notes`);
  assert.equal(p.meta.legacy_section_type, 'Notes');
}

// 6. Write + Read-Back verification
const updatedText = api.serializeFrontmatter({ ...readSample.meta, updated_at: '2026-12-10T18:05:00.000Z' }, '\nUpdated body\n', readSample.unknownLines);
const writeRes = await api.writeVaultFileVerified(
  mock.handle,
  'Notes Studio Pro/01-Workbench/Notes/sample-note__test001.md',
  updatedText,
  readSample.fingerprint
);
assert.equal(writeRes.state, 'Saved to Vault');
assert.equal(mock.tree['.obsidian']['app.json'], '{"sentinel":true}', '.obsidian untouched');
assert.equal(mock.tree['unmanaged-note.md'], '# Unmanaged\n', 'Unmanaged file untouched');

// 7. Conflict detection on external edit
mock.tree['Notes Studio Pro']['01-Workbench']['Notes']['sample-note__test001.md'] += '\nExternal Obsidian edit!\n';
await assert.rejects(
  () => api.writeVaultFileVerified(mock.handle, 'Notes Studio Pro/01-Workbench/Notes/sample-note__test001.md', 'stale overwrite', writeRes.fingerprint),
  (err) => err.code === 'CONFLICT_DETECTED',
  'Aborts overwrite on fingerprint mismatch'
);
assert.match(mock.tree['Notes Studio Pro']['01-Workbench']['Notes']['sample-note__test001.md'], /External Obsidian edit!/, 'External edit preserved');

// 7b. Conflict copy preservation preserves both versions
const conflictCopyRes = await api.writeConflictCopy(
  mock.handle,
  'Notes Studio Pro/01-Workbench/Notes/sample-note__test001.md',
  '---\nid: "note_test001"\ntitle: "Sample (Conflict Copy)"\n---\n\nMy local draft\n'
);
assert.equal(conflictCopyRes.state, 'Saved to Vault');
assert.match(conflictCopyRes.relativePath, /^Notes Studio Pro\/90-Recovery\/Conflicts\/sample-note__test001__conflict_/, 'Conflict copy written to 90-Recovery/Conflicts');
assert.match(mock.tree['Notes Studio Pro']['01-Workbench']['Notes']['sample-note__test001.md'], /External Obsidian edit!/, 'Original external file still intact after conflict copy');

// 7c. Draft persistence round-trip & handle DB graceful fallback
const draftSaved = api.savePersistedDrafts({ 'Notes Studio Pro/01-Workbench/Notes/sample-note__test001.md': { body: 'My local draft', sectionTypeId: 'decision', savedAt: 123 } });
assert.equal(draftSaved, true);
assert.equal(storeMem.has('om_notes_studio_pro_local_vault_v1'), false, 'Draft persistence never touches live Workbench vault key');
assert.equal(api.loadPersistedDrafts()['Notes Studio Pro/01-Workbench/Notes/sample-note__test001.md'].body, 'My local draft');
assert.equal(await api.persistVaultHandle({}), false, 'Gracefully returns false when IndexedDB handle store unavailable');
assert.equal(await api.loadPersistedVaultHandle(), null, 'Gracefully returns null when IndexedDB handle store unavailable');

// 8. Permission revoked check
mock.permState.readwrite = 'prompt';
await assert.rejects(
  () => api.writeVaultFileVerified(mock.handle, 'Notes Studio Pro/01-Workbench/Notes/new.md', 'test', null),
  (err) => err.code === 'PERMISSION_REQUIRED',
  'Rejects write when write permission is not granted'
);
mock.permState.readwrite = 'granted';

// 9. Interrupted write check
mock.hooks.throwOnWrite = true;
await assert.rejects(
  () => api.writeVaultFileVerified(mock.handle, 'Notes Studio Pro/01-Workbench/Notes/fail.md', 'will fail', null),
  (err) => err.code === 'WRITE_FAILED',
  'Interrupted write fails visibly'
);
mock.hooks.throwOnWrite = false;

// 10. Read-back verification mismatch check
mock.hooks.corruptTarget = 'corrupt.md';
mock.hooks.corruptNextReadBack = true;
await assert.rejects(
  () => api.writeVaultFileVerified(mock.handle, 'corrupt.md', 'expected content', null),
  (err) => err.code === 'VERIFY_MISMATCH',
  'Read-back hash mismatch prevents false Saved to Vault'
);

console.log('WP-2 Obsidian Vault Adapter verification: ALL 15 CHECKS PASSED');
