#!/usr/bin/env node
/**
 * scripts/verify-reciters.mjs
 * Live HTTP/Range matrix verification for all 10 reciters × 114 surahs
 * using the canonical candidate URLs from frontend/shared.js.
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function loadSharedExports() {
  const sharedPath = path.join(ROOT_DIR, 'frontend', 'shared.js');
  const code = fs.readFileSync(sharedPath, 'utf8');
  const sandbox = {
    module: { exports: {} },
    exports: {},
    console,
    Date,
    Math,
    Array,
    Object,
    Number,
    String,
    Boolean,
    JSON,
    Intl,
    RegExp,
    Set,
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.module.exports;
}

function hasMp3Signature(buf) {
  if (!buf || buf.length < 3) return false;
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true; // ID3
  return buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0; // MPEG frame sync
}

async function probeUrl(url, verifyBytes = false) {
  const headers = { 'User-Agent': 'Noor-Quran-Reciter-Verifier/3.0' };
  try {
    if (verifyBytes) {
      const res = await fetch(url, {
        method: 'GET',
        headers: { ...headers, Range: 'bytes=0-1023' },
        signal: AbortSignal.timeout(9000),
      });
      const buf = Buffer.from(await res.arrayBuffer());
      const ok = (res.status === 200 || res.status === 206) && hasMp3Signature(buf);
      return { ok, status: res.status, ct: res.headers.get('content-type') || '', bytes: buf.length };
    }
    const res = await fetch(url, {
      method: 'HEAD',
      headers,
      signal: AbortSignal.timeout(7000),
    });
    if (res.status === 405 || res.status === 501) {
      return probeUrl(url, true);
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const ok =
      (res.status === 200 || res.status === 206) &&
      (!ct || ct.includes('audio') || ct.includes('octet-stream'));
    return { ok, status: res.status, ct, bytes: Number(res.headers.get('content-length') || 0) };
  } catch (err) {
    return { ok: false, status: null, err: err.message };
  }
}

async function checkSurahWithMirrors(reciterId, surahNum, candidates, verifyBytes) {
  for (let i = 0; i < candidates.length; i++) {
    const res = await probeUrl(candidates[i], verifyBytes);
    if (res.ok) return { ok: true, surahNum, url: candidates[i], mirrorIdx: i, status: res.status };
  }
  return { ok: false, surahNum, candidates };
}

async function main() {
  const quick = process.argv.includes('--quick');
  const shared = loadSharedExports();
  const availJson = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'frontend', 'data', 'reciter-availability.json'), 'utf8')
  );

  const reciters = shared.RECITERS || [];
  if (reciters.length !== 10) {
    throw new Error(`Expected 10 reciters, got ${reciters.length}`);
  }

  console.log(`=== Verifying 10 Reciters (${quick ? 'quick spot' : 'full 976 pairs'}) ===\n`);

  const failures = [];
  let totalChecked = 0;

  for (const r of reciters) {
    const availSurahs = shared.getReciterAvailableSurahs(r.id).map((s) => s.n);
    const jsonList = availJson[r.id] || [];
    if (JSON.stringify(availSurahs) !== JSON.stringify(jsonList)) {
      failures.push(
        `${r.id}: mismatch between shared.js availability (${availSurahs.length}) and JSON (${jsonList.length})`
      );
    }

    const targets = quick
      ? availSurahs.filter(
          (n, idx) =>
            idx === 0 || idx === availSurahs.length - 1 || [1, 18, 29, 36, 45, 58, 65, 114].includes(n)
        )
      : availSurahs;

    let okCount = 0;
    const batchSize = 19;
    for (let i = 0; i < targets.length; i += batchSize) {
      const batch = targets.slice(i, i + batchSize);
      const results = await Promise.all(
        batch.map((sn) => {
          const urls = shared.getReciterSurahCandidates(r.id, sn);
          const verifyBytes = sn === 1 || sn === 36 || sn === 45 || sn === 114 || availSurahs.length < 114;
          return checkSurahWithMirrors(r.id, sn, urls, verifyBytes);
        })
      );
      for (const res of results) {
        totalChecked++;
        if (res.ok) okCount++;
        else
          failures.push(`${r.id} surah ${res.surahNum}: all mirrors failed (${res.candidates.join(', ')})`);
      }
    }

    const ayahReady = shared.reciterSupportsAyahAudio(r.id);
    console.log(
      `${r.id.padEnd(20)} | avail=${String(availSurahs.length).padStart(3)}/114 | checked=${String(okCount).padStart(3)}/${targets.length} | perAyah=${ayahReady ? 'yes' : 'surah-fallback'}`
    );
  }

  console.log('\n--- Checking Per-Ayah Audio Sources (EveryAyah) ---');
  for (const r of reciters) {
    if (!shared.reciterSupportsAyahAudio(r.id)) continue;
    for (const [s, a] of [
      [1, 1],
      [2, 255],
      [114, 6],
    ]) {
      const urls = shared.getReciterAyahCandidates(r.id, s, a);
      const res = await checkSurahWithMirrors(r.id, `${s}:${a}`, urls, true);
      totalChecked++;
      if (!res.ok) failures.push(`${r.id} ayah ${s}:${a}: ${urls.join(', ')}`);
      else console.log(`[PASS] ${r.id.padEnd(18)} ayah ${s}:${a} -> HTTP ${res.status}`);
    }
  }

  if (failures.length) {
    console.error(`\n❌ Verification failed (${failures.length} failure(s) out of ${totalChecked} checks):`);
    failures.forEach((f) => console.error('  • ' + f));
    process.exit(1);
  }
  console.log(`\n✅ ALL RECITER MATRIX CHECKS PASSED (${totalChecked}/${totalChecked} verified cleanly)!`);
}

main().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
