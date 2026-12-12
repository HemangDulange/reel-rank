import { describe, expect, it } from 'vitest';
import { buildIndex, deriveDuels } from './ranking';
import { Repository } from './storage/repository';
import { Syncer } from './sync';
import type { Change, RankState } from './types';
import { emptyState } from './types';

let n = 0;
const open = () => Repository.open(`sync-${Date.now()}-${n++}`);

/** A tiny in-memory version of the backend's /api/sync, with the same last-write-wins rule. */
function fakeServer() {
  const recs = new Map<string, Change & { client_id: string; seq: number }>();
  const duels = new Set<string>();
  let seq = 0;
  const calls: { changes: Change[] }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    if (String(url).endsWith('/api/titles')) return new Response('{"upserted":0}', { status: 200 });
    const body = JSON.parse(String(init!.body));
    calls.push(body);
    for (const c of body.changes as Change[]) {
      const k = c.entity + ':' + c.key;
      if (c.entity === 'duel') {
        if (duels.has(c.key)) continue;
        duels.add(c.key);
      } else {
        const cur = recs.get(k);
        if (cur && !(c.updated_at > cur.updated_at || (c.updated_at === cur.updated_at && body.client_id > cur.client_id))) continue;
      }
      recs.set(k, { ...c, client_id: body.client_id, seq: ++seq });
    }
    const changes = [...recs.values()].filter((r) => r.seq > body.since && r.client_id !== body.client_id).sort((a, b) => a.seq - b.seq);
    return new Response(JSON.stringify({ accepted: 0, stale: 0, changes, cursor: seq }), { status: 200 });
  }) as typeof fetch;
  return { f, recs, duels, calls };
}

async function device(server: ReturnType<typeof fakeServer>) {
  const repo = await open();
  let reloads = 0;
  const s = new Syncer(repo, { onRemote: async () => void reloads++, onStatus: () => {}, titles: () => [] }, server.f);
  await s.init();
  return { repo, s, reloads: () => reloads };
}

const st = (patch: Partial<RankState>): RankState => ({ ...emptyState(), ...patch });

describe('outbox and stamps', () => {
  it('queues nothing until linked, then one change per record (newest wins)', async () => {
    const r = await open();
    await r.saveState(emptyState(), st({ m: { a: { r: 4 } } }));
    expect(await r.outbox()).toEqual([]);
    r.linked = true;
    await r.saveState(st({ m: { a: { r: 4 } } }), st({ m: { a: { r: 6 } } }));
    await r.saveState(st({ m: { a: { r: 6 } } }), st({ m: { a: { r: 8 } }, order: ['a'] }));
    const out = await r.outbox();
    expect(out.map((c) => [c.entity, c.key, c.value])).toEqual([['kv', 'order', ['a']], ['meta', 'a', { r: 8 }]]);
    await r.saveState(st({ m: { a: { r: 8 } }, order: ['a'] }), st({ order: ['a'] }));
    expect((await r.outbox()).find((c) => c.key === 'a')).toMatchObject({ deleted: true, value: null });
  });

  it('ack keeps records that changed again while a sync was in flight', async () => {
    const r = await open();
    r.linked = true;
    await r.saveState(emptyState(), st({ m: { a: { r: 4 } } }));
    const sent = await r.outbox();
    await new Promise((res) => setTimeout(res, 3));
    await r.saveState(st({ m: { a: { r: 4 } } }), st({ m: { a: { r: 10 } } }));
    await r.ackOutbox(sent);
    expect((await r.outbox()).map((c) => c.value)).toEqual([{ r: 10 }]);
  });

  it('applies remote records with last-write-wins', async () => {
    const r = await open();
    r.clientId = 'm';
    await r.saveState(emptyState(), st({ m: { a: { r: 4 } } })); // local stamp ≈ now
    const now = Date.now();
    const changed = await r.applyRemote([
      { entity: 'meta', key: 'a', value: { r: 2 }, deleted: false, updated_at: now - 100000, client_id: 'z' }, // older: ignored
      { entity: 'meta', key: 'b', value: { l: true }, deleted: false, updated_at: 5, client_id: 'z' },
      { entity: 'kv', key: 'order', value: ['b'], deleted: false, updated_at: 5, client_id: 'z' },
      { entity: 'duel', key: 'd1', value: { id: 'd1', w: 'a', l: 'b', at: 1 }, deleted: false, updated_at: 1, client_id: 'z' },
    ]);
    expect(changed).toBe(3);
    const s = await r.load();
    expect(s.state.m).toEqual({ a: { r: 4 }, b: { l: true } });
    expect(s.state.order).toEqual(['b']);
    expect((await r.duels()).map((d) => d.id)).toEqual(['d1']);
    expect(await r.applyRemote([{ entity: 'meta', key: 'b', value: null, deleted: true, updated_at: 6, client_id: 'z' }])).toBe(1);
    expect((await r.load()).state.m.b).toBeUndefined();
  });
});

