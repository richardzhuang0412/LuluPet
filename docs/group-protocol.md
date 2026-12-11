# Group protocol (噜噜客厅) — wire format v1

Status: P1 (Mac, web and Windows clients; §4a / §4b fix what every client must do the same). Frozen items are listed in
[upgrade-compat.md §24](upgrade-compat.md). Reference code: `relay/spec/group-e2e.mjs`; vectors:
`relay/spec/group-vectors.json`; relay rules: `relay/core/group-rules.js`; self-hosted Firebase rules:
[firebase-setup.md](firebase-setup.md) (the `groups` block).

A group is 2–8 people. Everyone in it sees the same shared room (客厅) with every member's pet in it; each member
moves their own pet (drag, or idle wandering), and the others see the position in near real time. Messages go to
everyone (optionally addressed to one member with `to`, still visible to everyone). A person can be in a pair and
in a group at the same time; they never share data. A pair is not needed: the invite is all it takes (Mac 「一个人」
mode; web / Windows 「一个人用 / 只加群」 on the first run, stored as `lulupet.config` `{server: "solo", character}`).

Groups work on both backends with **one wire format**: 噜噜中转 (the hosted relay) and a self-hosted Firebase
Realtime Database. Every record is end-to-end sealed with the group key on both.

## 1. Code, routing id, key

```
display    G1-ABCDEF-GHJKLM-NPQRST-UVWXYZ    (24 secret chars, alphabet ABCDEFGHJKLMNPQRSTUVWXYZ23456789, CSPRNG,
                                              120 bits — same alphabet and generator as R1 pair codes)
parse      upper-case, drop whitespace and "-", must start with "G1", then exactly 24 alphabet chars
secret     the 24 chars, ASCII
salt       "lulupet-hosted-v1"                                   (same as pairs)
routingId  base32lower(HKDF-SHA256(secret, salt, info "lulupet/group-route/v1", 20 bytes))   → [a-z2-7]{32}
key        HKDF-SHA256(secret, salt, info "lulupet/group-e2e/v1", 32 bytes)                    → AES-256-GCM
AAD        "lulupet/group-e2e/v1\n" + routingId + "\n" + path + "\n" + canonical(outer)
```

- Everything else is the pair format (design/hosted/DESIGN.md §2): 12-byte random nonce, 128-bit tag, plaintext
  padded with spaces to 128 / 256 / 512 / 1024 / 2048 / 4096 bytes, envelope = `{...outer, n, c}` (base64url
  without padding), `canonical(outer)` = sorted keys, no whitespace, values only safe integers or tokens
  `[A-Za-z0-9._:-]{0,64}`. `path` is relative to `/groups/<routingId>/` (e.g. `members/m3`).
- Distinct info strings and AAD prefix: the same 24 chars used as `R1-` and as `G1-` give unrelated routing ids and
  keys, and a group envelope can never be opened as (or replayed into) a pair's. The vectors pin this
  (`pairRoutingIdOfSameSecret`).
- Self-hosted groups use the same code; the invite additionally carries the database URL (as pair invites do).
  The routing id, not the secret, is the path, so the database never holds the code.

## 2. Members are slots m1…m8

The member id on the wire is a **slot**: `m1` … `m8`. Eight slots = the member cap, enforced structurally by a
regex on both backends (Firebase rules cannot count children). A slot is held by one person (all their devices).

`members/<slot>` = `{k, at, n, c}`

| field | where | meaning |
|---|---|---|
| `k` | outer, plaintext | claim key: 16 chars `[a-z2-7]` (80 random bits), chosen when the person joins, never changes. A slot that is taken keeps its `k`: both backends refuse a write that would replace it with another `k`. Also tells a reused slot from its previous holder. |
| `at` | outer | ms of the last change of this record |
| inner | sealed | `{k, nick, character, color, outfit?, joinedAt, app?}` — `k` repeated (receivers drop the record if inner `k` ≠ outer `k`); `nick` ≤ 32 UTF-16 units (UI: ≤ 8 chars); `character` `lulu`/`lumei`; `color` 0–7; `app` = version (Mac) |

### Joining (claiming a slot) — race-safe on both backends

