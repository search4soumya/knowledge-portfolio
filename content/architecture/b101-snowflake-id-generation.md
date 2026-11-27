---
id: B101
title: Snowflake ID Generation
tier: basic
category: Key generation
publishOrder: 101
slug: b101-snowflake-id-generation
status: published
---

A distributed write path cannot wait on one database sequence. Shards, regions, and stateless app servers all need to mint an identity before the row exists. Auto-increment integers fail that test: they are unique only inside one allocator. Random UUID v4 passes uniqueness and fails almost everything else you wanted from a primary key — sort order, locality, and a number you can store in a `BIGINT`.

A snowflake id is a 64-bit integer assembled from time, a worker identity, and a per-tick sequence. Each generator produces ids without talking to the others. The high bits are a timestamp, so the values are roughly time-ordered, pack well into a B-tree, and still fit in a signed 64-bit column.

The decision on a design review is whether you need client-side, many-writer unique ids that remain sequential enough for the storage engine. If you do, a snowflake (or a close cousin such as UUID v7) is the usual answer. If you have one writer and one database, keep the sequence.

## Concept

A snowflake is not a hash and it is not a random number. It is a packed record. Twitter published the layout in 2010, and most later schemes keep the same three fields with different bit widths.

### The 64-bit layout

The original Twitter layout, still the one people mean by default:

| Bits | Field | Role |
| --- | --- | --- |
| 1 | Sign | Kept `0` so the value is a positive signed `long` / `BIGINT` |
| 41 | Timestamp | Milliseconds since a custom epoch |
| 5 + 5 | Datacenter + worker | 1024 distinct generators |
| 12 | Sequence | Up to 4096 ids per millisecond on that worker |

41 bits of milliseconds is about 69 years from the epoch you choose. Twitter's epoch was 2010-11-04. Pick your own and **write it down**. Two services that disagree on the epoch will decode each other's ids as nonsense timestamps and, if they ever share a keyspace, will collide.

The unused sign bit is not decorative. Use it and Java, PostgreSQL `BIGINT`, and every signed comparison will treat half your ids as negative. Sorting breaks. "Greater than the last id I saw" breaks. Keep it zero.

Worker identity must be unique among live generators. A static integer in config is fine for a handful of boxes. A 5-bit datacenter plus 5-bit process id is the Twitter split. Hashing a hostname is a collision waiting for the second pod that hashed the same way. If generators come and go, assign worker ids from a small lease (ZooKeeper, etcd, or a SQL row with a TTL), not from hope.

The sequence is a counter that resets when the millisecond changes. Same millisecond, increment. Counter exhausted, wait for the next millisecond. That wait is the capacity limit: 4096 ids/ms/worker in the default layout, or about 4 million ids per second per worker. You will not hit it on an OLTP box. You can hit it on a bursty ingest worker if you shrank the sequence field.

### How a generator actually runs

On each call:

1. Read the wall clock, subtract the epoch, and confirm it fits in 41 bits.
2. If the clock moved forward, reset the sequence to 0.
3. If the clock is in the same millisecond, increment the sequence. If the sequence overflows, spin or sleep until the next millisecond.
4. If the clock went **backward**, do not emit. Waiting until the clock catches the last issued timestamp is the conservative choice. Returning an error is acceptable. Inventing a future timestamp or reusing a past (time, sequence) pair is how you mint a duplicate.

Generation is local: a few bit shifts, no network. That is the point. The coordination you paid for already happened when the worker id was assigned.

Because the timestamp sits in the high bits, ids issued later are numerically larger, with a caveat: two workers in the same millisecond interleave by worker id, and a clock that jumped forward will leave a gap. Gaps are normal. Uniqueness is the invariant, not density.

You can decode an id: shift out the timestamp, add the epoch, and you have an approximate created-at. Support tools love this. So do attackers who want to know when an object was born. Treat that as public metadata, not a secret.

### Cousins, not copies

Instagram's early scheme used 41 bits of time, 13 bits of logical shard, and 10 bits of autoincrement per shard. The shard bits made the id a routing key as well as an identity. Discord uses a Twitter-like snowflake and exposes it in the public API; message ids *are* timestamps. Sonyflake widens the time field by counting 10 ms ticks and shrinks the sequence. UUID v7 and ULID put a Unix timestamp in the high bits of a 128-bit value. Same idea, wider, and easier in languages that already pass UUIDs around.

Pick one layout for a keyspace and do not mix them. A 64-bit snowflake and a UUID v7 are not interchangeable in a `BIGINT` column.

Store the value as a 64-bit integer. Do not store it as a decimal string in the database. Do serialize it as a **string** in JSON that a browser will parse, because JavaScript's `Number` only has 53 bits of integer precision. That last sentence has broken more APIs than the bit layout has.

## Trade-offs

| Approach | When it wins | Cost / risk |
| --- | --- | --- |
| Database sequence / identity | Single-writer OLTP, short ids, simple joins | Central allocator, hot tail on the index, enumerable public ids |
| UUID v4 | Disconnect-tolerant clients, no clock or worker registry | 16 bytes, random inserts scatter the B-tree, not sortable |
| UUID v7 / ULID | Time-ordered ids where the ecosystem already speaks UUID | Wider indexes than a snowflake; still 128 bits on the wire |
| Snowflake (64-bit) | Many writers, `BIGINT` primary keys, sortable ids, decodable time | Worker-id uniqueness, clock discipline, JSON number precision |
| Central ticket service | You need a single monotonic sequence across the fleet | Availability of that service becomes availability of writes |

