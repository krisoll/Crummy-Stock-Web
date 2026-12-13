#!/usr/bin/env node
/*
 * Shared conformance harness for the Crummy Stock sync format (docs/SYNC.md).
 *
 * It runs the *desktop* engine by extracting the marked pure block straight out of the shipped
 * file, so the code under test is the code users actually run. The Android engine is graded
 * against the same fixtures by SyncVectorTest.kt. If a vector passes here and there, the two
 * apps agree; if they disagree, this file is the tie-breaker.
 *
 *   node sync-vectors/harness.mjs                 # every vector, engine read from index.html
 *   node sync-vectors/harness.mjs merge-basic      # one vector
 *   node sync-vectors/harness.mjs --file engine.js # engine read from a standalone file (development)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
let engineFile = null;
let only = null;
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--file') { engineFile = argv[++i]; continue }
  only = argv[i];
}
const candidates = [
  path.join(here, '..', 'index.html'),
  path.join(here, '..', 'release', 'index.html'),
];
const appFile = candidates.find((file) => fs.existsSync(file));
if (!appFile) {
  console.error('App HTML not found. Looked for:\n  ' + candidates.join('\n  '));
  process.exit(2);
}

/* ---------- pull the pure engine out of the app ---------- */
let engine;
if (engineFile) {
  engine = fs.readFileSync(engineFile, 'utf8');
} else {
  const html = fs.readFileSync(appFile, 'utf8');
  const START = '/* SYNC-ENGINE-START */';
  const END = '/* SYNC-ENGINE-END */';
  const from = html.indexOf(START), to = html.indexOf(END);
  if (from < 0 || to < 0) { console.error('SYNC-ENGINE markers not found in ' + appFile); process.exit(2) }
  engine = html.slice(from + START.length, to);
}
const sync = new Function(engine + '\nreturn {syncMerge, syncEmptyState, syncSortState, syncAssignIds, syncCollectRev, syncStockFor, syncStockByProduct, syncStockTotal, syncStableStringify, syncMissingBlobs, syncRandomUuid, syncIsUuid, SYNC_CATALOG_KEYS};')();
if (typeof sync.syncMerge !== 'function') { console.error('the engine block does not expose syncMerge'); process.exit(2) }
/* Identity is the one primitive no fixture can pin to a constant, so it is asserted here: a
   generator that does not produce the 8-4-4-4-12 shape silently re-mints every uuid. */
if (!sync.syncIsUuid(sync.syncRandomUuid())) { console.error('syncRandomUuid() does not match syncIsUuid()'); process.exit(2) }

/* ---------- assertions ---------- */
let bad = [], details = [], ran = 0, checked = 0;
function clone(v) { return v == null ? v : JSON.parse(JSON.stringify(v)) }
function eq(a, b) { return sync.syncStableStringify(a) === sync.syncStableStringify(b) }
function ok(name, label, cond, got, want) {
  checked++;
  if (cond) return;
  bad.push(name + ' :: ' + label);
  details.push('  expected ' + brief(want) + '\n  got      ' + brief(got));
}
function same(name, label, got, want) { return ok(name, label, eq(clone(got), clone(want)), got, want) }
function brief(v) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 1200 ? s.slice(0, 1200) + '…' : s;
}

/* Deterministic v4s, so the ids vector is reproducible. */
function makeUuidGen() {
  let n = 0;
  const hex = (s, len) => { while (s.length < len) s = '0' + s; return s.slice(0, len) };
  return () => {
    n++;
    const b = hex(n.toString(16), 12);
    return hex('a' + b, 8) + '-' + hex(b.slice(0, 4), 4) + '-4' + b.slice(4, 7)
      + '-8' + b.slice(7, 10) + '-' + hex(b + b + b, 12);
  };
}

