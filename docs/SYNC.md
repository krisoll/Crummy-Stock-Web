# Crummy Stock - Sync hub format (v2)

This document is the **contract** for multi-device inventory sync. Two independent
implementations must obey it - the desktop app (`index.html`) and the Android app
(`com.example.stockapplication`) — and they are checked against the same fixtures in
`sync-vectors/`. If the two ever disagree, the fixtures win.

Everything here is deliberately boring: plain JSON, integer cents, epoch milliseconds, no
binary except content-addressed photos. The same rules already used by the backup format
(see `JsonExport.kt` / `backupData()`) apply.

---

## 1. The idea

A **hub** is a private Git repo (default) or a folder (also supported) that holds one shop's
data. Every installed app is a **device**, and every device belongs to exactly one
**location**. One location is the **main inventory**; the rest are **sub-inventories**.

```
                 hub (private GitHub repo: jadok/stock-hub, folder stock-sync/)
                                    |
        +---------------------------+---------------------------+
        |                           |                           |
  loc-MAIN (main)             loc-NORTH (sub)             loc-STALL (sub)
  Kitchen PC (web)            Phone in the shop           Phone at the market
```

**Hub-and-spoke ownership** — this is the whole rule set in one table:

| Data | Owner | Direction | Merge rule |
|---|---|---|---|
| Catalog: products (name, price, barcode, category, tags, image, unit/recipe), categories, tags, promos, providers, materials, material entries | **main** | flows **down** | later `seq` wins, whole record |
| Stock quantity | **each location** | flows **up** only; never written by another location | keyed `(productUuid, locationId)`; later `seq` wins; moves *between* locations as a transfer (§6.14) |
| Sales: orders + lines | **each location** | flows **up** | append-only, deduped by `uuid` |
| Deletions | main for catalog kinds; any device for `order` (a cancellation) | flows **both** | tombstone, `at >= record.at` hides the record |
| Catalog edits made on a sub | the sub | flow **up as proposals** | land in main's pending-request queue; main applies them itself |
| Photos | content-addressed | both ways | `blobs/<sha256>`, immutable, deduped |
| Theme/appearance, scanner sounds, `favourite`, device file paths, language, local-only prefs | **never synced** | — | stays per device |

