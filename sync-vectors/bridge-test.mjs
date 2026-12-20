import fs from 'node:fs';
import vm from 'node:vm';
import nodeCrypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* Two independent app instances share one in-memory hub. This is the end-to-end counterpart to
   the fixture harness: the fixtures pin the merge rules, this pins the wiring around them and the
   shared-stock behaviour across repeated syncs. */
const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, '..', 'index.html');
const html = fs.readFileSync(APP, 'utf8');
const start = html.indexOf('<script>', html.indexOf('id="logoAnim"'));
const from = html.indexOf('>', start) + 1;
const to = html.indexOf('</script>', from);
let CODE = html.slice(from, to);
const cut = CODE.indexOf('initLogo();\ninitCurrency();');
if (cut < 0) throw new Error('bootstrap not found');
CODE = CODE.slice(0, cut);

function fakeEl() {
  return {
    style: {}, dataset: {}, classList: { add(){}, remove(){}, contains(){ return false } },
    value: '', textContent: '', innerHTML: '', checked: false, hidden: false,
    appendChild(){}, removeChild(){}, remove(){}, focus(){}, close(){},
    addEventListener(){}, removeEventListener(){}, setAttribute(){}, getAttribute(){ return null },
    querySelector(){ return fakeEl() }, querySelectorAll(){ return [] },
    closest(){ return null }, showModal(){}, scrollIntoView(){},
  };
}

function makeDevice(name) {
  const mem = new Map();
  const ctx = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    document: {
      getElementById(){ return fakeEl() }, querySelector(){ return fakeEl() },
      querySelectorAll(){ return [] }, createElement(){ return fakeEl() },
      addEventListener(){}, body: fakeEl(), documentElement: fakeEl(),
    },
    window: { matchMedia: () => ({ matches: false, addEventListener(){} }), addEventListener(){}, scrollTo(){} },
    navigator: { languages: ['en'], language: 'en' },
    localStorage: { getItem: k => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: k => mem.delete(k) },
    indexedDB: undefined,
    crypto: { getRandomValues: b => nodeCrypto.randomFillSync(b) },
    fetch: () => Promise.reject(new Error('offline')),
    Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, isNaN, parseInt, parseFloat,
    Uint8Array, Uint32Array, TextEncoder, TextDecoder, URL,
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    confirm: () => true, alert: () => {},
    location: { href: 'file:///a.html' },
    JSZip: class {}, qrcode: () => ({ addData(){}, make(){}, createSvgTag(){ return '' } }),
  };
  ctx.window.document = ctx.document;
  ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(CODE, ctx, { filename: name + '.js' });

  /* memory IndexedDB stand-in */
  const db = new Map();
  ctx.kv = (mode, fn) => Promise.resolve().then(() => {
    const s = { get: k => db.get(k), put: (v, k) => { db.set(k, v); return v }, delete: k => db.delete(k), clear: () => db.clear() };
    return fn(s);
  });
  ctx.save = () => Promise.resolve(true);
  ctx.toasts = [];
  ctx.toast = m => ctx.toasts.push(m);
  return ctx;
}

/* one shared fake hub */
function makeHub() {
  const files = new Map();
  let token = '';
  const impl = {
    name: 'fake',
    list: () => Promise.resolve({ tree: Object.fromEntries([...files.keys()].map(p => [p, p])), files: [] }),
    readText: p => files.has(p) ? Promise.resolve(files.get(p)) : Promise.reject(new Error('missing ' + p)),
    readBytes: p => files.has(p) ? Promise.resolve(new Uint8Array(Buffer.from(files.get(p), 'base64'))) : Promise.reject(new Error('missing ' + p)),
    commit: (c, list, hubText) => {
      for (const f of list) {
        if (f.keepExisting && files.has(f.path)) continue;
        files.set(f.path, f.text != null ? f.text : Buffer.from(f.bytes).toString('base64'));
      }
      files.set('stock-sync/hub.json', hubText);
      token = 'tok' + files.size;
      return Promise.resolve({ sha: token });
    },
  };
  return {
    files,
    attach(ctx) {
      ctx.syncTransport = () => ({ impl, open: () => Promise.resolve({ token, dir: null }) });
    },
  };
}

const good = [];
const bad = [];
function check(label, cond, extra) { (cond ? good : bad).push(label + (cond ? '' : ' :: ' + JSON.stringify(extra))); }
const settle = () => new Promise(r => setTimeout(r, 30));

function emptyDb() {
  return {
    settings: {}, categories: [], products: [], productTags: [], tags: [], promos: [], orders: [], sales: [], legacySales: [],
    syncRequests: [], syncTombstones: [], syncImages: [], syncApplied: [], syncLocations: [],
    locationStock: [], stockEvents: [],
  };
}
function newShop(dev, cfg, db) {
  dev.S.db = Object.assign(emptyDb(), db || {});
  dev.S.imgs = {};
  const c = dev.syncCfg();
  Object.assign(c, { enabled: true, transport: 'github', repo: 'me/hub', branch: 'main', prefix: 'stock-sync', photos: false,
    deviceId: '', locationId: '', hubId: '', role: 'main', locationName: '', deviceName: '', stockPoolId: '', lastSeq: 0, lastSyncAt: 0, skipStockSeed: false }, cfg);
  dev.syncEnsureIdentity();
  dev.syncMigrate();
}
function product(dev, uuid) { return (dev.S.db.products || []).find(p => p.uuid === uuid); }
function events(dev) { return dev.S.db.stockEvents || []; }
function conflictCount(dev) { return events(dev).filter(e => dev.syncNum(e.conflicted)).length; }
function adjust(dev, uuid, delta, reason) {
  const p = product(dev, uuid);
  dev.syncStockDelta(p, delta, reason || 'sale');
  return dev.save();
}
function stocktake(dev, uuid, quantity) {
  const p = product(dev, uuid);
  const before = p.quantity;
  p.quantity = quantity;
  dev.syncRecordStock(p, quantity - before, 'stocktake', '', 'stocktake', dev.syncNum(p.stockSeq), p.stockAt || p.at || 0);
  dev.syncTouchStock(p);
  dev.flags(p);
  return dev.save();
}