function runIdsVector(v) {
  const db = clone(v.dbIn);
  const gen = makeUuidGen();
  const res = sync.syncAssignIds(db, v.nowMs, gen);
  ok(v.name, 'assignIds returns an added count', res && typeof res.added === 'number', res, '{added:n}');
  const re = new RegExp(v.uuidPattern);
  const want = v.expect.counts;
  for (const key of Object.keys(want)) {
    const rows = db[key] || [];
    ok(v.name, 'ids ' + key + ' count', rows.length === want[key], rows.length, want[key]);
    rows.forEach((r, i) => {
      const label = 'ids ' + key + '[' + i + ']';
      ok(v.name, label + ' uuid present', r.uuid, 'a uuid');
      if (key !== 'productTags') ok(v.name, label + ' uuid shape', re.test(String(r.uuid)), r.uuid, 'lowercase v4');
      ok(v.name, label + ' at stamped', typeof r.at === 'number' && r.at > 0, r.at, '> 0');
      ok(v.name, label + ' dirty stamped', typeof r.dirty === 'number', r.dirty, '0 or 1');
      ok(v.name, label + ' syncSeq stamped', typeof r.syncSeq === 'number', r.syncSeq, 'a number');
    });
  }
  (v.expect.preservedUuids || []).forEach((p) => {
    same(v.name, 'ids keeps the uuid of ' + p.where + '[' + p.index + ']', db[p.where][p.index].uuid, p.uuid);
  });
  (v.expect.preservedAt || []).forEach((p) => {
    same(v.name, 'ids keeps at on ' + p.where + '[' + p.index + ']', db[p.where][p.index].at, p.at);
  });
  const n = v.expect.newlyStamped;
  if (n) {
    const row = db[n.where][n.index];
    ['at', 'dirty', 'syncSeq'].forEach((k) => same(v.name, 'ids stamps ' + n.where + '[' + n.index + '].' + k, row[k], n[k]));
  }
  (v.expect.preservedFields || []).forEach((p) => {
    const row = db[p.where][p.index];
    Object.keys(p).forEach((k) => {
      if (k === 'where' || k === 'index') return;
      same(v.name, 'ids leaves ' + p.where + '[' + p.index + '].' + k + ' alone', row[k], p[k]);
    });
  });
  if (v.expect.linesLinkToOrders) {
    const byOrderId = {}, byProductId = {};
    db.orders.forEach((o) => { byOrderId[String(o.orderId)] = o.uuid });
    db.products.forEach((p) => { byProductId[String(p.id)] = p.uuid });
    db.sales.forEach((l, i) => {
      same(v.name, 'ids sales[' + i + '] productUuid follows productId', l.productUuid, byProductId[String(l.productId)]);
      same(v.name, 'ids sales[' + i + '] orderUuid follows orderId', l.orderUuid, byOrderId[String(l.orderId)]);
    });
    (db.legacySales || []).forEach((l, i) => {
      same(v.name, 'ids legacySales[' + i + '] productUuid follows productId', l.productUuid, byProductId[String(l.productId)]);
    });
    (db.promos || []).forEach((p, i) => {
      same(v.name, 'ids promos[' + i + '] categoryUuid follows categoryId', p.categoryUuid,
        (db.categories.find((c) => String(c.id) === String(p.categoryId)) || {}).uuid || '');
    });
  }
  if (v.expect.productTagsGetCompositeUuid) {
    const p = db.products[0], g = db.tags[0];
    const link = db.productTags.find((x) => String(x.productId) === String(p.id) && String(x.tagId) === String(g.id));
    ok(v.name, 'ids productTags link exists', !!link, link, 'the link row');
    if (link) same(v.name, 'ids productTags uuid is product|tag', link.uuid, p.uuid + '|' + g.uuid);
  }
  if (v.expect.stableOnSecondRun) {
    const before = sync.syncStableStringify(db);
    const again = sync.syncAssignIds(db, v.nowMs + 999999, makeUuidGen());
    ok(v.name, 'ids second run adds nothing', again.added === 0, again, '{added:0}');
    same(v.name, 'ids is idempotent — a second run must not renumber the shop', db, JSON.parse(before));
  }
}

function runCollectVector(v) {
  const made = sync.syncCollectRev({ state: clone(v.state), ctx: clone(v.ctx), hub: clone(v.hub),
    hubState: v.hubState ? clone(v.hubState) : null, baseState: v.baseState ? clone(v.baseState) : null, now: v.nowMs, full: !!v.full });
  if (v.expect.rev === null) { ok(v.name, 'collect returns null when nothing is dirty', made === null, made, 'null'); return }
  same(v.name, 'collect rev', made, v.expect.rev);
}

function runMergeVector(v) {
  const out = sync.syncMerge({
    local: v.local ? clone(v.local) : null,
    base: v.base ? clone(v.base) : null,
    hub: clone(v.hub),
    snapshot: v.snapshot ? clone(v.snapshot) : null,
    revs: clone(v.revs),
    ctx: clone(v.ctx)
  });
  const want = v.expect;
  same(v.name, 'lastAppliedSeq', out.lastAppliedSeq, want.lastAppliedSeq);
  same(v.name, 'state', out.state, want.state);
  same(v.name, 'conflicts', out.conflicts, want.conflicts || []);
  same(v.name, 'myStock', sync.syncStockFor(out.state, v.ctx.me.locationId), want.myStock);
  /* Idempotence is the property that makes a retried sync safe: replaying the same revs the
     second time must be a no-op, because lastAppliedSeq has moved past them. The seq lives on
     the snapshot file, not inside the state, so the replay reads it from the envelope. */
  var snap = Object.assign({ seq: out.lastAppliedSeq }, clone(out.state));
  const twice = sync.syncMerge({
    local: null, hub: clone(v.hub), snapshot: snap, revs: clone(v.revs),
    ctx: Object.assign(clone(v.ctx), { lastAppliedSeq: out.lastAppliedSeq })
  });
  same(v.name, 'replaying from the merged state changes nothing', twice.state, want.state);
}

const files = fs.readdirSync(here).filter((f) => f.endsWith('.json')).sort();
for (const f of files) {
  const v = JSON.parse(fs.readFileSync(path.join(here, f), 'utf8'));
  if (only && v.name !== only) continue;
  ran++;
  if (v.check === 'ids') runIdsVector(v);
  else if (v.check === 'collect') runCollectVector(v);
  else runMergeVector(v);
}

if (bad.length) {
  console.error(bad.length + ' assertion(s) failed over ' + ran + ' vector(s) (' + checked + ' checks):\n');
  bad.forEach((b, i) => console.error('- ' + b + '\n' + details[i]));
  process.exit(1);
}
console.log('sync vectors: ' + ran + ' passed (' + checked + ' assertions)');
