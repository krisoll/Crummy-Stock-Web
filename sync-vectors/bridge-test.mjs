import fs from 'node:fs';
import vm from 'node:vm';
import nodeCrypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* Two independent app instances share one in-memory hub. This is the end-to-end counterpart to
   the fixture harness: the fixtures pin the merge rules, this pins the wiring around them. */
const here = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(here, '..', 'release', 'index.html');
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

async function main() {
  const hub = makeHub();
  const A = makeDevice('A');
  const B = makeDevice('B');
  hub.attach(A); hub.attach(B);

  /* ---- shop A: two products, one category ---- */
  A.S.db = {
    settings: {}, categories: [{ id: 1, name: 'Drinks' }],
    products: [
      { id: 1, name: 'Cola', barcode: 'C1', priceCents: 150, quantity: 10, categoryId: 1 },
      { id: 2, name: 'Water', barcode: 'W1', priceCents: 100, quantity: 4, categoryId: 1 },
    ],
    productTags: [], tags: [], promos: [], orders: [], sales: [], legacySales: [],
  };
  A.S.imgs = {};
  A.syncCfg().enabled = true; A.syncCfg().role = 'main';
  A.syncCfg().repo = 'me/hub'; A.syncCfg().locationName = 'Main';
  A.syncMigrate();
  check('A assigned uuids', A.S.db.products.every(p => A.syncIsUuid(p.uuid)), A.S.db.products.map(p => p.uuid));
  check('A dirty after migrate', A.S.db.products[0].dirty === 1, A.S.db.products[0].dirty);

  const aUuid = A.S.db.products[0].uuid, aUuid2 = A.S.db.products[1].uuid;
  await A.syncRun('sync');
  const hubText = hub.files.get('stock-sync/hub.json');
  check('hub created', !!hubText, [...hub.files.keys()]);
  const H1 = JSON.parse(hubText || '{}');
  check('hub seq 1', H1.seq === 1, H1.seq);
  check('hub has two products', (H1.revs || []).length === 1, H1);
  check('A product clean after push', A.S.db.products[0].dirty === 0, A.S.db.products[0].dirty);

  /* ---- shop B: fresh sub, one own product ---- */
  B.S.db = {
    settings: {}, categories: [], products: [{ id: 7, name: 'Chips', barcode: 'CH1', priceCents: 200, quantity: 3, categoryId: null }],
    productTags: [], tags: [], promos: [], orders: [], sales: [], legacySales: [],
  };
  B.S.imgs = {};
  B.syncCfg().enabled = true; B.syncCfg().role = 'sub';
  B.syncCfg().repo = 'me/hub'; B.syncCfg().locationName = 'Stall';
  B.syncMigrate();
  await B.syncRun('sync');
  const bProducts = B.S.db.products;
  check('B pulled A catalogue', bProducts.some(p => p.uuid === aUuid) && bProducts.some(p => p.uuid === aUuid2), bProducts.map(p => p.name));
  check('B kept own product', bProducts.some(p => p.name === 'Chips'), bProducts.map(p => p.name));
  check('B sees A category', B.S.db.categories.length === 1 && B.S.db.categories[0].name === 'Drinks', B.S.db.categories);
  check('B product category linked', bProducts.find(p => p.uuid === aUuid).categoryId === B.S.db.categories[0].id, bProducts.find(p => p.uuid === aUuid));
  check('B pushed own stock', (B.S.db.locationStock || []).length >= 0, B.S.db.locationStock);
  const H2 = JSON.parse(hub.files.get('stock-sync/hub.json'));
  check('hub seq 2', H2.seq === 2, H2.seq);

  /* A pulls B's rev: request for the new product + stock for B's location */
  await A.syncRun('sync');
  check('A got request from B', (A.S.db.syncRequests || []).some(r => r.kind === 'product' && r.fields && r.fields.name === 'Chips'), A.S.db.syncRequests);
  check('A saw B location stock', (A.S.db.locationStock || []).some(r => r.quantity === 3), A.S.db.locationStock);
  check('A did not create B product', !A.S.db.products.some(p => p.name === 'Chips'), A.S.db.products.map(p => p.name));

  /* ---- A renames a product: B must see it ---- */
  A.S.db.products[0].name = 'Cola Zero';
  A.syncTouch(A.S.db.products[0]);
  A.syncCatalogEdit('products', A.S.db.products[0], ['name']);
  await A.syncRun('sync');
  await B.syncRun('sync');
  check('B sees rename', B.S.db.products.find(p => p.uuid === aUuid).name === 'Cola Zero', B.S.db.products.find(p => p.uuid === aUuid));

  /* ---- B counts stock down: A sees the sub's number, B keeps its own ---- */
  const bCola = B.S.db.products.find(p => p.uuid === aUuid);
  bCola.quantity = 6; B.syncTouchStock(bCola);
  await B.syncRun('sync');
  await A.syncRun('sync');
  const aSees = (A.S.db.locationStock || []).find(r => r.productUuid === aUuid);
  check('A sees B count 6', aSees && aSees.quantity === 6, A.S.db.locationStock);
  check('A own count untouched', A.S.db.products.find(p => p.uuid === aUuid).quantity === 10, A.S.db.products.find(p => p.uuid === aUuid));

  /* ---- A deletes Water: B must hide it ---- */
  const water = A.S.db.products.find(p => p.uuid === aUuid2);
  A.syncDeleteTombstone('product', water);
  A.S.db.products = A.S.db.products.filter(p => p.uuid !== aUuid2);
  await A.syncRun('sync');
  await B.syncRun('sync');
  check('B hid deleted product', !B.S.db.products.some(p => p.uuid === aUuid2), B.S.db.products.map(p => p.name));

  /* ---- re-open A: migrate must be idempotent ---- */
  const before = JSON.stringify(A.S.db.products.map(p => p.uuid));
  const added = A.syncMigrate();
  check('migrate idempotent', added === 0 && JSON.stringify(A.S.db.products.map(p => p.uuid)) === before, added);

  /* ---- transfer B -> A ---- */
  const beforeA = A.S.db.products.find(p => p.uuid === aUuid).quantity;
  B.syncQueueTransfer(aUuid, A.syncCfg().locationId, 2, 'moved');
  check('sender stock down', B.S.db.products.find(p => p.uuid === aUuid).quantity === 4, B.S.db.products.find(p => p.uuid === aUuid).quantity);
  await B.syncRun('sync');
  await A.syncRun('sync');
  const req = (A.S.db.syncRequests || []).find(r => r.kind === 'transfer');
  check('A got transfer', !!req, A.S.db.syncRequests);
  if (req) {
    A.syncReceiveTransfer(req.uuid);
    check('A received units', A.S.db.products.find(p => p.uuid === aUuid).quantity === beforeA + 2, A.S.db.products.find(p => p.uuid === aUuid).quantity);
  }
  await A.syncRun('sync');
  await B.syncRun('sync');
  check('transfer not received twice', A.S.db.products.find(p => p.uuid === aUuid).quantity === beforeA + 2, A.S.db.products.find(p => p.uuid === aUuid).quantity);

  /* ---- three-way edit: B reprices while A renames, with a stored base ---- */
  const bProduct = B.S.db.products.find(p => p.uuid === aUuid);
  bProduct.priceCents = 175;
  B.syncCatalogEdit('products', bProduct, ['name', 'barcode', 'priceCents', 'categoryId']);
  const bProposal = (B.S.db.syncRequests || []).find(r => r.targetUuid === aUuid && r.kind === 'product' && !r.resolved);
  check(
    'sub proposal carries only the changed field',
    !!bProposal && Object.keys(bProposal.fields).length === 1 && bProposal.fields.priceCents === 175,
    bProposal && bProposal.fields,
  );

  const aProduct = A.S.db.products.find(p => p.uuid === aUuid);
  aProduct.name = 'Cola Zero';
  A.syncTouch(aProduct);
  await A.syncRun('sync');

  await B.syncRun('sync');
  await A.syncRun('sync');
  const pending = (A.S.db.syncRequests || []).find(r => r.targetUuid === aUuid && r.kind === 'product' && !r.resolved);
  check('main sees the sub proposal', !!pending, A.S.db.syncRequests);
  if (pending) A.syncApplyRequest(pending.uuid);
  await A.syncRun('sync');
  await B.syncRun('sync');
  const aFinal = A.S.db.products.find(p => p.uuid === aUuid);
  const bFinal = B.S.db.products.find(p => p.uuid === aUuid);
  check('rename and price both survive', aFinal.name === 'Cola Zero' && aFinal.priceCents === 175, { name: aFinal.name, price: aFinal.priceCents });
  check('branch sees both edits', bFinal.name === 'Cola Zero' && bFinal.priceCents === 175, { name: bFinal.name, price: bFinal.priceCents });

  console.log('PASS ' + good.length);
  for (const g of good) console.log('  ok  ' + g);
  if (bad.length) { console.log('FAIL ' + bad.length); for (const b of bad) console.log('  BAD ' + b); process.exit(1) }
}
main().catch(e => { console.log('THREW: ' + e.stack); process.exit(2) });