1. `GET members.json?shallow=true` → which slots are taken (optimization only).
2. For the first free slot: `PUT members/<slot>.json` with header **`if-match: null_etag`** and the sealed record
   (sealed for *that* slot's path).
   - `200` → the slot is yours.
   - `412 Precondition Failed` → somebody claimed it first (the body is their record); try the next free slot.
3. No free slot → "this group is full".

`if-match: null_etag` is Firebase REST's documented conditional request ("overwrite only if null"); the relay and
`tools/fake_firebase.py` implement the same (`relay/test/groups.backends.test.mjs`: two claimers at the same moment
→ m1 and m2, 50 rounds on each backend; ten at once → eight slots, two "full"). The claim key rule is a second
guard: even an unconditional PUT cannot take a slot that has another `k` (relay: 403 `slot taken`; Firebase rules:
permission denied). A client whose conditional request is impossible (see open questions: CORS on Firebase) may
claim with a plain PUT and treat 403 as "taken".

**Second device** of the same person: pick "I'm already in this group, I'm <nick>" → reuse that slot and its `k`
(read from `members/<slot>`); store slot + `k` locally. **Leaving**: send a `leave` message, then DELETE
`presence/<slot>`, `read/<slot>`, `members/<slot>`. Messages sent before stay (shown with the `nick` they carry).
**Slot reuse**: a later joiner may get the freed slot; messages carry the sender's `k`, so a message whose `k` ≠ the
current holder's is shown as a former member (gray, with its own `nick`).

## 3. Paths

All below `/groups/<routingId>/`. Same REST + SSE subset as pairs (GET / PUT / PATCH / POST on messages / DELETE,
`orderBy="ts"` queries on `messages`, `shallow=true`, SSE `put` / `patch` / `keep-alive`), plus ETag (§2).

| path | value (outer = plaintext, inner = sealed) | written by |
|---|---|---|
| `meta/name` | `{at, n, c}`; inner `{name, by: <slot>, nick, at}` — group name ≤ 24 UTF-16 units | anyone (last writer wins), plus a `rename` message |
| `meta/closed` | plaintext `{at}` | anyone, when the group moves to a new code (§5). After it, the group takes no writes except DELETE of the whole group |
| `members/<slot>` | §2 | that member |
| `presence/<slot>` | `{lastSeen, device?, n, c, room?}`; inner = presence object (`character`, `outfit`, `pose`, `dnd`, `focus`, `app`, … as in pairs, **no** `place` in groups) + `roomOpen` (bool) + `activeAt` (ms of the last input on that device, §4b) + `memberAt` (`at` of the member record; a receiver holding an older record reads `members` again — that is how nick / colour changes reach the others) | that member's active device |
| `presence/<slot>/room` | `{n, c}`; inner = room position `{x, y?, facing, action, at, dur?}` (§4) | that member's active device |
| `messages/<key>` | `{from: <slot>, ts, kind: "sealed", v: 2, p, n, c}`; inner §6 | any member |
| `read/<slot>` | plaintext `{ts, device?, at?}` = newest message `ts` this member has seen (shared by their devices) | that member |

- The heartbeat is a **PATCH** of `presence/<slot>` with `{lastSeen, device?, n, c}`, so the `room` child stays.
  The first write of a session is that PATCH (the backends require `lastSeen` and the sealed envelope on the node).
- `presence/<slot>` and `read/<slot>` can only be written while `members/<slot>` exists.
- `device` is outer only when it is a short token (as in pairs); otherwise it stays inside.
- Streams per device: **2** — `messages.json?orderBy="ts"&startAt=<cursor>` and `presence.json` (heartbeats arrive
  as `patch` at `/<slot>`, positions as `put` at `/<slot>/room`, leaves as `put` null). Members and meta are read
  on start and when a message of kind `join` / `leave` / `rename` / `recode` arrives (or with a 3rd stream on
  `members.json` while the room is open — allowed, still within the limits).

## 4. Room positions (no shared room state)

Each member writes only their own `presence/<slot>/room`. There is no room node that several people change, so
there are no conflicts: last writer wins **per member**, and receivers keep, per slot, the sample with the largest
`at` (older samples arriving late are dropped).

```
x       0…1   centre of the pet along the floor (room-size independent)
y       0…1   height above the floor (0 = standing; > 0 while held during a drag). Optional, absent = 0
facing  "l" | "r"
action  token ≤ 24 chars: idle, walk, drag, happy, sleep, quiet, focus, wave, … (the receiver plays the matching
        clip of that member's own character/outfit, falling back to idle)
at      writer's clock, ms — ordering only, never used for animation timing (clocks differ)
dur     0…60000 ms, optional: the receiver animates from where it currently shows the pet to (x, y) over `dur` ms of
        its own clock. Absent / 0 = jump there. After `dur`, `walk` and `drag` turn into `idle`; other actions stay
        until the next sample.
```

Who writes and how often (one device per member: the holder, by the seat rule of §4b):

- **Idle wandering**: the writer picks a target and sends **one** sample per walk (`action: "walk"`, `dur` = walk
  time). Wander only while this member's own room window is open; at most one walk every ~15 s on average.
- **Dragging**: samples at most every 500 ms (≤ 2 Hz) with `action: "drag"`, `dur: 500`, plus one final sample on
  drop (`action: "idle"`, `dur` ≈ 300). Receivers therefore lag ~0.5 s and move smoothly.
- **Actions** (happy, sleep, …) and position changes: one sample on change.
- **Heartbeat**: PATCH of `presence/<slot>` every **45 s**, and at once when the inner presence changes
  (outfit, dnd, focus, `roomOpen`). Online = `now − lastSeen < 120 s` (receiver's clock, as in pairs).
  Mac v0.25.1 (relay load, upgrade-compat §26): 45 s only while the device is in use (input since its last write);
  with no input since then the keep-alive is every 90 s (still inside 120 s). Retries back off and honour 429 /
  `Retry-After`.
- Entering: a member coming online with no room sample is shown entering from the right edge (receiver-side).
- Nothing about positions is in messages; nothing is persisted beyond the latest sample per member.

## 4a. The same room on every client (P1, Mac / web / Windows)

Everyone must see the same pets in the same places doing the same things, so these are fixed for all clients.
**Source of truth: `relay/spec/group-room.json`.** `LuluCoreTests` (Swift, `runRoomParityTests`) and
`web/tests/room-parity.test.mjs` check their code against that file; change it together with both.

| what | value |
|---|---|
| colours (`color` 0–7) | `#ff9f43 #3d8bfd #ef5da8 #8e6cf1 #20b486 #e5534b #c9a227 #17a2b8` (橙 蓝 粉 紫 绿 红 金 青); a new member gets the first colour nobody uses, all taken = the least used |
| floor / door | pets stand at x 0.06…0.86 (wandering stays inside); the door is at x = 0.93: entering pets start there and walk in, leaving pets walk there and disappear |
| default spot (no sample yet) | by slot, interleaved so a few members already stand apart: m1 0.14, m2 0.46, m3 0.74, m4 0.30, m5 0.60, m6 0.22, m7 0.84, m8 0.38 |
| walk time | distance / 0.07 per second, 1.5–8 s (`dur` of a wander walk; receivers use the same for walking in / out) |
| emotes (`emote` token → bubble over the sender in every room) | `happy` 🎉 开心 · `wave` 👋 打招呼 · `react` 😆 哈哈 · `quiet` 🤫 嘘 · `sleep` 💤 困了 |
| clip per action (own outfit only) | idle/walk → idle; drag, react → react; happy (and unknown tokens) → happy; wave → the outfit's own wave clip, else react, else happy; quiet → quiet; sleep → sleep, else quiet; every fallback ends at idle |
| status (precedence 勿扰 > 专注 > away) | 勿扰 = the quiet clip held still + mood badge (😤 💼 😴 🤐, unknown 🔕); 专注 = the outfit's reading clip (噜噜 classic `tool_F01`) looping, else the quiet still, + 📖; away = online, not me, and the sealed `activeAt` more than **10 min** old: the sleep clip looping, else the quiet still, + 💤 |
| 开黑集合 | coming = the caller + everyone whose latest answer is `in`, sorted by slot. The *i*-th of *n* coming members walks (its own device writes the sample) to `clamp(0.46 + (i − (n−1)/2) × min(0.2, 0.75/n))`, e.g. 3 coming → 0.26, 0.46, 0.66. Answering `later` / `out` while standing within 0.3 of the middle: walk to 0.1 (if left of 0.46) or 0.8. When the gather arrives every pet in the room jumps once, left to right, 0.25 s apart; when newcomers arrive, the coming pets jump again ~2.6 s later. Buttons: 来了 / 等我 5 分钟 / 这次不了 |

## 4b. One writer per member: the seat rule

A member may have several devices online (a Mac at home, a web tab at work, a Windows PC). Exactly one of them
writes the slot's heartbeat and room position at a time — the **holder** = the `device` of the slot's last heartbeat.
Every heartbeat carries, sealed, **`activeAt`** = ms of the last keyboard / mouse input on that device (Mac: HID idle
time; Windows: the system idle time; web: input in the page and its 客厅 views). A device decides at each heartbeat
(and whenever presence changes) with `relay/spec/group-room.json` → `seat.cases`:

1. Nothing is written before the first presence snapshot (who holds the slot is not known yet).
2. Write if nobody holds the slot, this device holds it, the holder is offline, or the holder's heartbeat has no
   `activeAt`.
3. The holder keeps the slot while it is **in use**: its `activeAt` at most **60 s** old.
4. A **desktop** client (device id not starting with `web-`: the Mac, Windows) takes over from a **web tab** that is
   not in use, even when the desktop is idle itself (the computer at home is the default writer, as in pairs).
5. Otherwise a device takes over only when it is in use itself and its input is at least **2 s** newer than the
   holder's.
6. Dragging one's pet on a device takes over at once (a heartbeat, then the position).

"In use" on both sides keeps two devices from taking the slot from each other in turns. **Windows is a desktop**:
in groups its device id is `win-<id>` (the same id as its pairs' `web-<id>`, other prefix), and its `activeAt` comes
from the system idle time, so a Windows PC behaves like a Mac towards a web tab of the same person.

## 5. Group life

- **Create**: generate a secret, claim `m1`, write `meta/name` (optional) and a `join` message.
- **Rename**: write `meta/name` and a `rename` message (logged in the group record: "小王 改了群名").
- **Remove someone = new code**: whoever does it creates a new group (new code, new key), shares the new code
  privately; in the old group sends a `recode` message (it never contains the new code), then PUT `meta/closed`.
  Clients that see `meta/closed` show "this group moved to a new code — ask a friend for it". There is no owner;
  anyone may rename or re-code, and the record says who.
- **Delete**: `DELETE /groups/<id>.json` removes everything (any member; confirmation in the UI).

## 6. Messages

Outer: `{from: <slot>, ts, kind: "sealed", v: 2, p, n, c}`; `from` and `ts` repeat the inner ones (checked on open).
`p` (push hint) is set per kind as in the table below (always written). No server pushes group messages in v1;
it is there so a later push service does not need a new format.

Inner, common: `{from, k, nick, kind, ts, v: 1, character, outfit?, color?, to?}`. `nick`, `character`, `outfit`
are copies at send time so the record stays readable after a member changes or leaves. `to` = one slot (absent =
everyone). **`to` is sealed**: everyone stores and can read the message; only the addressed member's pet calls
attention to it.

| kind | extra inner fields | p |
|---|---|---|
| `text` | `text` ≤ 500 UTF-16 units; optional `replyTo` / `replyPreview` as in pairs (upgrade-compat §22) | `m` |
| `sticker` | `stickerId` ≤ 64 — non-intimate stickers only (friend-mode `ContentPolicy`) | `m` |
| `poke` | — | `m` |
| `emote` | `emote` = an action token (§4); the sender's pet plays it in everyone's room. Not listed in the record | `0` |
| `gather` | `until` = ts + 30 min (开黑集合). Receivers open the room (only the pill / tray badge during 勿扰 / 专注 / a fullscreen app; Windows asks `SHQueryUserNotificationState`) | `m` |
| `gatherReply` | `of` = the gather message key, `answer` = `in` \| `later` \| `out` | `0` |
| `join` / `leave` | — (system lines) | `0` |
| `rename` | `name` (the new name) | `0` |
| `recode` | — (the old group is about to close) | `0` |

Unknown kinds and unknown fields are kept and ignored (pair rule, upgrade-compat §2). Undecryptable envelopes are
dropped and counted, never shown. Read cursors only move forward.

**Sends that fail** (client-side, no wire change): the sender's record shows its own message at once; if every try
fails it stays there marked 「没发出去 · 重发」 (kept across restarts: Mac `groups/<routingId>/unsent.json` next to
`history.jsonl`; web / Windows localStorage `lulupet.groupState.outbox`). The server's echo of that key clears the
mark (a timeout that went through after all). **重发 sends a new message** (new `ts`, new key) and drops the old
line: re-PUTting the old key would be missed by every receiver whose stream cursor (`startAt`) has passed its `ts`.

## 7. Limits

| | relay (per group) | why |
|---|---|---|
| members | 8 (slots) | product decision; also bounds fan-out |
| streams | 48 concurrent | 8 members × 3 devices × 2 streams |
| requests | 1,800 / min, burst 600 | |
| writes | 1,200 / min, burst 400 | 8 members dragging at 2 Hz = 960 / min |
| presence writes per member | 240 / min, burst 60 | 2 Hz positions + heartbeats + slack |
| messages | 120 / min, burst 60; 40,000 stored | |
| sizes | message 6,144 B, member 4,096 B, presence (incl. room) 8,192 B, meta 2,048 B, read 1,024 B, any body 64 KiB, group 20 MiB | |
| retention | messages older than **1 year** are deleted (no read-cursor condition: with up to 8 readers, some of whom left, it would never apply); a group nobody wrote to for 180 days is deleted | |

Pairs keep their limits unchanged (20 streams, 60 messages / min, …). On self-hosted Firebase there are no rate
limits or server housekeeping, so **the clients clean**: a member's device (Mac; web / Windows: the tab holding the
lock) deletes messages older than a year about a minute after the group starts, at most once a day per device —
`GET messages.json?orderBy="ts"&endAt=<now − 365 d>&limitToFirst=200`, then one `PATCH messages.json` with those keys
set to `null`, up to 5 rounds. Only the outer `ts` is read; nothing is opened. The documented `groups` rules allow it
(deletes skip `.validate`; a closed group refuses it, and is not cleaned). Never on the relay (it does it itself).
Streams then carry the deletions as `null` children (`patch` at `/`, or `put` null at `/<key>`): clients skip them —
they are not undecryptable envelopes and are not counted as dropped.

## 8. What servers can see

| visible to the relay / the Firebase owner | not visible (sealed) |
|---|---|
| the routing id, IP addresses and times of requests | the code and the key |
| which slots are taken, claim keys `k`, when a member record changed (`at`) | nicknames, characters, colours, outfits, app versions |
| per member: `lastSeen`, short device ids, when positions change (frequency of room writes) | positions, facing, actions, presence (dnd, focus, outfit, `roomOpen`, `activeAt`) |
| per message: sender slot, `ts`, key, padded size, push hint `p` | kind, text, sticker, emote, **recipient `to`**, gather answers |
| read cursors (`ts`), `meta/closed`, when the name changed | the group name |

## 9. Compatibility (additive only)

- New top-level path `/groups/`. No existing client requests it; pair paths, rules, limits and formats are
  unchanged (the relay's pair tests, the clients' 55 relay tests, `SelfHostedWire.golden` and the web self-hosted
  wire tests are untouched and pass).
- Old relays answer 404 for `/groups/…` → a new client says the relay does not support groups yet.
- Old apps cannot paste a `G1-` code: it is 30 characters with `1` and `-` (same argument as `R1-`,
  design/hosted/DESIGN.md §1.1). An `R1-` parser rejects `G1`, and the `G1` parser rejects `R1` (vectors).
- On self-hosted Firebase the owner adds the `groups` rules block next to `pairs`; the `pairs` block is unchanged.
  Without the block, Firebase refuses `/groups/…` (the root is locked) and the client says so.
- ETag support on the relay is generic but only acts when a client sends `X-Firebase-ETag` / `if-match`, which no
  released client does. The relay's CORS now also allows those two request headers and exposes `ETag`.
- `fake_firebase.py`: streams below `/groups/` also deliver nested changes and deletions (as Firebase does);
  streams elsewhere behave exactly as before.
- Clients keep group config and history separate from pair config (`groupConfig` / `lulupet.group`, own history
  files) so a downgrade cannot drop them (upgrade-compat §24).

## 10. Open questions

1. Browsers on self-hosted Firebase: `if-match` is a non-simple header, so the PUT needs a CORS preflight that
   Firebase must allow. Not verified against a real database; if it fails, web clients claim with a plain PUT and
   rely on the claim-key rule (403 = taken). Check once on a real project.
2. Stale slots: a member who never comes back keeps a slot forever; with 8 slots a group can fill up with ghosts.
   Candidate (not in v1): any member may free a slot whose presence and member record are older than 90 days, with
   `if-match` on the record's ETag.
3. Presence write cost on the relay: positions are written straight to SQLite like heartbeats; if bills show it,
   keep positions in Durable Object memory and persist only the latest per member every few minutes.