async function main() {
  const hub = makeHub();
  const A = makeDevice('A');
  const B = makeDevice('B');
  const C = makeDevice('C');
  const D = makeDevice('D');
  const E = makeDevice('E');
  hub.attach(A); hub.attach(B); hub.attach(C); hub.attach(D); hub.attach(E);

  /* ---- shop A seeds the hub with shared stock ---- */
  newShop(A, { role: 'main', locationName: 'Main', deviceName: 'A' }, {
    categories: [{ id: 1, name: 'Drinks' }],
    products: [
      { id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 10, categoryId: 1 },
      { id: 2, name: 'Water', barcode: 'W1', priceCents: 100, quantity: 4, categoryId: 1 },
    ],
  });
  const cola = A.S.db.products[0].uuid, water = A.S.db.products[1].uuid;
  check('A has opening events', events(A).length === 2, events(A));
  await A.syncRun('sync');
  const H1 = JSON.parse(hub.files.get('stock-sync/hub.json') || '{}');
  check('hub created at v3', H1.format === 'crummystock.hub' && H1.version === 3 && !!H1.stockPoolId, H1);
  check('A stock stays 10 and 4', product(A, cola).quantity === 10 && product(A, water).quantity === 4, A.S.db.products);

  /* Repeated syncs alone must never change quantities. */
  for (let i = 0; i < 4; i++) {
    await A.syncRun('sync');
    check('A solo sync ' + i + ' keeps stock', product(A, cola).quantity === 10 && product(A, water).quantity === 4, A.S.db.products);
  }
  check('A solo sync keeps ledger', events(A).length === 2, events(A));

  /* ---- fresh empty shop B adopts the shared quantity ---- */
  newShop(B, { role: 'sub', locationName: 'Stall', deviceName: 'B' }, {});
  await B.syncRun('sync');
  check('B pulled both products', !!product(B, cola) && !!product(B, water), B.S.db.products);
  check('B starts from shared stock', product(B, cola) && product(B, cola).quantity === 10 && product(B, water).quantity === 4, B.S.db.products);
  check('B pulled ledger', events(B).length === 2, events(B));
  for (let i = 0; i < 4; i++) {
    await B.syncRun('sync');
    await A.syncRun('sync');
    check('A/B cycle ' + i + ' stable', product(A, cola).quantity === 10 && product(B, cola).quantity === 10 && events(A).length === 2 && events(B).length === 2,
      { A: product(A, cola), B: product(B, cola), ae: events(A).length, be: events(B).length });
  }

  /* ---- C has its own stock and chooses Replace: must NOT double to 20 ---- */
  newShop(C, { role: 'sub', locationName: 'Old shop', deviceName: 'C' }, {
    products: [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 10, categoryId: null, uuid: cola }],
  });
  await C.syncRun('sync');
  check('C prompted to join the pool', !!C.SYNC.poolJoin && C.SYNC.poolJoin.hubPoolId === H1.stockPoolId, C.SYNC.poolJoin);
  C.syncPoolJoinReplace();
  await settle();
  check('C replace adopts hub stock (not 20)', product(C, cola).quantity === 10, product(C, cola));
  check('C replace keeps only hub ledger', events(C).length === 2, events(C));
  check('C replace disabled legacy seeding', C.syncCfg().skipStockSeed === true, C.syncCfg());
  await A.syncRun('sync');
  check('A still 10 after C replace', product(A, cola).quantity === 10, product(A, cola));
  for (let i = 0; i < 3; i++) {
    await C.syncRun('sync');
    await A.syncRun('sync');
    check('A/C cycle ' + i + ' stable at 10', product(C, cola).quantity === 10 && product(A, cola).quantity === 10 && events(A).length === 2, { c: product(C, cola), a: product(A, cola) });
  }

  /* ---- D has its own stock and chooses Add: 10 + 5 = 15 once, then stable ---- */
  newShop(D, { role: 'sub', locationName: 'Second shop', deviceName: 'D' }, {
    products: [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 5, categoryId: null, uuid: cola }],
  });
  await D.syncRun('sync');
  check('D prompted to join the pool', !!D.SYNC.poolJoin, D.SYNC.poolJoin);
  D.syncPoolJoinAdd();
  await settle();
  check('D add gives 15 once', product(D, cola).quantity === 15, product(D, cola));
  check('D add disabled legacy seeding', D.syncCfg().skipStockSeed === true, D.syncCfg());
  await A.syncRun('sync');
  check('A sees 15 after D add', product(A, cola).quantity === 15, product(A, cola));
  for (let i = 0; i < 3; i++) {
    await D.syncRun('sync');
    await A.syncRun('sync');
    await C.syncRun('sync');
    check('A/C/D cycle ' + i + ' stable at 15', product(A, cola).quantity === 15 && product(C, cola).quantity === 15 && product(D, cola).quantity === 15,
      { a: product(A, cola), c: product(C, cola), d: product(D, cola) });
  }

  /* ---- offline movements on two devices both count once ---- */
  adjust(A, cola, -2, 'sale');
  adjust(D, cola, -3, 'sale');
  await A.syncRun('sync');
  await D.syncRun('sync');
  await A.syncRun('sync');
  await D.syncRun('sync');
  check('offline sales converge to 10', product(A, cola).quantity === 10 && product(D, cola).quantity === 10, { a: product(A, cola), d: product(D, cola) });
  for (let i = 0; i < 3; i++) {
    await A.syncRun('sync');
    await D.syncRun('sync');
    check('post-sale cycle ' + i + ' stable', product(A, cola).quantity === 10 && product(D, cola).quantity === 10, { a: product(A, cola), d: product(D, cola) });
  }

  /* ---- stale stocktake is flagged, not applied on top of a newer sale ---- */
  stocktake(D, cola, 4);
  adjust(A, cola, -1, 'sale');
  await A.syncRun('sync');
  await D.syncRun('sync');
  check('stale stocktake not applied', product(D, cola).quantity === 9, product(D, cola));
  check('stale stocktake flagged on D', conflictCount(D) === 1, events(D));
  await A.syncRun('sync');
  check('stale stocktake flagged on A', product(A, cola).quantity === 9 && conflictCount(A) >= 1, { product: product(A, cola), conflicts: events(A) });

  /* A fresh count after the conflict is accepted. */
  stocktake(D, cola, 7);
  await D.syncRun('sync');
  await A.syncRun('sync');
  check('fresh stocktake converges to 7', product(D, cola).quantity === 7 && product(A, cola).quantity === 7, { d: product(D, cola), a: product(A, cola) });

  /* ---- new empty device E adopts without adding anything ---- */
  newShop(E, { role: 'sub', locationName: 'Till 2', deviceName: 'E' }, {});
  await E.syncRun('sync');
  check('E adopts 7 and 4', product(E, cola).quantity === 7 && product(E, water).quantity === 4, E.S.db.products);
  const eEvents = events(E).length;
  for (let i = 0; i < 3; i++) {
    await E.syncRun('sync');
    await A.syncRun('sync');
    check('E cycle ' + i + ' stable', product(E, cola).quantity === 7 && product(A, cola).quantity === 7 && events(E).length === eEvents, { e: product(E, cola), a: product(A, cola), ee: events(E).length });
  }

  /* ---- guide: a v2 hub converts to one pool on Main, summing location rows ---- */
  const legacy = makeHub();
  const M = makeDevice('M');
  const N = makeDevice('N');
  legacy.attach(M); legacy.attach(N);
  const legacyHub = {
    format: 'crummystock.hub', version: 2, hubId: 'hub-abcd1234', createdAt: 1, updatedAt: 1, updatedBy: 'dev-aaaaaaaaaaaa',
    seq: 1, head: 'r000001-dev-aaaaaaaaaaaa', snapshotSeq: 0, snapshotPath: '', catalogOwner: 'dev-aaaaaaaaaaaa',
    mainLocation: 'loc-11111111',
    locations: [
      { locationId: 'loc-11111111', name: 'Main', role: 'main', createdAt: 1, createdBy: 'dev-aaaaaaaaaaaa', lastSeenAt: 1 },
      { locationId: 'loc-22222222', name: 'Branch', role: 'sub', createdAt: 1, createdBy: 'dev-bbbbbbbbbbbb', lastSeenAt: 1 },
    ],
    devices: [],
    revs: [{ seq: 1, revId: 'r000001-dev-aaaaaaaaaaaa', path: 'revs/r000001-dev-aaaaaaaaaaaa.json', deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', at: 1, changes: { catalog: 1, stock: 2 } }],
  };
  const legacyProduct = '22222222-2222-4222-8222-222222222222';
  const legacyRev = {
    format: 'crummystock.rev', version: 2, revId: 'r000001-dev-aaaaaaaaaaaa', seq: 1, prevSeq: 0, at: 1,
    deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', appVersion: 'old', ops: [
      { op: 'set', kind: 'product', uuid: legacyProduct, at: 1, fields: { name: 'Bread', barcode: 'BR1', priceCents: 200, categoryUuid: '', imageHash: '' } },
      { op: 'stock', uuid: legacyProduct, locationId: 'loc-11111111', value: 4, at: 1, reason: '' },
      { op: 'stock', uuid: legacyProduct, locationId: 'loc-22222222', value: 3, at: 1, reason: '' },
    ],
  };
  legacy.files.set('stock-sync/hub.json', JSON.stringify(legacyHub));
  legacy.files.set('stock-sync/revs/r000001-dev-aaaaaaaaaaaa.json', JSON.stringify(legacyRev));
  newShop(M, { role: 'main', locationName: 'Main', deviceName: 'M', deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', stockPoolId: 'pool-mmmmm', hubId: 'hub-abcd1234' }, {
    products: [{ id: 1, name: 'Bread', barcode: 'BR1', priceCents: 200, quantity: 4, categoryId: null, uuid: legacyProduct }],
  });
  await M.syncRun('sync');
  const migrated = JSON.parse(legacy.files.get('stock-sync/hub.json'));
  check('v2 hub converted to v3 with a pool', migrated.version === 3 && migrated.stockPoolId === 'pool-hub-abcd', migrated);
  check('Main migration summed Main live 4 + branch 3 = 7', product(M, legacyProduct).quantity === 7, product(M, legacyProduct));
  // N has no ledger yet (legacy v2 device): it seeds only its drift from the row Main summed (4 live - 3 row = 1).
  newShop(N, { role: 'sub', locationName: 'Branch', deviceName: 'N', deviceId: 'dev-bbbbbbbbbbbb', locationId: 'loc-22222222', stockPoolId: 'pool-nnnnn', hubId: 'hub-abcd1234' }, {
    products: [{ id: 1, name: 'Bread', barcode: 'BR1', priceCents: 200, quantity: 4, categoryId: null, uuid: legacyProduct }],
  });
  N.S.db.stockEvents = [];
  await N.syncRun('sync');
  check('legacy branch adds only its +1 drift', product(N, legacyProduct).quantity === 8, product(N, legacyProduct));
  check('branch seeding is one-shot', N.syncCfg().skipStockSeed === true, N.syncCfg());
  await M.syncRun('sync');
  check('Main converges to 8', product(M, legacyProduct).quantity === 8, product(M, legacyProduct));
  for (let i = 0; i < 3; i++) {
    await M.syncRun('sync');
    await N.syncRun('sync');
    check('migration cycle ' + i + ' stable at 8', product(M, legacyProduct).quantity === 8 && product(N, legacyProduct).quantity === 8,
      { m: product(M, legacyProduct), n: product(N, legacyProduct) });
  }

  /* ---- a hub whose ledger carries an older pool id must not reopen the join prompt ---- */
  const oldHub = makeHub();
  const X = makeDevice('X');
  const Y = makeDevice('Y');
  oldHub.attach(X); oldHub.attach(Y);
  const oldProduct = '44444444-4444-4444-8444-444444444444';
  oldHub.files.set('stock-sync/hub.json', JSON.stringify({
    format: 'crummystock.hub', version: 3, hubId: 'hub-oldpool1', createdAt: 1, updatedAt: 1, updatedBy: 'dev-aaaaaaaaaaaa',
    seq: 1, head: 'r000001-dev-aaaaaaaaaaaa', snapshotSeq: 0, snapshotPath: '', catalogOwner: 'dev-aaaaaaaaaaaa',
    mainLocation: 'loc-11111111', stockPoolId: 'pool-hub-oldp',
    locations: [], devices: [],
    revs: [{ seq: 1, revId: 'r000001-dev-aaaaaaaaaaaa', path: 'revs/r000001-dev-aaaaaaaaaaaa.json', deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', at: 1 }],
  }));
  oldHub.files.set('stock-sync/revs/r000001-dev-aaaaaaaaaaaa.json', JSON.stringify({
    format: 'crummystock.rev', version: 2, revId: 'r000001-dev-aaaaaaaaaaaa', seq: 1, prevSeq: 0, at: 1,
    deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', appVersion: 'web', ops: [
      { op: 'set', kind: 'product', uuid: oldProduct, at: 1, fields: { name: 'Tea', barcode: 'T1', priceCents: 300, categoryUuid: '', imageHash: '' } },
      { op: 'stock', uuid: oldProduct, locationId: 'loc-11111111', value: 10, at: 1, reason: '' },
      { op: 'add', kind: 'stockEvent', uuid: 'evt-old-pool', at: 1, fields: { productUuid: oldProduct, poolId: 'pool-legacy', delta: 10, reason: 'opening', kind: 'delta', baseSeq: 0, baseAt: 0, deviceId: 'dev-aaaaaaaaaaaa', sourceUuid: '', at: 1, conflicted: 0 } },
    ],
  }));
  newShop(X, { role: 'sub', locationName: 'Old', deviceName: 'X' }, {
    products: [{ id: 1, name: 'Tea', barcode: 'T1', priceCents: 300, quantity: 10, categoryId: null, uuid: oldProduct }],
  });
  await X.syncRun('sync');
  check('X prompted for the older-pool hub', !!X.SYNC.poolJoin && X.SYNC.poolJoin.hubPoolId === 'pool-hub-oldp', X.SYNC.poolJoin);
  X.syncPoolJoinReplace();
  await settle();
  check('X replace adopts hub stock and records the joined pool', product(X, oldProduct).quantity === 10 && X.syncCfg().joinedPoolId === 'pool-hub-oldp', { p: product(X, oldProduct), cfg: X.syncCfg() });
  for (let i = 0; i < 4; i++) {
    await X.syncRun('sync');
    check('X does not loop on replace ' + i, X.SYNC.poolJoin === null && !X.SYNC.error && product(X, oldProduct).quantity === 10, { join: X.SYNC.poolJoin, error: X.SYNC.error, p: product(X, oldProduct) });
  }
  newShop(Y, { role: 'sub', locationName: 'Fresh', deviceName: 'Y' }, {});
  await Y.syncRun('sync');
  check('fresh device adopts the older-pool hub', product(Y, oldProduct) && product(Y, oldProduct).quantity === 10 && Y.SYNC.poolJoin === null, { p: product(Y, oldProduct), join: Y.SYNC.poolJoin });
  for (let i = 0; i < 2; i++) {
    await Y.syncRun('sync');
    check('fresh device does not loop ' + i, Y.SYNC.poolJoin === null && product(Y, oldProduct).quantity === 10, { join: Y.SYNC.poolJoin, p: product(Y, oldProduct) });
  }

  /* ---- Main can publish this browser's current quantities as the hub stock base ---- */
  product(A, cola).quantity = 21; // local web count differs from the hub's current 7
  await A.syncRun('base');
  check('base push replaces hub stock with local count', product(A, cola).quantity === 21, product(A, cola));
  check('base push records a hub-base delta', events(A).some(e => e.reason === 'hub-base'), events(A));
  await B.syncRun('sync');
  await C.syncRun('sync');
  check('other devices converge to the local base', product(B, cola).quantity === 21 && product(C, cola).quantity === 21,
    { b: product(B, cola), c: product(C, cola) });
  await A.syncRun('base');
  check('base push is idempotent', product(A, cola).quantity === 21, product(A, cola));
  await B.syncRun('base');
  check('a branch cannot overwrite the hub base', product(B, cola).quantity === 21 && product(A, cola).quantity === 21,
    { a: product(A, cola), b: product(B, cola) });

  /* ---- duplicate products with the same barcode merge instead of multiplying ---- */
  const dupHub = makeHub();
  const DA = makeDevice('DA');
  const DB = makeDevice('DB');
  const DC = makeDevice('DC');
  dupHub.attach(DA); dupHub.attach(DB); dupHub.attach(DC);
  newShop(DA, { role: 'main', locationName: 'Main', deviceName: 'DA' }, {
    products: [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 10, categoryId: null }],
  });
  const dupA = DA.S.db.products[0].uuid;
  await DA.syncRun('sync');
  newShop(DB, { role: 'sub', locationName: 'Old', deviceName: 'DB' }, {
    products: [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 10, categoryId: null }],
  });
  await DB.syncRun('sync');
  DB.syncPoolJoinReplace();
  await settle();
  check('replace join collapses duplicate barcode to one product', DB.S.db.products.filter(p => p.barcode === 'C1').length === 1 && DB.S.db.products.find(p => p.barcode === 'C1').uuid === dupA, DB.S.db.products);
  check('collapsed product has the hub quantity', product(DB, dupA).quantity === 10, product(DB, dupA));
  await DB.syncRun('sync');
  check('duplicate collapse is stable', DB.S.db.products.filter(p => p.barcode === 'C1').length === 1 && product(DB, dupA).quantity === 10, DB.S.db.products);

  newShop(DC, { role: 'sub', locationName: 'Second', deviceName: 'DC' }, {
    products: [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 5, categoryId: null }],
  });
  await DC.syncRun('sync');
  DC.syncPoolJoinAdd();
  await settle();
  check('add join collapses duplicate and sums stock once', DC.S.db.products.filter(p => p.barcode === 'C1').length === 1 && product(DC, dupA).quantity === 15, { products: DC.S.db.products, ev: events(DC) });
  check('added event is stored under the canonical product uuid', events(DC).some(e => e.reason === 'join-add' && e.productUuid === dupA), events(DC));
  await DA.syncRun('sync');
  check('Main converges to 15 with one product', DA.S.db.products.filter(p => p.barcode === 'C1').length === 1 && product(DA, dupA).quantity === 15, { products: DA.S.db.products, ev: events(DA) });
  await DC.syncRun('sync');
  await DA.syncRun('sync');
  check('duplicate join stock stays 15', product(DA, dupA).quantity === 15 && product(DC, dupA).quantity === 15, { a: product(DA, dupA), c: product(DC, dupA) });

  /* ---- duplicates already present on a hub are collapsed and their stock combined ---- */
  const dupCatalogHub = makeHub();
  const DZ = makeDevice('DZ');
  dupCatalogHub.attach(DZ);
  const pOne = '55555555-5555-4555-8555-555555555555';
  const pTwo = '66666666-6666-4666-8666-666666666666';
  dupCatalogHub.files.set('stock-sync/hub.json', JSON.stringify({
    format: 'crummystock.hub', version: 3, hubId: 'hub-dup12345', createdAt: 1, updatedAt: 1, updatedBy: 'dev-aaaaaaaaaaaa',
    seq: 1, head: 'r000001-dev-aaaaaaaaaaaa', snapshotSeq: 0, snapshotPath: '', catalogOwner: 'dev-aaaaaaaaaaaa',
    mainLocation: 'loc-11111111', stockPoolId: 'pool-dup1',
    locations: [], devices: [],
    revs: [{ seq: 1, revId: 'r000001-dev-aaaaaaaaaaaa', path: 'revs/r000001-dev-aaaaaaaaaaaa.json', deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', at: 1 }],
  }));
  dupCatalogHub.files.set('stock-sync/revs/r000001-dev-aaaaaaaaaaaa.json', JSON.stringify({
    format: 'crummystock.rev', version: 2, revId: 'r000001-dev-aaaaaaaaaaaa', seq: 1, prevSeq: 0, at: 1,
    deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', appVersion: 'web', ops: [
      { op: 'set', kind: 'product', uuid: pOne, at: 1, fields: { name: 'Water', barcode: 'W1', priceCents: 100, categoryUuid: '', imageHash: '' } },
      { op: 'set', kind: 'product', uuid: pTwo, at: 1, fields: { name: 'Water dup', barcode: 'W1', priceCents: 100, categoryUuid: '', imageHash: '' } },
      { op: 'add', kind: 'stockEvent', uuid: 'dup-evt-one', at: 1, fields: { productUuid: pOne, poolId: 'pool-dup1', delta: 7, reason: 'opening', kind: 'delta', baseSeq: 0, baseAt: 0, deviceId: 'dev-aaaaaaaaaaaa', sourceUuid: '', at: 1, conflicted: 0 } },
      { op: 'add', kind: 'stockEvent', uuid: 'dup-evt-two', at: 1, fields: { productUuid: pTwo, poolId: 'pool-dup1', delta: 3, reason: 'opening', kind: 'delta', baseSeq: 0, baseAt: 0, deviceId: 'dev-aaaaaaaaaaaa', sourceUuid: '', at: 1, conflicted: 0 } },
    ],
  }));
  newShop(DZ, { role: 'main', locationName: 'Main', deviceName: 'DZ' }, {});
  await DZ.syncRun('sync');
  const dzWater = DZ.S.db.products.filter(p => p.barcode === 'W1');
  check('hub duplicate barcodes collapse to one product', dzWater.length === 1 && dzWater[0].quantity === 10, DZ.S.db.products);

  /* ---- an imported old backup (fresh local uuids, opening events) pushed as hub base ---- */
  const impHub = makeHub();
  const IA = makeDevice('IA');
  const IF = makeDevice('IF');
  impHub.attach(IA); impHub.attach(IF);
  newShop(IA, { role: 'main', locationName: 'Main', deviceName: 'IA' }, {
    products: [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 10, categoryId: null }],
  });
  await IA.syncRun('sync');
  const hubProductUuid = IA.S.db.products[0].uuid;
  check('bootstrap push records the hub replay base', !!(IA.SYNC.base && (IA.SYNC.base.catalog.products || []).some(p => p.uuid === hubProductUuid)), IA.SYNC.base && IA.SYNC.base.catalog);
  /* Import replaces the browser data with an old phone backup: no uuids, no stock events. */
  IA.S.db = emptyDb();
  IA.S.db.products = [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 7, categoryId: null }];
  IA.S.imgs = {};
  IA.syncEnsureIdentity();
  IA.syncMigrate();
  IA.syncResetReplayForImport();
  check('import resets the hub replay floor', IA.syncCfg().lastSeq === 0 && IA.SYNC.base === null, { lastSeq: IA.syncCfg().lastSeq, base: IA.SYNC.base });
  check('imported backup starts with fresh local uuid and opening event', IA.S.db.products[0].uuid !== hubProductUuid && events(IA).length === 1 && events(IA)[0].delta === 7,
    { p: IA.S.db.products[0], ev: events(IA) });
  await IA.syncRun('base');
  const iaCola = IA.S.db.products.filter(p => p.barcode === 'C1');
  check('base push from imported backup does not sum with hub stock', iaCola.length === 1 && iaCola[0].uuid === hubProductUuid && iaCola[0].quantity === 7,
    { products: IA.S.db.products, ev: events(IA) });
  newShop(IF, { role: 'sub', locationName: 'Fresh', deviceName: 'IF' }, {});
  await IF.syncRun('sync');
  check('other devices receive the imported backup base', product(IF, hubProductUuid) && product(IF, hubProductUuid).quantity === 7,
    IF.S.db.products);
  await IA.syncRun('sync');
  await IF.syncRun('sync');
  check('imported base stays 7 after normal syncs', product(IA, hubProductUuid).quantity === 7 && product(IF, hubProductUuid).quantity === 7,
    { ia: product(IA, hubProductUuid), f: product(IF, hubProductUuid) });

  /* ---- Main cleans duplicated promos, orders, lines and phantom rows once through tombstones ---- */
  const cleanHub = makeHub();
  const CM = makeDevice('CM');
  const CF = makeDevice('CF');
  cleanHub.attach(CM); cleanHub.attach(CF);
  const catA = '77777777-7777-4777-8777-777777777777';
  const catBlank = '77777777-7777-4777-8777-777777777778';
  const pOne0 = '88888888-8888-4888-8888-888888888881';
  const pDup = '88888888-8888-4888-8888-888888888882';
  const pBlank = '88888888-8888-4888-8888-888888888883';
  const pmOne = '99999999-9999-4999-8999-999999999991';
  const pmDup = '99999999-9999-4999-8999-999999999992';
  const oOne = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const oDup = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
  const lOne = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
  const lDup = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const lExtra = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3';
  const stEv = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
  const catFields = { name: 'Drinks' };
  const productFields = uuid => ({ name: 'Cola', barcode: 'C1', priceCents: 100, categoryUuid: catA, imageHash: '' });
  const promoFields = { name: 'Two for one', kind: 'CATEGORY', categoryUuid: catA, productUuids: [], thresholdQuantity: 1,
    discountType: 'FIXED', discountFixedCents: 100, discountPercentBasisPoints: 0, enabled: 1, startsAt: null, endsAt: null };
  const orderFields = { orderId: 'ORD-1', soldAt: 10, soldAtIso: '', paymentMethod: 'CASH', itemCount: 1,
    itemsSubtotalCents: 100, promoDiscountCents: 0, promoName: '', taxRateBasisPoints: 0, taxCents: 0,
    cardFeeRateBasisPoints: 0, cardFeeFixedCents: 0, cardFeeCents: 0, totalCents: 100, note: '', locationId: 'loc-11111111' };
  const lineFields = orderUuid => ({ productName: 'Cola', barcode: 'C1', quantity: 1, unitPriceCents: 100, totalCents: 100,
    soldAt: 10, soldAtIso: '', orderUuid, productUuid: pOne0 });
  const cleanRev = (seq, ops) => ({ format: 'crummystock.rev', version: 2, revId: `r00000${seq}-dev-aaaaaaaaaaaa`, seq, prevSeq: seq - 1,
    at: seq, deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', appVersion: 'old', ops });
  const cleanRev1 = cleanRev(1, [
    { op: 'set', kind: 'category', uuid: catA, at: 1, fields: catFields },
    { op: 'set', kind: 'product', uuid: pOne0, at: 1, fields: productFields(pOne0) },
    { op: 'set', kind: 'promo', uuid: pmOne, at: 1, fields: promoFields },
    { op: 'add', kind: 'order', uuid: oOne, at: 1, fields: orderFields },
    { op: 'add', kind: 'line', uuid: lOne, at: 1, fields: lineFields(oOne) },
    { op: 'add', kind: 'stockEvent', uuid: stEv, at: 1, fields: { productUuid: pOne0, poolId: 'pool-dup-test', delta: 5,
      reason: 'opening', kind: 'delta', baseSeq: 0, baseAt: 0, deviceId: 'dev-aaaaaaaaaaaa', sourceUuid: '', at: 1, conflicted: 0 } },
  ]);
  const cleanRev2 = cleanRev(2, [
    { op: 'set', kind: 'category', uuid: catBlank, at: 2, fields: {} },
    { op: 'set', kind: 'product', uuid: pDup, at: 2, fields: productFields(pDup) },
    { op: 'set', kind: 'product', uuid: pBlank, at: 2, fields: { categoryUuid: catA } },
    { op: 'set', kind: 'promo', uuid: pmDup, at: 2, fields: promoFields },
    { op: 'add', kind: 'order', uuid: oDup, at: 2, fields: orderFields },
    { op: 'add', kind: 'line', uuid: lDup, at: 2, fields: lineFields(oDup) },
    { op: 'add', kind: 'line', uuid: lExtra, at: 2, fields: lineFields(oOne) },
  ]);
  cleanHub.files.set('stock-sync/revs/r000001-dev-aaaaaaaaaaaa.json', JSON.stringify(cleanRev1));
  cleanHub.files.set('stock-sync/revs/r000002-dev-aaaaaaaaaaaa.json', JSON.stringify(cleanRev2));
  cleanHub.files.set('stock-sync/hub.json', JSON.stringify({
    format: 'crummystock.hub', version: 3, hubId: 'hub-dup-test', createdAt: 1, updatedAt: 2, updatedBy: 'dev-aaaaaaaaaaaa',
    seq: 2, head: 'r000002-dev-aaaaaaaaaaaa', snapshotSeq: 0, snapshotPath: '', catalogOwner: 'dev-aaaaaaaaaaaa', mainLocation: 'loc-11111111',
    stockPoolId: 'pool-dup-test', locations: [], devices: [],
    revs: [
      { seq: 1, revId: 'r000001-dev-aaaaaaaaaaaa', path: 'revs/r000001-dev-aaaaaaaaaaaa.json', deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', at: 1 },
      { seq: 2, revId: 'r000002-dev-aaaaaaaaaaaa', path: 'revs/r000002-dev-aaaaaaaaaaaa.json', deviceId: 'dev-aaaaaaaaaaaa', locationId: 'loc-11111111', kind: 'main', at: 2 },
    ],
  }));
  newShop(CM, { role: 'main', locationId: 'loc-11111111', deviceId: 'dev-aaaaaaaaaaaa', hubId: 'hub-dup-test',
    stockPoolId: 'pool-dup-test', joinedPoolId: 'pool-dup-test', skipStockSeed: true, locationName: 'Main', deviceName: 'CM' }, {});
  await CM.syncRun('sync');
  check('Main cleanup sync succeeds', !CM.SYNC.error, CM.SYNC.error);
  check('Main cleanup leaves one category, product, promo, order and line',
    CM.S.db.categories.length === 1 && CM.S.db.products.length === 1 && CM.S.db.promos.length === 1 &&
    CM.S.db.orders.length === 1 && CM.S.db.sales.length === 1,
    { cats: CM.S.db.categories, products: CM.S.db.products, promos: CM.S.db.promos, orders: CM.S.db.orders, sales: CM.S.db.sales });
  check('Main cleanup keeps the real product quantity', product(CM, pOne0).quantity === 5, product(CM, pOne0));
  const cleanHubAfter = JSON.parse(cleanHub.files.get('stock-sync/hub.json'));
  const cleanRev3 = JSON.parse(cleanHub.files.get('stock-sync/revs/r000003-dev-aaaaaaaaaaaa.json'));
  const delKinds = {};
  (cleanRev3.ops || []).filter(o => o.op === 'del').forEach(o => { delKinds[o.kind] = (delKinds[o.kind] || 0) + 1; });
  check('cleanup rev tombstones duplicates and phantom rows',
    cleanHubAfter.seq === 3 && delKinds.category === 1 && delKinds.product === 1 && delKinds.promo === 1 &&
    delKinds.order === 1 && delKinds.saleLine === 1, { seq: cleanHubAfter.seq, delKinds });
  newShop(CF, { role: 'sub', locationName: 'Fresh', deviceName: 'CF' }, {});
  await CF.syncRun('pull');
  check('other devices converge on the cleaned catalog and history',
    CF.S.db.categories.length === 1 && CF.S.db.products.length === 1 && CF.S.db.promos.length === 1 &&
    CF.S.db.orders.length === 1 && CF.S.db.sales.length === 1 && product(CF, pOne0).quantity === 5,
    { cats: CF.S.db.categories, products: CF.S.db.products, promos: CF.S.db.promos, orders: CF.S.db.orders, sales: CF.S.db.sales });
  /* Reset clears local edits/stock and reloads the hub from revision zero. */
  CF.S.db.products[0].quantity = 99;
  CF.S.db.products.push({ id: 99, name: 'Junk', barcode: 'JUNK', priceCents: 1, quantity: 42 });
  CF.syncResetLocalFromHub();
  await new Promise(r => setTimeout(r, 120));
  check('reset clears local edits and reloads from the hub',
    !CF.SYNC.error && CF.S.db.products.length === 1 && CF.S.db.products[0].barcode === 'C1' &&
    CF.S.db.products[0].quantity === 5 && CF.S.db.promos.length === 1 && CF.S.db.orders.length === 1 &&
    CF.S.db.sales.length === 1 && CF.syncCfg().lastSeq === cleanHubAfter.seq,
    { error: CF.SYNC.error, products: CF.S.db.products, promos: CF.S.db.promos.length, orders: CF.S.db.orders.length,
      sales: CF.S.db.sales.length, lastSeq: CF.syncCfg().lastSeq, hubSeq: cleanHubAfter.seq });
  /* Re-importing the same legacy data mints fresh local ids; sync must collapse them back instead of re-adding. */
  CM.S.db = emptyDb();
  CM.S.db.categories = [{ id: 1, name: 'Drinks' }];
  CM.S.db.products = [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 100, quantity: 5, categoryId: 1 }];
  CM.S.db.promos = [{ id: 1, name: 'Two for one', kind: 'CATEGORY', categoryId: 1, productIds: '[]', thresholdQuantity: 1,
    discountType: 'FIXED', discountPercentBasisPoints: 0, discountFixedCents: 100, enabled: true, startsAt: null, endsAt: null }];
  CM.S.db.orders = [{ orderId: 'ORD-1', soldAt: 10, paymentMethod: 'CASH', itemCount: 1, itemsSubtotalCents: 100,
    promoDiscountCents: 0, promoName: '', taxRateBasisPoints: 0, taxCents: 0, cardFeeRateBasisPoints: 0,
    cardFeeFixedCents: 0, cardFeeCents: 0, totalCents: 100, note: '',
    lines: [{ productId: 1, productName: 'Cola', barcode: 'C1', quantity: 1, unitPriceCents: 100, totalCents: 100,
      soldAt: 10, soldAtIso: '', orderId: 'ORD-1' }] }];
  CM.S.db.sales = CM.S.db.orders[0].lines.map((l, i) => Object.assign({ id: i + 1 }, l));
  CM.S.imgs = {};
  CM.syncEnsureIdentity(); CM.syncMigrate(); CM.syncResetReplayForImport();
  await CM.syncRun('sync');
  const cleanHubAgain = JSON.parse(cleanHub.files.get('stock-sync/hub.json'));
  check('re-import does not duplicate promos, orders or lines again',
    !CM.SYNC.error && CM.S.db.categories.length === 1 && CM.S.db.products.length === 1 && CM.S.db.promos.length === 1 &&
    CM.S.db.orders.length === 1 && CM.S.db.sales.length === 1 && events(CM).length === 1 &&
    cleanHubAgain.seq === 3, { error: CM.SYNC.error, seq: cleanHubAgain.seq, cats: CM.S.db.categories.length,
      products: CM.S.db.products.length, promos: CM.S.db.promos.length, orders: CM.S.db.orders.length, sales: CM.S.db.sales.length, ev: events(CM).length });

  /* ---- trade-show events sync from Main, event costs append from any device ---- */
  const evHub = makeHub();
  const EA = makeDevice('EA');
  const EB = makeDevice('EB');
  evHub.attach(EA); evHub.attach(EB);
  newShop(EA, { role: 'main', locationName: 'Main', deviceName: 'EA' }, {});
  const eventUuid = EA.syncRandomUuid();
  const costUuid = EA.syncRandomUuid();
  const nowEv = Date.now();
  EA.S.db.events = [{ id: 1, uuid: eventUuid, name: 'Comic Con', startAt: nowEv, endAt: nowEv + 86400000, place: 'Center',
    notes: '', archived: false, at: nowEv, dirty: 1 }];
  EA.syncCatalogEdit('events', EA.S.db.events[0], ['name', 'startAt', 'endAt', 'place', 'notes', 'archived']);
  EA.S.db.eventCosts = [{ uuid: costUuid, eventUuid, label: 'Booth', amountCents: 5000, spentAt: nowEv,
    note: '', deviceId: EA.syncCfg().deviceId, at: nowEv, seq: 0, dirty: 1 }];
  await EA.syncRun('sync');
  check('Main publishes an event and its cost', !EA.SYNC.error, EA.SYNC.error);
  newShop(EB, { role: 'sub', locationName: 'Branch', deviceName: 'EB' }, {});
  await EB.syncRun('sync');
  check('branch receives the event and its cost', EB.S.db.events.length === 1 && EB.S.db.events[0].name === 'Comic Con' &&
    EB.S.db.eventCosts.length === 1 && EB.S.db.eventCosts[0].label === 'Booth', { events: EB.S.db.events, costs: EB.S.db.eventCosts });
  EB.S.db.eventCosts.push({ uuid: EB.syncRandomUuid(), eventUuid, label: 'Parking', amountCents: 1200, spentAt: nowEv,
    note: '', deviceId: EB.syncCfg().deviceId, at: nowEv, seq: 0, dirty: 1 });
  await EB.syncRun('sync');
  await EA.syncRun('sync');
  check('a branch cost reaches Main', EA.S.db.eventCosts.some(c => c.label === 'Parking'),
    EA.S.db.eventCosts);
  const removed = EA.S.db.eventCosts.find(c => c.label === 'Booth');
  EA.syncDeleteTombstone('eventCost', removed, 'deleted');
  EA.S.db.eventCosts = EA.S.db.eventCosts.filter(c => c.uuid !== removed.uuid);
  await EA.syncRun('sync');
  await EB.syncRun('sync');
  check('an event cost delete hides it everywhere', EA.S.db.eventCosts.length === 1 && EB.S.db.eventCosts.length === 1 &&
    EB.S.db.eventCosts[0].label === 'Parking', { a: EA.S.db.eventCosts, b: EB.S.db.eventCosts });
  check('product titles capitalize first letter (accent safe)',
    EB.titleCap('  chicle') === 'Chicle' && EB.titleCap('érase una vez') === 'Érase una vez', [EB.titleCap('  chicle'), EB.titleCap('érase una vez')]);
  EB.S.db.materials = [{ uuid: 'mat-1', name: 'Ink', id: 1 }];
  EB.S.db.materialEntries = [{ uuid: 'ent-1', entryUuid: 'ent-1', purchasedAt: 100, id: 1 }];
  EB.S.db.materialEntryLines = [{ uuid: 'line-1', entryUuid: 'ent-1', materialUuid: 'mat-1', materialName: 'Ink',
    unitCostCents: 150, quantity: 1, id: 1 }];
  EB.S.db.productMaterials = [{ uuid: 'recipe-1', productUuid: 'prod-cost', materialUuid: 'mat-1', materialName: 'Ink',
    quantityMilli: 2500, id: 1 }];
  const cost = EB.productCostOf({ id: 1, uuid: 'prod-cost', priceCents: 300 }, EB.materialCostIndex());
  check('recipe cost uses latest purchase price and matches Android rounding', cost.isComplete && cost.costCents === 375, cost);

  /* ---- GitHub revision reads can finish out of order; prevSeq validation must follow seq order ---- */
  const orderHub = makeHub();
  const OA = makeDevice('OA');
  const OB = makeDevice('OB');
  const OC = makeDevice('OC');
  orderHub.attach(OA); orderHub.attach(OB);
  newShop(OA, { role: 'main', locationName: 'Main', deviceName: 'OA' }, {
    products: [{ id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 10, categoryId: null }],
  });
  const oaCola = OA.S.db.products[0].uuid;
  await OA.syncRun('sync');
  newShop(OB, { role: 'sub', locationName: 'Branch', deviceName: 'OB' }, {});
  await OB.syncRun('sync');
  adjust(OB, oaCola, -1, 'sale');
  await OB.syncRun('sync');
  adjust(OA, oaCola, -1, 'sale');
  await OA.syncRun('sync');
  const orderHubBefore = JSON.parse(orderHub.files.get('stock-sync/hub.json'));
  check('out-of-order fixture has at least three revisions', orderHubBefore.seq >= 3, orderHubBefore.seq);
  orderHub.attach(OC);
  const ocBaseTransport = OC.syncTransport;
  OC.syncTransport = () => {
    const tr = ocBaseTransport();
    const origImpl = tr.impl;
    tr.impl = Object.assign({}, origImpl, {
      readText(p, c) {
        const m = /\/revs\/r(\d+)/.exec(p);
        const delay = m ? Math.max(0, 60 - 10 * Number(m[1])) : 0; // lower seq resolves later
        return new Promise((resolve, reject) => setTimeout(() => origImpl.readText(p, c).then(resolve, reject), delay));
      },
    });
    return tr;
  };
  newShop(OC, { role: 'sub', locationName: 'Till', deviceName: 'OC' }, {});
  await OC.syncRun('sync');
  check('out-of-order revision reads do not report a missing revision', !OC.SYNC.error && product(OC, oaCola) && product(OC, oaCola).quantity === 8,
    { error: OC.SYNC.error, products: OC.S.db.products });

  /* ---- reload: config loads after the first render, so syncBoot refreshes Inventory ---- */
  const R = makeDevice('R');
  R.S.db = emptyDb();
  R.S.imgs = {};
  R.S.tab = 'inv';
  Object.assign(R.syncCfg(), { enabled: true, repo: 'me/hub' });
  await R.syncSaveCfg();
  let invRefresh = 0;
  R.inv = () => { invRefresh++; };
  await R.syncBoot();
  check('syncBoot keeps loaded sync settings', R.syncCfg().enabled === true && R.syncCfg().repo === 'me/hub', R.syncCfg());
  check('syncBoot refreshes Inventory after config load', invRefresh === 1, invRefresh);

  console.log('PASS ' + good.length);
  for (const g of good) console.log('  ok  ' + g);
  if (bad.length) { console.log('FAIL ' + bad.length); for (const b of bad) console.log('  BAD ' + b); process.exit(1) }
}
main().catch(e => { console.log('THREW: ' + e.stack); process.exit(2) });