describe('derived duels', () => {
  it('pairs each title with those 1, 2, 4, … places below it, per kind, deterministically', () => {
    const s = st({ order: ['a', 'b', 'c', 'd', 'e', 's1', 's2'], custom: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, t: id, y: 2000, d: '' })).concat([{ id: 's1', t: 's1', y: 2000, d: '', k: 'tv' } as never, { id: 's2', t: 's2', y: 2000, d: '', k: 'tv' } as never]) });
    const ds = deriveDuels(s, buildIndex(s, []), 7);
    const pairs = ds.map((d) => d.w + '>' + d.l);
    expect(pairs).toEqual(['a>b', 'a>c', 'a>e', 'b>c', 'b>d', 'c>d', 'c>e', 'd>e', 's1>s2']);
    expect(ds.every((d) => d.derived && d.at === 7 && d.id === `derived:${d.w}>${d.l}`)).toBe(true);
  });
});

describe('Syncer', () => {
  it('two offline devices converge after syncing', async () => {
    const server = fakeServer();
    const phone = await device(server);
    const laptop = await device(server);
    await phone.repo.saveState(emptyState(), st({ m: { a: { r: 4 } } }));
    await phone.s.link({ id: 'hemang', name: 'Hemang' });
    await laptop.s.link({ id: 'hemang', name: 'Hemang' });
    expect((await laptop.repo.load()).state.m).toEqual({ a: { r: 4 } });
    expect(laptop.reloads()).toBe(1);
    // both edit while "offline", laptop later
    await phone.repo.saveState(st({ m: { a: { r: 4 } } }), st({ m: { a: { r: 6 }, b: { w: true } } }));
    await new Promise((res) => setTimeout(res, 3));
    await laptop.repo.saveState(st({ m: { a: { r: 4 } } }), st({ m: { a: { r: 10 } } }));
    await phone.repo.addDuels([{ id: 'd1', w: 'a', l: 'b', at: 1 }]);
    await phone.s.syncNow();
    await laptop.s.syncNow();
    await phone.s.syncNow();
    const P = (await phone.repo.load()).state.m;
    const L = (await laptop.repo.load()).state.m;
    expect(P).toEqual(L);
    expect(P).toEqual({ a: { r: 10 }, b: { w: true } });
    expect((await laptop.repo.duels()).map((d) => d.id)).toEqual(['d1']);
    expect(await phone.repo.outbox()).toEqual([]);
    expect(phone.s.status.state).toBe('synced');
  });

  it('works offline: failures keep the outbox and report the state', async () => {
    const repo = await open();
    let up = false;
    const server = fakeServer();
    const s = new Syncer(repo, { onRemote: async () => {}, onStatus: () => {}, titles: () => [] }, ((...a: Parameters<typeof fetch>) => (up ? server.f(...a) : Promise.reject(new TypeError('Failed to fetch')))) as typeof fetch);
    await s.init();
    await s.link({ id: 'p', name: 'P' });
    expect(s.status.state).toBe('error');
    await repo.saveState(emptyState(), st({ m: { x: { l: true } } }));
    expect((await repo.outbox()).length).toBeGreaterThan(0);
    up = true;
    expect(await s.syncNow()).toBe(true);
    expect(await repo.outbox()).toEqual([]);
    expect(server.recs.get('meta:x')?.value).toEqual({ l: true });
  });
});
