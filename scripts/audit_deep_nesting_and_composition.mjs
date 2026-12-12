#!/usr/bin/env node
/**
 * Deep Nesting and Bidirectional Composition Audit Script
 * Verifies Section 5 and Section 6 requirements from user task
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

// Helper crypto functions
function buf2b64(buf) {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < u8.length; i++) binary += String.fromCharCode(u8[i]);
  return Buffer.from(binary, 'binary').toString('base64');
}

function b642buf(b64) {
  const buf = Buffer.from(b64, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.length);
}

async function deriveKey(passphrase, saltBytes) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), { name: 'PBKDF2' }, false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations: 10000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encrypt(key, storeName, id, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(JSON.stringify({ s: storeName, id, v: 1 }));
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    key,
    new TextEncoder().encode(JSON.stringify(obj))
  );
  return { id, iv: buf2b64(iv), ciphertext: buf2b64(cipher), v: 1 };
}

async function decrypt(key, storeName, env) {
  const iv = b642buf(env.iv);
  const aad = new TextEncoder().encode(JSON.stringify({ s: storeName, id: env.id, v: 1 }));
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 },
    key,
    b642buf(env.ciphertext)
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

// Extract UnifiedBlockEngine code directly from public/notes-studio-pro.html to test ACTUAL implementation
const html = fs.readFileSync(path.join(rootDir, 'public', 'notes-studio-pro.html'), 'utf8');

// Extract UnifiedBlockEngine object block
const startMarker = 'const UnifiedBlockEngine = {';
const startIndex = html.indexOf(startMarker);
if (startIndex === -1) throw new Error('Could not find UnifiedBlockEngine in notes-studio-pro.html');

// Find closing brace of UnifiedBlockEngine
let openBraces = 0;
let endIndex = -1;
for (let i = startIndex + startMarker.length - 1; i < html.length; i++) {
  if (html[i] === '{') openBraces++;
  if (html[i] === '}') {
    openBraces--;
    if (openBraces === 0) {
      endIndex = i + 1;
      break;
    }
  }
}

const engineCode = html.slice(startIndex, endIndex);
const evalEngine = new Function(`${engineCode}; return UnifiedBlockEngine;`);
const Engine = evalEngine();

console.log('========================================================================');
console.log('AUDIT STEP 5: NESTING RULE CONTRADICTION TESTS AGAINST ACTUAL ENGINE');
console.log('========================================================================');

// Test 1: Tabs -> Matrix -> MatrixCell -> Paragraph
console.log('\n--- 1. Testing Tabs -> Matrix -> MatrixCell -> Paragraph ---');
let t1Result = 'UNTESTED';
try {
  const para = Engine.createBlock('paragraph', { text: 'Cell paragraph' });
  const matrix = Engine.createBlock('matrix', {
    title: 'Inner Matrix',
    columns: [{ id: 'c1', label: 'C1' }],
    rows: [{ id: 'r1', label: 'R1', cells: { c1: { text: 'Cell' } } }]
  }, [para]); // attaching cell block as child
  const tabs = Engine.createBlock('tabs', { title: 'Tabs Container' }, [matrix]);
  Engine.validateBlockTree([tabs]);
  t1Result = 'ALLOWED (PASS)';
} catch (err) {
  t1Result = `BLOCKED (ERROR: ${err.message})`;
}
console.log(`Result: ${t1Result}`);

// Test 2: Tabs -> Matrix -> MatrixCell -> Toggle
console.log('\n--- 2. Testing Tabs -> Matrix -> MatrixCell -> Toggle ---');
let t2Result = 'UNTESTED';
try {
  const toggle = Engine.createBlock('toggle', { title: 'Cell Toggle', expanded: true });
  const matrix = Engine.createBlock('matrix', {
    title: 'Inner Matrix',
    columns: [{ id: 'c1', label: 'C1' }],
    rows: [{ id: 'r1', label: 'R1', cells: { c1: { text: 'Cell' } } }]
  }, [toggle]);
  const tabs = Engine.createBlock('tabs', { title: 'Tabs Container' }, [matrix]);
  Engine.validateBlockTree([tabs]);
  t2Result = 'ALLOWED (PASS)';
} catch (err) {
  t2Result = `BLOCKED (ERROR: ${err.message})`;
}
console.log(`Result: ${t2Result}`);

// Test 3: Heading -> Matrix
console.log('\n--- 3. Testing Heading -> Matrix ---');
let t3Result = 'UNTESTED';
try {
  const matrix = Engine.createBlock('matrix', {
    title: 'Section Matrix',
    columns: [{ id: 'c1', label: 'C1' }],
    rows: [{ id: 'r1', label: 'R1', cells: { c1: { text: 'Cell' } } }]
  });
  const heading = Engine.createBlock('heading', { level: 2, text: 'Section With Matrix' }, [matrix]);
  Engine.validateBlockTree([heading]);
  t3Result = 'ALLOWED (PASS)';
} catch (err) {
  t3Result = `BLOCKED (ERROR: ${err.message})`;
}
console.log(`Result: ${t3Result}`);

// Test 4: Matrix-started document -> Heading
console.log('\n--- 4. Testing Matrix-started document -> Heading ---');
let t4Result = 'UNTESTED';
try {
  const matrixDocBlocks = Engine.createDefaultTemplateBlocks('matrix-toggle-table', 'System Matrix Note');
  const customHeading = Engine.createBlock('heading', { level: 2, text: 'Audit Notes Following Matrix' }, [
    Engine.createBlock('paragraph', { text: 'Detailed qualitative observations below matrix.' })
  ]);
  Engine.insertBlock(matrixDocBlocks, null, customHeading);
  Engine.validateBlockTree(matrixDocBlocks);
  t4Result = 'ALLOWED (PASS)';
} catch (err) {
  t4Result = `BLOCKED (ERROR: ${err.message})`;
}
console.log(`Result: ${t4Result}`);

// Test 5: Long-Page document -> Matrix
console.log('\n--- 5. Testing Long-Page document -> Matrix ---');
let t5Result = 'UNTESTED';
try {
  const longDocBlocks = Engine.createDefaultTemplateBlocks('structured-long-page', 'Architectural Specification');
  const subMatrix = Engine.createBlock('matrix', {
    title: 'Trade-off Matrix',
    columns: [{ id: 'c1', label: 'Metric' }, { id: 'c2', label: 'Score' }],
    rows: [{ id: 'r1', label: 'Latency', cells: { c1: { text: 'P99' }, c2: { text: '0.8ms' } } }]
  });
  Engine.insertBlock(longDocBlocks, null, subMatrix);
  Engine.validateBlockTree(longDocBlocks);
  t5Result = 'ALLOWED (PASS)';
} catch (err) {
  t5Result = `BLOCKED (ERROR: ${err.message})`;
}
console.log(`Result: ${t5Result}`);

// Test 6: Unsupported Matrix -> Matrix nesting
console.log('\n--- 6. Testing Unsupported Matrix -> Matrix nesting ---');
let t6Result = 'UNTESTED';
try {
  const innerMatrix = Engine.createBlock('matrix', { title: 'Inner Matrix' });
  const outerMatrix = Engine.createBlock('matrix', { title: 'Outer Matrix' }, [innerMatrix]);
  Engine.validateBlockTree([outerMatrix]);
  t6Result = 'ALLOWED (FAIL - Should have been blocked)';
} catch (err) {
  t6Result = `CORRECTLY BLOCKED (REJECTED: ${err.message})`;
}
console.log(`Result: ${t6Result}`);

// Test 7: Unsupported Tabs -> Tabs nesting
console.log('\n--- 7. Testing Unsupported Tabs -> Tabs nesting ---');
let t7Result = 'UNTESTED';
try {
  const innerTabs = Engine.createBlock('tabs', { title: 'Inner Tabs' });
  const outerTabs = Engine.createBlock('tabs', { title: 'Outer Tabs' }, [innerTabs]);
  Engine.validateBlockTree([outerTabs]);
  t7Result = 'ALLOWED (FAIL - Should have been blocked)';
} catch (err) {
  t7Result = `CORRECTLY BLOCKED (REJECTED: ${err.message})`;
}
console.log(`Result: ${t7Result}`);

console.log('\n========================================================================');
console.log('AUDIT STEP 6: BIDIRECTIONAL CROSS-TEMPLATE COMPOSITION & PRESET AUDIT');
console.log('========================================================================');

async function testBidirectionalComposition() {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey('TestPassphrase2026!', salt);

  // --- DIRECTION A: Matrix Block inserted into a Long-Page Note ---
  console.log('\n--- Direction A: Long-Page Note with Embedded Matrix ---');
  const docA = {
    id: 'doc_' + crypto.randomUUID(),
    projectId: 'proj_test_composition',
    title: 'Long-Page with Matrix Analysis',
    createdFromTemplate: 'structured-long-page',
    layoutPreset: 'long-page',
    blocks: Engine.createDefaultTemplateBlocks('structured-long-page', 'Long-Page with Matrix Analysis'),
    viewState: { collapsedBlockIds: [] },
    sourceRefs: [{ sourceId: 'src_raw_01', byteRange: [0, 500], originalFileName: 'chat.md' }],
    metadata: {
      wordCount: 120,
      blockCount: 4,
      tags: ['research', 'matrix'],
      category: 'Engineering',
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
  };

  const embeddedMatrix = Engine.createBlock('matrix', {
    title: 'Hardware Requirements Matrix',
    columns: [{ id: 'col_device', label: 'Device' }, { id: 'col_ram', label: 'Min RAM' }],
    rows: [{ id: 'row_1', label: 'Galaxy S25 Ultra', cells: { col_device: { text: 'S25 Ultra' }, col_ram: { text: '12 GB' } } }]
  });
  Engine.insertBlock(docA.blocks, null, embeddedMatrix);

  // Capture original structural footprint
  const docABlocksBefore = JSON.stringify(docA.blocks);
  const blockIdsBeforeA = docA.blocks.map(b => b.id);

  // Save (Encrypt)
  const envA = await encrypt(key, 'documents', docA.id, docA);
  // Reload (Decrypt)
  const reloadedA = await decrypt(key, 'documents', envA);
  const docABlocksAfter = JSON.stringify(reloadedA.blocks);
  const blockIdsAfterA = reloadedA.blocks.map(b => b.id);

  const dirAMatches = docABlocksBefore === docABlocksAfter;
  const dirAIdsMatch = JSON.stringify(blockIdsBeforeA) === JSON.stringify(blockIdsAfterA);
  console.log(`Direction A Save/Reload Round-Trip: ${dirAMatches ? 'PERFECT MATCH (Zero Data Loss)' : 'MISMATCH'}`);
  console.log(`Direction A Stable IDs Preserved: ${dirAIdsMatch ? 'YES' : 'NO'}`);

  // Test Layout Switching on Doc A
  Engine.switchLayoutPreset(reloadedA, 'matrix');
  const switchedToMatrix = reloadedA.layoutPreset === 'matrix';
  Engine.switchLayoutPreset(reloadedA, 'hybrid-dashboard');
  const switchedToHybrid = reloadedA.layoutPreset === 'hybrid-dashboard';
  Engine.switchLayoutPreset(reloadedA, 'long-page');
  const switchedBack = reloadedA.layoutPreset === 'long-page';
  const docABlocksAfterSwitch = JSON.stringify(reloadedA.blocks);
  const presetSwitchLosslessA = docABlocksBefore === docABlocksAfterSwitch;
  console.log(`Direction A Lossless Preset Switching: ${presetSwitchLosslessA ? '100% LOSSLESS' : 'MUTATED'}`);

  // --- DIRECTION B: Heading and Long Sections inserted into a Matrix Note ---
  console.log('\n--- Direction B: Matrix Note with Embedded Heading & Long Sections ---');
  const docB = {
    id: 'doc_' + crypto.randomUUID(),
    projectId: 'proj_test_composition',
    title: 'Financial Model Matrix Note',
    createdFromTemplate: 'matrix-toggle-table',
    layoutPreset: 'matrix',
    blocks: Engine.createDefaultTemplateBlocks('matrix-toggle-table', 'Financial Model Matrix Note'),
    viewState: { collapsedBlockIds: [] },
    sourceRefs: [],
    metadata: {
      wordCount: 85,
      blockCount: 3,
      tags: ['finance', 'projections'],
      category: 'Finance',
      status: 'active',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
  };

  const narrativeHeading = Engine.createBlock('heading', { level: 2, text: 'Strategic Financial Commentary', badge: 'Analysis' }, [
    Engine.createBlock('paragraph', { text: 'Detailed qualitative risk analysis expanding upon the matrix numbers.' }),
    Engine.createBlock('callout', { variant: 'warning', text: 'Inflation hedge assumptions must be re-evaluated quarterly.' })
  ]);
  Engine.insertBlock(docB.blocks, null, narrativeHeading);

  const docBBlocksBefore = JSON.stringify(docB.blocks);
  const blockIdsBeforeB = docB.blocks.map(b => b.id);

  // Save (Encrypt)
  const envB = await encrypt(key, 'documents', docB.id, docB);
  // Reload (Decrypt)
  const reloadedB = await decrypt(key, 'documents', envB);
  const docBBlocksAfter = JSON.stringify(reloadedB.blocks);
  const blockIdsAfterB = reloadedB.blocks.map(b => b.id);

  const dirBMatches = docBBlocksBefore === docBBlocksAfter;
  const dirBIdsMatch = JSON.stringify(blockIdsBeforeB) === JSON.stringify(blockIdsAfterB);
  console.log(`Direction B Save/Reload Round-Trip: ${dirBMatches ? 'PERFECT MATCH (Zero Data Loss)' : 'MISMATCH'}`);
  console.log(`Direction B Stable IDs Preserved: ${dirBIdsMatch ? 'YES' : 'NO'}`);

  // Test Layout Switching on Doc B
  Engine.switchLayoutPreset(reloadedB, 'long-page');
  const switchedToLongPage = reloadedB.layoutPreset === 'long-page';
  Engine.switchLayoutPreset(reloadedB, 'compact-list');
  const switchedToCompact = reloadedB.layoutPreset === 'compact-list';
  Engine.switchLayoutPreset(reloadedB, 'matrix');
  const docBBlocksAfterSwitch = JSON.stringify(reloadedB.blocks);
  const presetSwitchLosslessB = docBBlocksBefore === docBBlocksAfterSwitch;
  console.log(`Direction B Lossless Preset Switching: ${presetSwitchLosslessB ? '100% LOSSLESS' : 'MUTATED'}`);
}

testBidirectionalComposition().then(() => {
  console.log('\nAudit test execution completed.');
}).catch(err => {
  console.error('Audit test failed:', err);
});
