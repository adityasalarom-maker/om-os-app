#!/usr/bin/env node
/**
 * Live Browser IndexedDB Backup Orchestrator
 * Clones the live browser profile's LevelDB to an isolated sandbox to bypass singleton lock,
 * runs native Chrome against the identical same-origin LevelDB,
 * extracts om_os_notes_pro_vault_db, verifies isolated restore, and persists snapshot.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const backupDir = path.join(rootDir, 'version_backups');

const PORT = 8080;
const CHROME_PATH = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const LOCAL_APP_DATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const LIVE_CHROME_LEVELDB = path.join(LOCAL_APP_DATA, 'Google', 'Chrome', 'User Data', 'Default', 'IndexedDB', 'http_localhost_8080.indexeddb.leveldb');
const SANDBOX_PROFILE_DIR = path.join(os.tmpdir(), 'om_os_live_browser_backup_profile');

async function main() {
  console.log('========================================================================');
  console.log('STEP ZERO: ACTUAL SAME-ORIGIN BROWSER INDEXEDDB BACKUP ORCHESTRATION');
  console.log('========================================================================');

  // 1. Prepare sandbox profile with exact clone of live browser IndexedDB LevelDB
  const targetLevelDbDir = path.join(SANDBOX_PROFILE_DIR, 'Default', 'IndexedDB', 'http_localhost_8080.indexeddb.leveldb');
  console.log(`[Clone Engine] Preparing isolated profile sandbox: ${SANDBOX_PROFILE_DIR}`);
  if (fs.existsSync(SANDBOX_PROFILE_DIR)) {
    fs.rmSync(SANDBOX_PROFILE_DIR, { recursive: true, force: true });
  }
  fs.mkdirSync(targetLevelDbDir, { recursive: true });

  if (fs.existsSync(LIVE_CHROME_LEVELDB)) {
    console.log(`[Clone Engine] Cloning live Chrome LevelDB from: ${LIVE_CHROME_LEVELDB}`);
    fs.cpSync(LIVE_CHROME_LEVELDB, targetLevelDbDir, { recursive: true });
    const copiedFiles = fs.readdirSync(targetLevelDbDir);
    console.log(`[Clone Engine] Cloned ${copiedFiles.length} LevelDB storage files into sandbox profile.`);
  } else {
    console.log(`[Clone Engine] Live LevelDB directory does not exist yet (clean profile).`);
  }

  let resolveBackup;
  let rejectBackup;
  const backupPromise = new Promise((res, rej) => {
    resolveBackup = res;
    rejectBackup = rej;
  });

  // 2. Create HTTP server on port 8080
  const server = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/save-projects-backup') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        console.log('[Server] Received backup payload from browser.');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'received' }));
        resolveBackup(body);
      });
      return;
    }

    const cleanUrl = req.url.split('?')[0];
    let filePath = cleanUrl === '/' || cleanUrl === '/browser-projects-vault-backup.html'
      ? path.join(__dirname, 'browser-projects-vault-backup.html')
      : path.join(publicDir, cleanUrl);
    if (!fs.existsSync(filePath)) {
      filePath = path.join(rootDir, cleanUrl);
    }

    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath);
      const mimeTypes = {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.json': 'application/json'
      };
      res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'text/plain' });
      res.end(fs.readFileSync(filePath));
    } else {
      res.writeHead(404);
      res.end('Not Found');
    }
  });

  await new Promise(r => server.listen(PORT, r));
  console.log(`[Server] Live backup bridge listening on http://localhost:${PORT}/`);

  // 3. Launch Chrome headless against sandbox profile
  const targetUrl = `http://localhost:${PORT}/browser-projects-vault-backup.html`;
  console.log(`[Chrome] Launching Chrome against sandbox profile...`);
  console.log(`[Chrome] Target: ${targetUrl}`);

  const chromeProc = spawn(CHROME_PATH, [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    `--user-data-dir=${SANDBOX_PROFILE_DIR}`,
    targetUrl
  ]);

  // Timeout safety
  const timeout = setTimeout(() => {
    rejectBackup(new Error('Browser backup timed out after 30 seconds.'));
  }, 30000);

  try {
    const rawBackup = await backupPromise;
    clearTimeout(timeout);
    try { chromeProc.kill(); } catch {}
    await new Promise(r => server.close(r));

    const manifest = JSON.parse(rawBackup);
    if (manifest.error) {
      throw new Error(`Browser execution returned error: ${manifest.error}`);
    }

    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFilePath = path.join(backupDir, `live_browser_projects_db_snapshot_${timestamp}.json`);
    fs.writeFileSync(backupFilePath, JSON.stringify(manifest, null, 2), 'utf8');

    console.log('\n========================================================================');
    console.log('LIVE BROWSER DATABASE INSPECTION & BACKUP REPORT');
    console.log('========================================================================');
    console.log(`Origin:              ${manifest.origin}`);
    console.log(`Database Name:       ${manifest.databaseName}`);
    console.log(`Database Exists:     ${manifest.databaseExists ? 'YES (Present in Browser)' : 'NO (Uninitialized in Browser Profile)'}`);
    console.log(`Database Version:    ${manifest.version}`);
    console.log(`Export Timestamp:    ${manifest.exportedAt}`);
    console.log(`Discovered DBs:      ${JSON.stringify(manifest.discoveredDatabasesAtOrigin)}`);
    console.log(`Data Checksum:       ${manifest.dataChecksumSha256}`);
    console.log(`Backup Written To:   ${backupFilePath}`);
    console.log('\n--- Actual Store Record Counts ---');
    for (const [store, count] of Object.entries(manifest.storeCounts)) {
      console.log(`  • ${store.padEnd(24)}: ${count} records`);
    }

    console.log('\n--- Isolated Restore Verification ---');
    console.log(`Restore Passed:      ${manifest.isolatedRestoreVerification?.passed ? 'YES (100% MATCH)' : 'NO'}`);
    console.log(`Temp DB Used:        ${manifest.isolatedRestoreVerification?.tempDatabaseUsed}`);
    console.log(`Temp DB Deleted:     ${manifest.isolatedRestoreVerification?.tempDatabaseDeleted}`);
    console.log(`Restored Checksum:   ${manifest.isolatedRestoreVerification?.restoredChecksumSha256}`);
    console.log(`Checksum Match:      ${manifest.dataChecksumSha256 === manifest.isolatedRestoreVerification?.restoredChecksumSha256 ? 'TRUE' : 'FALSE'}`);
    if (manifest.isolatedRestoreVerification?.mismatches?.length > 0) {
      console.log(`Mismatches:          ${manifest.isolatedRestoreVerification.mismatches.join('; ')}`);
    }
    console.log('========================================================================\n');

    // Clean up sandbox profile
    try {
      fs.rmSync(SANDBOX_PROFILE_DIR, { recursive: true, force: true });
    } catch {}

    process.exit(0);
  } catch (err) {
    clearTimeout(timeout);
    try { chromeProc.kill(); } catch {}
    try { server.close(); } catch {}
    console.error(`FATAL: ${err.message}`);
    process.exit(1);
  }
}

main();