A sub never rewrites the catalog: it queues a *request*. Main never rewrites a sub's stock
count: it writes a **stock event** against that location (that's how "send stock to the
north stall" works), and the sub adopts it because it carries a later `seq`.

## 2. Identity

Three identifiers, all created once and stored forever:

| Id | Shape | Where stored | Notes |
|---|---|---|---|
| `deviceId` | `dev-` + 12 lowercase hex | app settings (DataStore / localStorage), **not** the inventory DB | stable across syncs, hubs and restores |
| `locationId` | `loc-` + 8 lowercase hex | app settings | a device gets one on first sync; joining an existing hub with a named location is a user choice |
| `hubId` | `hub-` + 8 lowercase hex | `hub.json`, created by the first writer | a device that reads a different `hubId` must stop and tell the user |
| record `uuid` | RFC 4122 v4, lowercase, no braces | one column per synced row | assigned lazily; see §3 |

The existing integer primary keys (`products.id`, `categories.id`, …) are **device-local and
will collide** between installs. They are kept for local speed and foreign keys, but no
integer id ever crosses a sync boundary on its own — every synced record also carries `uuid`,
and links between records are expressed with uuids (`categoryUuid`, not `categoryId`).

## 3. Migration from schema 10/11 (no sync fields)

Additive only. On first launch of the upgraded app, once per table:

```
for each row where uuid is null:
    uuid = v4();  at = max(row's own timestamp, migratedAt)  or just migratedAt
```

* Android: `MIGRATION_11_12` adds the columns with `''` / `0` defaults, and `StockRepository`
  backfills uuids in a transaction (`assignMissingUuids()`) because SQLite cannot call a UUID
  generator from DDL.
* Desktop: `S.db` rows gain `uuid` and `at` the same way, in `migrateSyncFields()`.
* `at` for a migrated row is the migration timestamp — so **anything the hub already knows
  about that product wins** unless the user edits it after migrating. This is intentional: it
  makes "import a phone backup, then join a hub" deterministic.
* Backwards compat: an older app importing a newer backup ignores unknown fields, exactly as
  `JsonImport` already does. `JSON_VERSION` stays `1`; `schemaVersion` becomes `12`.

## 4. Repository layout

Default prefix `stock-sync/` inside the repo (configurable, so several shops can share one
repo). All paths are POSIX separators, all files UTF-8 without BOM, 2-space pretty JSON.

```
stock-sync/
  hub.json                        the ONLY mutable file — CAS anchor + index
  revs/r000138-dev-9f2c1a4b8d01.json     immutable change bundle (one per push)
  snapshots/r000120-dev-9f2c1a4b8d01.json  immutable full-state compaction
  blobs/8f4a2c…e1.jpg             immutable photo, named by sha256 of its bytes
```

File names are derived, never trusted: `r<seq zero-padded to 6>-<deviceId>.json`.
`revId` is the file stem (`r000138-dev-9f2c1a4b8d01`). Sequence numbers are assigned by the
hub, so file names sort in causal order and two devices can never pick the same one.

### 4.1 `hub.json`

```json
{
  "format": "crummystock.hub",
  "version": 1,
  "hubId": "hub-4f8a21d0",
  "createdAt": 1794000000000,
  "updatedAt": 1794001356358,
  "updatedBy": "dev-9f2c1a4b8d01",
  "seq": 138,
  "head": "r000138-dev-9f2c1a4b8d01",
  "snapshotSeq": 120,
  "snapshotPath": "snapshots/r000120-dev-71c2.json",
  "catalogOwner": "dev-71c2a13f55de",
  "mainLocation": "loc-1a2b3c4d",
  "locations": [
    {
      "locationId": "loc-1a2b3c4d",
      "name": "Main shop",
      "role": "main",
      "createdAt": 1794000000000,
      "createdBy": "dev-71c2a13f55de",
      "lastSeenAt": 1794001300000,
      "lastPushSeq": 138,
      "productCount": 41,
      "note": ""
    }
  ],
  "devices": [
    {
      "deviceId": "dev-71c2a13f55de",
      "locationId": "loc-1a2b3c4d",
      "name": "Kitchen PC",
      "platform": "web",
      "appVersion": "1.4.0",
      "lastSyncAt": 1794001300000,
      "lastSeenSeq": 138
    }
  ],
  "revs": [
    {
      "seq": 138,
      "revId": "r000138-dev-9f2c1a4b8d01",
      "path": "revs/r000138-dev-9f2c1a4b8d01.json",
      "deviceId": "dev-9f2c1a4b8d01",
      "locationId": "loc-5e6f7a8b",
      "kind": "sub",
      "at": 1794001356358,
      "changes": { "catalog": 0, "stock": 3, "sales": 1, "requests": 0, "deletes": 0 }
    }
  ]
}
```

Rules:
* `seq` and `revs` are the **authority**: a push must set `seq = old.seq + 1` and
  `prevSeq = old.seq`. Anyone who reads a gap or a `prevSeq` that is not the current `seq`
  treats the hub as damaged and stops.
* `revs` lists only revs with `seq > snapshotSeq`. Older ones are folded into
  `snapshotPath`. If `revs.length > 200` after a push, the pusher writes a new snapshot and
  truncates.
* `catalogOwner` is the device currently allowed to publish `catalog`. It is the main
  location's device. A device whose location is not `mainLocation` is a sub, even if its
  local role still says main; the hub's main location is authoritative. Reassigning the
  hub's main location is a user action on both sides, never automatic.
* `locations` and `devices` are append/update-only registries. Deleting a location from the
  hub is not offered in v1 (a location that stops syncing simply goes stale; `lastSeenAt`
  makes that visible).
* `mainLocation` must exist in `locations`. The first device to bootstrap the hub writes
  itself in as `main`.

### 4.2 A rev file

A v2 rev is a list of **operations**, not records:

```json
{
  "format": "crummystock.rev",
  "version": 2,
  "revId": "r000138-dev-9f2c1a4b8d01",
  "seq": 138,
  "prevSeq": 137,
  "at": 1794001356358,
  "deviceId": "dev-9f2c1a4b8d01",
  "locationId": "loc-5e6f7a8b",
  "kind": "sub",
  "appVersion": "1.4.0",
  "full": 0,
  "ops": [
    { "op": "set", "kind": "product", "uuid": "6b1f…", "at": 1794001356358,
      "fields": { "name": "TADC Jax pin", "priceCents": 90000 } },
    { "op": "stock", "uuid": "6b1f…", "locationId": "loc-5e6f7a8b",
      "value": 7, "at": 1794001356358, "reason": "sale" },
    { "op": "add", "kind": "order", "uuid": "0f4c…", "at": 1794001356358,
      "fields": { "orderId": "ORD-…", "soldAt": 1794001356358, "totalCents": 90000 } },
    { "op": "del", "kind": "product", "uuid": "…", "reason": "discontinued", "at": 1794001356358 }
  ],
  "changes": { "catalog": 1, "stock": 1, "sales": 1, "requests": 0, "deletes": 1, "images": 0 }
}
```

* `kind` is `"main"` or `"sub"`. A `sub` rev **must not** carry catalogue `set`/`add` ops; a
  conformant reader ignores them if present (an older app mixed in is survivable).
* `full: 1` means "the ops describe the whole of the touched collections, not only what
  changed" — used for a device's first push and for "Send everything" after a repair.
* An empty `ops` array means "no change"; a rev with no ops is never built at all.
* `changes.catalog` counts catalogue ops, `deletes` counts `del`/`rem`, and `sales` counts orders
  and lines together. It is a summary for the hub manifest and the UI, never a merge input.
* The rev's `seq` — not each op — is the authority. Ops inside a rev are applied in **array
  order**, after every lower-seq rev. A v1 reader must reject a rev whose `version` is 2 rather
  than silently ignoring `ops` and applying an empty change.
* A **v1 rev** carries `catalog`/`stock`/`sales`/`requests`/`images`/`deletes` arrays of whole
  records instead. A v2 reader still accepts it (`version <= 2`) and applies it as the row-wise
  rules in §6; v1 writes each row as a `set`, each stock row as `stock`, each order/line as
  `add` and each delete as `del`. New revs are always v2.

### 4.3 Operations (normative)

Every operation is applied at once, in rev-`seq` order, then array order. `seq` is the sole
authority; an op never carries its own sequence.

| `op` | fields | meaning |
|---|---|---|
| `set` | `kind`, `uuid`, `fields{}` | Merge `fields` into the record. Create it if absent. A field not named is **left alone**, which is what lets two devices edit different fields of one row without losing either. |
| `add` | `kind:"productTag"`, `uuid` = `productUuid\|tagUuid`, `fields{productUuid,tagUuid}` | Insert a set member if absent. Re-adding is a no-op. |
| `add` | `kind:"order"\|"line"`, `uuid`, `fields{}` | Insert an event if absent. Never replaces: sales are append-only (§6.6). |
| `rem` | `kind:"productTag"`, `uuid` | Remove a set member and leave a `productTag` tombstone at this rev's `seq`, so snapshots and v1 readers agree it is gone. |
| `del` | `kind`, `uuid`, `reason` | Append a tombstone at this rev's `seq`; the row is hidden from then on. A later `set` with a higher `seq` resurrects it. |
| `stock` | `uuid` (product), `locationId`, `value` **or** `delta`, `reason` | The owning location's count. `value` is absolute; `delta` composes with the current value (used by movement-style writers). Later ops win by `seq`. |
| `request` | `row{}` | Upsert a proposal or a transfer; the stored row remembers this rev's `seq`. |
| `image` | `row{hash,ext,bytes}` | Insert the content-addressed index entry if absent. |

Rules:

* A `set` on `productTag` is treated as `add`; a `rem` is the canonical subtractive form.
* Ops for a catalogue kind this build does not know are ignored, so a newer kind can coexist.
* `fields` never contains `uuid`, `at`, `dirty`, `seq` or `syncSeq`; those are bookkeeping.
  `at` is the op's own audit timestamp, not a merge input.
* An op that names no changed field is not emitted, so a quantity-only edit on a sub cannot
  overwrite a price main changed yesterday. The exception is a row that was touched without a
  field changing (a tag or recipe edit marks the product dirty): it emits a `set` with empty
  `fields`, which the reader applies as a no-op so the writer can clear its local flag.
* Each device keeps a **stored edit base**: a local mirror of the hub's state as it last saw it — a
  disposable cache (desktop `sync-base` in IndexedDB, Android `files/sync-base.json`), excluded
  from backups. It is the replay floor when the device is already up to date, and `collect`/the
  local merge compare a dirty row with it, so only fields the user actually changed travel. If the
  base is lost, the next diff falls back to the hub's current state and is wider, but still safe;
  it is rebuilt after the session.
* An unpushed row is still the shopkeeper's latest word (§6.11). If the same *field* was changed
  both locally and remotely, the local value wins until it is pushed; a different field is blended
  and survives.
* The reader recomputes `requests[].resolved` from the merged state exactly as in §6.7; an `ack`
  is not a separate op — a device republishes the request row with `resolved: 1`.

### 4.4 Snapshot file

Same vocabulary, everything filled:

```json
{
  "format": "crummystock.snapshot",
  "version": 1,
  "hubId": "hub-4f8a21d0",
  "seq": 120,
  "at": 1794000900000,
  "deviceId": "dev-71c2a13f55de",
  "catalog": { "products": [...], "categories": [...], "...": "all catalog collections" },
  "stock": [ { "productUuid": "…", "locationId": "…", "quantity": 3, "at": 1794000900000 } ],
  "sales": { "orders": [...], "lines": [...] },
  "requests": [ ...pending only... ],
  "images": [ ...referenced only... ],
  "tombstones": [ { "kind": "product", "uuid": "…", "at": 1794000123456 } ]
}
```

## 5. Record envelope

Every synced record keeps its existing backup fields and gains exactly four:

| Field | Type | Meaning |
|---|---|---|
| `uuid` | string | global key |
| `at` | int ms | last modification this record admits to |
| `by` | string | deviceId that wrote `at` (informational) |
| links | string instead of int | `categoryUuid` on products/promos, `productUuid` on sale lines and recipes, `tagUuid`/`productUuid` on `productTags`, `providerUuid`/`materialUuid` on entries, `orderUuid` on lines |

Records inside a rev are **self-contained** — a product carries `name`, `barcode`,
`priceCents`, `quantitySnapshot` (main's own stock, see §6.3), `categoryUuid`, `imageHash`,
`tagUuids`, `favourite` is *not* synced, `isOutOfStock`/`isLowStock` are derived and are never
trusted from the wire (both apps recompute them locally).

A product in a rev therefore looks like:

```json
{
  "uuid": "6b1f0c9a-2f5e-4a80-9b11-72ff5e4c0a3d",
  "at": 1794001356358,
  "by": "dev-71c2a13f55de",
  "barcode": "LOC-45740649",
  "name": "TADC-Ribbit amarilla",
  "priceCents": 80000,
  "categoryUuid": "b0a1…",
  "imageHash": "8f4a2c…e1",
  "tagUuids": ["c2d3…"],
  "quantitySnapshot": 5,
  "lowStockThreshold": 5,
  "recipes": [ { "materialUuid": "d4e5…", "quantityMilli": 1000 } ]
}
```

`quantitySnapshot` is main's convenience copy of **its own** stock and is *never* applied to
another location. Real stock lives only in `stock` events.

## 6. Merge algorithm (normative)

Given a local state `L`, a hub manifest `H`, and the revs `R = snapshot(H) + revs(H)` in
ascending `seq` order, the merged result `M` is produced by:

1. **Base.** If `H.snapshotSeq > 0` load the snapshot as the base, else start empty.
   `baseSeq = H.snapshotSeq`.
2. **Replay** every rev with `seq > baseSeq` in ascending order. If the rev has an `ops` array,
   apply the operations in array order per §4.3 and skip steps 3–8 for that rev. Otherwise apply,
   *in this exact order*: `catalog`, `deletes`, `requests`, `stock`, `sales`, `images` (v1).
3. **Catalog upsert.** Key = `uuid`. Insert if absent. Otherwise replace the stored record
   with the incoming one when `incoming.seq > stored.seq` — `seq` is the sole authority,
   because wall clocks on phones are wrong often enough to matter. `at` is kept for display
   and conflict reporting only. Every stored record remembers `seq`, the rev that last wrote
   it; that is the field that decides, and it is why the fixtures are reproducible.
4. **Deletes.** Append `tombstones += {kind, uuid, at = rev.at, seq = rev.seq}`. A record is
   hidden from view and from every later merge if a tombstone exists for its `uuid` with
   `tombstone.seq >= record.seq`. A later rev that re-upserts the same `uuid` (higher `seq`)
   therefore **resurrects** it, which is what the user means when they re-create a product
   someone else deleted. Tombstones are pruned at `now - 400 days`.
5. **Stock.** Key = `(productUuid, locationId)`. Replace when `incoming.seq > stored.seq`.
   Rows for a location the device does not know are kept (main shows them; a sub hides them in
   the UI but the merge keeps them, so the state on every device is the same state). A
   `productUuid` with no catalog record is kept as an orphan — it may arrive before the product
   in the same rev sequence, and dropping it would silently lose a delivery.
6. **Sales.** `orders` and `lines` are keyed by `uuid`; **insert-if-absent only**, and the
   stored `seq` is only ever the first one seen. Never replaced, never edited. A cancelled
   order is hidden by an `order` tombstone and its quantity is restored by the cancelling
   location's stock event in the same rev.
7. **Requests.** Deduped by `request.uuid`; the stored row remembers `seq`. Nothing is
   auto-applied. A request is resolved by a catalog record whose `uuid` equals
   `request.target` whose `seq > request.seq` — that rev carries main's own write, so the
   request disappears from main's queue on its own after main applies it.
8. **Images.** `images` entries are index-only (`hash`, `ext`, `bytes`, `seq`). They never
   conflict. A device downloads a blob only if it has a catalog record referencing that hash
   and does not already hold the bytes.
9. **Local write-back.** Only after 1–8 succeed does the device touch its own tables:
   * catalog: upsert by `uuid`, keeping the local integer id for existing rows;
   * stock: rows for *this* device's location are already its own `products.quantity` and are
     not overwritten by the merge (see §6.11); rows for other locations go to the per-location
     stock table, which is display-only for a sub and the consolidated view for main;
   * sales: insert rows whose `uuid` is unknown locally;
   * tombstones: delete matching local rows.
10. **Persist progress**: `lastAppliedSeq = H.seq` per location, plus `lastSyncAt`.

### 6.11 Local rows, pending edits and conflicts

The device's own table is a merge input, not just an output. A local row that has been synced
before has a `seq`; one that has never been pushed (created locally, or restored from a
backup) has `seq = 0` and `dirty = 1`. When a hub record and a local row share a `uuid`:

| Local row | Hub record | Result |
|---|---|---|
| `dirty = 1` | any | **local wins**, and the divergence is appended to `conflicts` so the UI can show "this product was changed here and on the hub". The local row then goes out in the next rev, where its higher `seq` makes it the truth for everyone. |
| `dirty = 0`, `local.seq < incoming.seq` | newer | hub wins, local row updated |
| `dirty = 0`, `local.seq >= incoming.seq` | not newer | local unchanged (rev already seen / replayed) |
| `dirty = 1`, catalog, this device is a **sub** | — | the edit is *published as a request* and `dirty` is cleared, so the next pull restores main's value. The sub's rename is in main's queue, not silently living on only one phone. |

The first row is a **three-way** rule when the device holds an edit base (§4.3): only fields where
`local != base` are applied onto the hub row, and only those fields are published. A remote change
to a different field is therefore kept, not overwritten by the stale copy the edit was made on.
A same-field concurrent edit still resolves in favour of the local row until it is pushed, and the
row is reported in `conflicts` whenever the hub moved.

`dirty` is only ever cleared by a successful commit, or by the sub-request path above. So a
sync failure can never mark unpushed work as pushed.

Determinism requirement: replaying the same `R` onto the same `L` on the web and on Android
must produce identical `M` — identical ordering included. Ordering for display is by
`name COLLATE NOCASE` for catalog records and `soldAt DESC` for orders, so it is a property of
the data, not of the merge. Fixtures in `sync-vectors/` pin this.

### 6.12 What the merge rules mean in practice (normative, pinned by fixtures)

* A record taken from the hub is stored with `dirty = 0`; a record the device itself wrote has
  `dirty = 1`. That flag is what §6.11 reads to decide protection, so it is not decoration.
* `seq` on a record is **the seq of the rev that authored it**. For an order or a line that is
  the rev that first carried it — never a later re-push of the same event — so a tombstone
  placed against a re-pushed order still hides it, using the order's original seq.
* A stock row is an *absolute* count for exactly one location, and **only that location's own
  devices ever publish it** — `collect` drops a dirty row whose `locationId` is not the writer's,
  whoever the writer is. Stock therefore never moves between locations as an absolute number:
  that would silently undo whatever the receiving shop sold in the same window. It moves as a
  `transfer` request instead (§6.14).
* `requests[].resolved` is recomputed from current state on every merge for catalog kinds, and is
  **sticky once 1**: a request main fulfilled, or a delivery the receiving location applied, must
  never fall back to unresolved because a later rev moved something else. For kinds the rule
  cannot judge (a transfer) the value the consumer publishes is authoritative, so an ack survives
  the replay. `resolved` for a catalog kind is never written back as an edit of someone else's
  request; each device recomputes it locally from the records that are there.
* A **delete request** (`fields.deleted = true`) is the one catalog request with no row to match:
  it is fulfilled when the target is absent and a tombstone of that kind with `seq >= request.seq`
  is present. Additions are compared field by field as usual.
* A **tag link** is a catalog row keyed `productUuid|tagUuid`, not an RFC uuid. A sub proposes a
  new link as a `productTag` request with `{productUuid, tagUuid}`; a removal travels as a
  `productTag` tombstone, which `collect` turns into the same `deleted` request shape it builds
  for any other sub delete.
* Merge conflicts are reported as `{kind, uuid, localSeq, hubSeq, reason}` where `reason` is
  `"local-unpushed"` today; `uuid` is the *row key*, so a stock conflict reads
  `"p-0001|loc-north001"`. Reported conflicts never change the outcome — the local row wins —
  they exist so the Sync screen can say which numbers disagreed.
* The merged `state` object carries **no** `seq` field. Sequence position lives in the file
  envelope (`snapshot.seq`, `rev.seq`) and in the return value's `lastAppliedSeq`, which keeps a
  state blob meaningful on its own.

### 6.13 Building a rev (the push half of the contract)

`collect` turns this device's dirty rows into exactly one rev of operations:

* `seq = hub.seq + 1`, `prevSeq = hub.seq`, `at = now`, identity from the device's own config.
* A main **diffs each dirty catalogue row against the hub's own state** (the merge of the pulled
  revs with `local = null`) and emits a `set` op naming only the fields that differ. A row the
  hub has never seen sends every field, which is how the reader creates it. A clean row is
  silent. A sub emits no catalogue `set` at all: its edits were already turned into requests
  (§6.7/§6.14), and the requests are the ops it sends.
* Stock is one absolute `stock` op for the writer's own location, never another location's.
* Orders and lines are `add` ops (insert-if-absent). Requests are `request` ops. Images are
  `image` ops. Tombstones become `del`, `rem` (tag links) or, for a sub's catalogue delete, a
  `request` with `fields.deleted = true`.
* No op carries `seq`, `dirty` or `syncSeq`; the rev's own `seq` is the authority the reader
  uses. Sending local bookkeeping would only invite the two apps to disagree about which won.
* `changes` counts `{catalog, stock, sales, requests, deletes, images}`; `sales` counts orders and
  lines together. If every count is zero **no rev is built and no seq is burned**, so a sync with
  nothing to say is free and never moves the hub.
* The pusher then updates `hub.json` in the same commit: `seq`, `head`, its own `revs[]` entry,
  `locations[].lastSeenAt`/`lastPushSeq`, `devices[].lastSyncAt`/`lastSeenSeq`, and a snapshot
  when `revs` passes `SYNC_MAX_REVS`.

### 6.14 Transfers: how stock actually moves between locations

Because a location's count is only ever written by that location, moving goods is a two-step
conversation carried entirely by the machinery above — no new merge rule, no new file kind:

1. The sender (main or any location) creates a request
   `{uuid: <v4>, kind: "transfer", targetUuid: <productUuid>, fields: {delta: 20, to: "loc-north001", from: "loc-main0001", note: "weekend restock"}, at: now}`
   where **`delta` is always positive: it is the number of units on the truck**. The sender also
   writes an ordinary stock event for its *own* location, decreasing it by `delta` with
   `reason: "transfer-out:<request uuid>"`. Both leave in one rev.
2. The receiver pulls, sees a pending transfer in its Sync screen, and either taps **Receive** or
   lets "accept deliveries automatically" do it. Applying it means: own `quantity += delta`,
   a stock event for its own location with `reason: "transfer-in:<request uuid>"`, and the
   request row re-published with `resolved: 1`. Nothing was written into the sender's row.
3. Both push. The sender's count fell because it made its own event; the receiver's count rose
   because it made its own event. Two locations that sold units while the crate was on the truck
   both keep those sales — which is the whole reason transfers are not absolute rows.

Rules that fall out of this and are checked by `merge-transfer`:
* `delta` is an integer number of units and may be negative; `to` and `from` are location ids.
* A request already `resolved` is applied **exactly once** per location: a device remembers the
  request uuids it has consumed in `sync_applied` (Android) / `S.db.syncApplied` (desktop) and
  ignores a repeat. Without that, a re-pull would inflate the shelf.
* Applying a transfer the receiver has no product for (deleted, or not arrived yet) leaves it
  pending and says so; it is never applied to a guessed product.
* The sender's own decrement is a normal stock event, so if the sender dies before the receiver
  accepts, the units are simply counted short at the sender and still arrive: nothing is lost,
  and the discrepancy is visible in the audit row rather than silently patched.

## 7. Push protocol

```
sync(mode):
  hub = read hub.json                        # keep its CAS token (git blob oid / sha / mtime)
  if hub missing:
      first device -> bootstrap(hub.json + my full rev) as the main inventory, done
      (later devices see mainLocation and join as subs)
  if hub.mainLocation == my location: I may publish catalog; a joining device is a sub
  apply(hub, revs I have not seen)           # this is the pull; it happens even in "push-only" mode
  changes = collectDirty()                   # §7.1
  if changes empty: report "nothing to push"; do not consume a seq
  rev = buildRev(seq = hub.seq + 1, prevSeq = hub.seq, changes)
  files = [revs/<rev path>] + blobs I must add
  if revs.length > 200: files += snapshot     # compaction by whoever pushed
  hub' = hub with seq/revs/locations/devices updated
  commit atomically(files + hub.json, CAS on hub's token)
      on CAS conflict: re-read hub, rebuild rev against the new seq, retry with
      exponential backoff (max 6 attempts)
      after 6: leave local changes dirty, report CONFLICT, never lose data
```

Two hard rules:
* **Pull before push, always.** A rev's `prevSeq` must be the hub's current `seq`, so a push
  implicitly rebases. This is what removes textual git conflicts from the picture entirely:
  the hub's history stays linear.
* **Nothing is cleared as clean until the commit succeeds.** `dirty` is cleared only from the
  successful-commit path, and a failure leaves every local change intact.

### 7.1 Change tracking (the only invasive part)

Both apps need to know what changed since `lastAppliedSeq`.

* Android: columns `uuid TEXT NOT NULL DEFAULT ''`, `at INTEGER NOT NULL DEFAULT 0`,
  `dirty INTEGER NOT NULL DEFAULT 0` on `products`, `categories`, `tags`, `promos`,
  `providers`, `materials`, `material_entries`, `product_materials`; `uuid`/`at`/`dirty` on
  `sale_orders` and `sales` too (`sales.uuid` needed because its `id` is local). Every write
  in `StockDao`/`SuppliesRepository` stamps `at = now`, `dirty = 1`. Deletes are mirrored into
  a `sync_tombstones(kind, uuid, at, reason)` table inside the same transaction.
* Desktop: the same four fields inline on each record object in `S.db`, plus
  `S.db.syncTombstones[]`. `edit()`, `addFakeData()`, promo/category/tag/supplies writers set
  `at`/`dirty`; deletes append a tombstone. `S.db` already serialises wholesale, so nothing
  else changes.
* `collectDirty()` = "every row where `dirty = 1`" for the collections this role may publish.
  On success, clear `dirty` on exactly those rows (by `uuid`, not by id).

## 8. Transports

### 8.1 GitHub (`api.github.com`) — default

Read:
```
GET /repos/{owner}/{repo}/git/trees/{branch}?recursive=1
    -> entries; gives every path + blob oid in one call
GET /repos/{owner}/{repo}/git/blobs/{oid}   Accept: application/vnd.github.raw
    -> file bytes
```
Write (one atomic commit, no force):
```
POST /repos/{owner}/{repo}/git/blobs          {content: base64, encoding: "base64"}
POST /repos/{owner}/{repo}/git/trees          {base_tree, tree: [{path, mode:"100644", type:"blob", oid}]}
POST /repos/{owner}/{repo}/git/commits        {tree, parents: [headCommitSha], message, author}
PATCH /repos/{owner}/{repo}/git/refs/heads/{branch}   {sha, force: false}
```
`force: false` is the compare-and-swap: if another device moved the branch since we read it,
GitHub answers `422 Reference update failed`/`409`, and we rebase and retry.

Auth: `Authorization: Bearer <fine-grained PAT>` scoped to that one repo with
*Contents: Read & write*. `Accept: application/vnd.github+json`,
`X-GitHub-Api-Version: 2022-11-28`. All requests over HTTPS, so the browser needs no
cleartext exception and Android needs no network security config. The API is CORS-enabled for
`*`, which is why a `file://` page can use it — the one hard constraint on the desktop app.

Branch must already exist? No: an **empty repository is bootstrapped by the first sync** —
that device becomes the Main inventory, pushes its full local state (or writes just the hub
if the shop is empty), creates the root commit and the branch ref, then writes `hub.json`.
Later devices see `mainLocation` and join as subs. If the branch exists, use it.

### 8.2 Folder

Same files, same rules, on a local or network folder: desktop uses the **File System Access
API** (`showDirectoryPicker()`; the handle is saved in IndexedDB under
`stock-sync-dir`, and `queryPermission`/`requestPermission` re-grants it on the first click
after a reload — a user gesture is unavoidable), Android uses a **SAF tree URI** through the
existing `ExportFiles`/`DocumentFile` helpers.

There is no CAS, so a `hub.lock` file is used: `{"deviceId":"dev-…","at":…}` written before
the commit and re-read to confirm it is still ours; considered stale after 60 s and broken
locks are ignored with a warning. Writes go blobs → revs → snapshot → hub.json **last**, so a
half-finished sync is invisible to every other device: nothing reads payload files unless
`hub.json` names them.

If the folder happens to be a git clone you commit and push with your own client; the app
never runs git.

## 9. Photos

`blobs/<sha256 of bytes>.<ext>`, `ext` from the local file name (default `jpg`). Content
addressing does three jobs at once: identical photos across devices are stored once, a blob can
never conflict, and "do I already have this?" is a hash lookup instead of a download. The
local file name (`imagePath` on Android, the `S.imgs` key on desktop) stays device-local and
is rebuilt from `imageHash`.

Default: sync photos. A "Sync photos" switch turns it off; a rev then omits `images` and the
blob uploads, and photos simply stay where they are (still transferable by backup or Wi-Fi).

## 10. Security

* The PAT is stored in the app's private storage only — Android `SettingsRepository`
  DataStore, desktop IndexedDB under `stock-sync-auth` — never in a backup zip, never in
  `localStorage`, and never in the repo. `settings.deviceSpecific` already has a
  "written but never restored" block; the token does not even go there.
* The repo holds the shop's data unencrypted: anyone with the token or repo access can read
  every price, sale and photo. Use a **private** repo, a fine-grained single-repo token, and
  rotation. Say so in the UI.
* HTTPS only. Sync never sends anything to a host other than the configured API base.
* Nothing runs in the background: sync is a button, plus a "check when the app opens" prompt
  that only *asks*. This keeps the app's local-first promise: no account, no telemetry, and no
  silent write to the shop's records.
* A rev from an unknown device is applied only after the user has joined that hub
  deliberately; `hubId` mismatch is a hard stop.

## 11. Versioning

* `format` strings are exact-match (`crummystock.hub`, `.rev`, `.snapshot`, `.blobs-index`).
  Unknown format → refuse, explain.
* `version` greater than the app's own → refuse to push, allow pull only if `version` is
  readable-as-known. A v1 app refuses `version: 2` outright and names the app to update; that is
  deliberate, because a v2 rev's payload is `ops` and a v1 reader would otherwise apply an empty
  change and report success.
* A v2 app reads v1 hubs, revs and snapshots indefinitely (`version <= 2`): v1 revs are applied
  with the row-wise rules in §6, and a v1 snapshot is a valid base. The first push by a v2 app
  writes `version: 2` revs and a `version: 2` hub; after that, only v2 apps can read it.
* Fields not listed here are ignored by both readers, so forward compatibility for additive
  changes still holds; anything that alters merge semantics bumps `version`.

## 12. Fixtures

`sync-vectors/` — the same files drive the Kotlin test and the desktop test:

| File | Pins down |
|---|---|
| `merge-basic.json` | catalog down, stock up, per-location rows, `seq` stamped on every record |
| `merge-order.json` | `seq` beats `at`: a late rev with a three-day-slow clock still wins |
| `merge-deletes.json` | tombstone hides, a higher seq resurrects, a deleted product's stock row survives as an orphan |
| `merge-requests.json` | a sub's catalog edit becomes a request; settled only when the catalog says what was asked |
| `merge-transfer.json` | a delivery is applied once, stays applied through a full replay, and never writes the sender's or the receiver's count as a foreign row |
| `merge-sales.json` | append-only orders and lines, dedupe across two pushes, cancellation and its stock event |
| `merge-orphan-stock.json` | a stock event for a product that arrives two revs later is not dropped |
| `merge-local-dirty.json` | unpushed local work survives the pull and is reported as a conflict |
| `merge-snapshot-compaction.json` | the replay floor is `max(lastAppliedSeq, snapshotSeq)`; a folded rev is never re-applied |
| `merge-ops.json` | two v2 op revs: field-level `set` (different fields of one row both survive), `rem` subtracts a tag link, `add` does not double an order, a stock `delta` composes with an absolute count, a request retires itself |
| `collect-dirty-rev.json` | the exact rev a device puts on the hub: v2 envelope, ops, stripped bookkeeping fields, `changes` counts, foreign stock rows dropped |
| `collect-ops-diff.json` | a main sends only the fields that differ from the hub's own state; a new row sends every field; a clean row is silent |
| `collect-ops-base.json` | the stored edit base wins over the hub's newer state: a stale field is not re-sent, only the field the user changed |
| `merge-ops-base.json` | three-way merge with a base: a local price edit and a remote rename both survive; a same-row conflict is still reported |
| `ids-assignment.json` | uuid hydration: idempotent, preserves existing identities and derived flags |

Run the desktop half with `node sync-vectors/harness.mjs` (it extracts the engine out of
`index.html`, so it grades the code that ships) and the Android half with
`./gradlew :app:testDebugUnitTest --tests "*SyncVectorTest*"`. Each vector also checks that
replaying from the state it produced changes nothing: a sync you cannot safely repeat is a sync
that will corrupt a shop the second the network hiccups.

---

## 13. What changes in each app

**Desktop** (`index.html` is the only source of truth; in the build folder it is
`release/index.html`, then rebuild the dev profile):
`migrateSyncFields()` on load; `at`/`dirty` on every writer; a `sync` module (hub read/write,
GitHub + folder transports, merge engine); Config → **Sync** panel; main inventory view gains
per-location stock columns; a pending-requests queue for main.

**Android** (schema `11 → 12 → 13`, both additive): v12 adds uuid/at/dirty columns plus the
`sync_tombstones`, `location_stock`, `sync_requests` and `sync_locations` tables; v13 adds the
stock flags and image hash to products, `locationId` to orders, identity to purchase lines and the
`sync_images` index. `SyncEngine` is the pure engine (graded by the same fixtures), `SyncBridge`
is the Room projection, and `GitHubTransport`/`FolderTransport` plus the Sync screen sit above it.
Android keeps working exactly as before with sync switched off: no hub configured means no new
columns are ever consulted and no network call is made.