The default I want for a new multi-instance service with a relational primary key is a snowflake or UUID v7, generated in the application, unique-constrained in the database. I want a sequence when there is one database and one writer and I do not care that `/orders/1842` leaks volume. I want raw UUID v4 only when the id will never be a clustered index and never be sorted.

## Diagram

```mermaid
flowchart TB
  Call[Next id request] --> Clock[Read wall clock]
  Clock --> Cmp{Compared to last tick}
  Cmp -->|Forward| Reset[Reset sequence]
  Cmp -->|Same ms| Inc[Increment sequence]
  Cmp -->|Backward| Halt[Wait or refuse]
  Inc --> Full{Sequence full?}
  Full -->|Yes| Wait[Wait for next ms]
  Full -->|No| Pack
  Reset --> Pack[Pack time worker sequence]
  Wait --> Clock
  Halt --> Clock
  Pack --> Id["64-bit snowflake"]
  Worker[Unique worker id] --> Pack
  Epoch[Documented epoch] --> Pack
```

## Failure modes

### Clock moved backward

**Detection.** NTP steps the clock, a VM pauses, or a container starts with a stale clock. The generator sees `now < lastTimestamp`. If it emits anyway with a reused (time, sequence) pair, two rows share an id. Unique-index violations appear under insert load after a time sync. Ids suddenly sort "before" ids you already issued.

**Mitigation.** Remember the last issued timestamp and sequence in process memory. On a backward jump, wait until `now` catches up, or fail the call and page. Do not lower the timestamp. Pin NTP to slew, not step, on generator hosts. On the JVM, prefer a monotonic source for the *wait*, but the bits you pack still have to be wall-clock milliseconds against the epoch — document that a long pause can stall id generation, which is better than duplicates.

### Two workers, one worker id

**Detection.** Duplicate primary keys from two pods. It shows up after an autoscaling event, a bad hostname hash, or a copied VM image that baked in `WORKER_ID=7`. The unique index is the detector. By then some writes already succeeded on one of the two.

**Mitigation.** Treat worker id as a lease, not a constant you copied from a wiki. At process start, claim an id in a small table or coordination service with a heartbeat. Refuse to serve traffic until the claim succeeds. Do not derive the id from a non-unique attribute (image name, role, availability zone). If you hard-code ids, the set must be part of the deployment, and two replicas of the same service must not share a line in that set.

### JavaScript ate the id

**Detection.** Ids ending in `000`, off-by-a-few values in the browser, or "the id in the URL is not the id in the database." JSON `{"id": 1398123456789012345}` cannot be represented exactly in IEEE-754 doubles. The client rounds. Lookups 404. Audits disagree.

**Mitigation.** Emit snowflakes as JSON strings. Parse them as strings or as 64-bit integers on the server. Never coerce through `Number` in JavaScript. The same trap exists in any language that defaults JSON numbers to floats. This is an API contract, not a frontend quirk. Twitter learned it in public with tweet ids; Discord's API docs tell you to treat snowflakes as strings. Follow that.

### Mixed epochs or mixed layouts in one keyspace

**Detection.** A decoded timestamp is in 1970 or in 2080. Joins across services disagree. A migration "from UUID to snowflake" writes both shapes into one column and uniqueness still "looks fine" until a collision or a sort bug appears.

**Mitigation.** The epoch, the bit widths, and the unit (ms vs 10 ms) are a contract. Put them in one library. Do not let each team pick a Unix epoch and 42 bits "because it is close enough." If you must change the layout, change the column or add a version nibble you will regret — better to introduce a new id space than to overload the old one.

## Real-world example

Twitter built Snowflake because tweet ids had to be unique across many datacenters without a global auto-increment, and they wanted ids that roughly increased with time so "new tweets" could be scanned by id. The 64-bit pack, the custom epoch, and the datacenter/worker split were the design. The interesting operational part was clock discipline and worker registration, not the bit shifts.

Discord still ships snowflakes as the public identity of almost every object: messages, users, channels. Because the timestamp is in the id, `message_id` *is* a created-at. Pagination by id is pagination by time. That is a gift for APIs and a leak of timing. Their docs insist the value is a string in JSON. If you copy the layout and forget the string rule, you copy the outage Twitter already had.

Instagram's variant is the other lesson: they stuffed a shard id into the snowflake so the id told you which database to query. That couples identity to placement. It is fast until you reshard and every id still names the old shard. Use that trick only when you are willing to treat those bits as a routing hint that may need a secondary lookup later, not as an eternal location.

If you are starting now and your stack already passes UUIDs everywhere, UUID v7 gives you the same time-ordered insert behavior without a worker registry. If you want a `BIGINT` and millions of ids per second from many processes, a snowflake is still the smaller, faster tool. Either way, generate the id in the application so the row, the cache key, and the outbox event all share it before the insert returns.

## What to remember

- A snowflake is a 64-bit, time-ordered id: timestamp, unique worker, sequence. It is not a random UUID.
- Keep the sign bit zero, document the epoch, and store the value as `BIGINT`.
- Worker ids must be unique among live generators. Clocks that step backward must stall or fail, not reuse a pair.
- Put snowflakes in JSON as strings. JavaScript `Number` cannot hold them.
- Prefer a snowflake or UUID v7 when many writers need a primary key. Prefer a database sequence when you have one writer and do not need to mint ids off-box.
