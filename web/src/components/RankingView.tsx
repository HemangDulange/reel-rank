import { useEffect, useRef, useState } from 'react';
import { duelLeft, duelMid, kindOf, kindWord, stars } from '../lib/ranking';
import { store } from '../lib/store';
import { useStore } from '../lib/useStore';
import { Poster, preloadImgs } from './Poster';
import { QuickStars } from './Stars';

export function RankingView({ open }: { open: (id: string) => void }) {
  const s = useStore();
  return (
    <section className="view" id="v-ranking">
      <div className="rankgrid">
        <div>
          <h2>Your ranking</h2>
          {s.hasTv() && (
            <div className="seg" role="group" aria-label="Which ranking" style={{ marginTop: 10 }}>
              <button aria-pressed={s.rkKind === 'movie'} onClick={() => s.setRkKind('movie')}>Films</button>
              <button aria-pressed={s.rkKind === 'tv'} onClick={() => s.setRkKind('tv')}>TV shows</button>
            </div>
          )}
          <p className="dim">Drag the handle to reorder, or use the arrows. Click a title to rate it or write a note.</p>
          <RankList open={open} />
        </div>
        <aside className="duel" id="duel" aria-live="polite">
          <DuelPanel />
        </aside>
      </div>
    </section>
  );
}

function RankList({ open }: { open: (id: string) => void }) {
  const s = useStore();
  const kind = s.hasTv() ? s.rkKind : 'movie';
  const ids = s.kindIds(kind);
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const dragId = useRef<string | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const shown = dragOrder || ids;
  if (!ids.length) return <ol className="list" id="list"><li className="empty">No {kindWord(kind, 2)} ranked yet. Answer the picks and your list builds itself here.</li></ol>;

  const onMove = (e: React.PointerEvent) => {
    if (!dragId.current || !listRef.current || !dragOrder) return;
    const items = [...listRef.current.children] as HTMLElement[];
    const others = dragOrder.filter((x) => x !== dragId.current);
    let at = others.length;
    let j = 0;
    for (const el of items) {
      if (el.dataset.id === dragId.current) continue;
      const r = el.getBoundingClientRect();
      if (e.clientY < r.top + r.height / 2) {
        at = j;
        break;
      }
      j++;
    }
    const next = [...others.slice(0, at), dragId.current, ...others.slice(at)];
    if (next.join() !== dragOrder.join()) setDragOrder(next);
    if (e.clientY < 40) scrollBy(0, -12);
    else if (e.clientY > innerHeight - 40) scrollBy(0, 12);
  };
  const end = () => {
    if (!dragId.current) return;
    const order = dragOrder;
    dragId.current = null;
    setDragOrder(null);
    if (order) s.reorder(kind, order);
  };
  return (
    <ol className="list" id="list" ref={listRef} onPointerMove={onMove} onPointerUp={end} onPointerCancel={end}>
      {shown.map((id, i) => {
        const f = s.byId(id)!;
        const m = s.meta(id);
        return (
          <li key={id} className={'item' + (dragId.current === id ? ' drag' : '')} data-id={id}>
            <button
              className="grip" aria-label={`Drag to reorder ${f.t}`}
              onPointerDown={(e) => {
                dragId.current = id;
                setDragOrder(ids);
                listRef.current?.setPointerCapture(e.pointerId);
                e.preventDefault();
              }}
            >⠿</button>
            <span className="num">{i + 1}</span>
            <div className="mini"><Poster f={f} size="sm" /></div>
            <div className="ttl" data-open={id} onClick={() => open(id)}>
              <b>{f.t}</b>
              <span>
                {f.y || ''}
                {m.r ? <> · <span className="stars">{stars(m.r)}</span></> : null}
                {m.l ? <> · <span className="heart">♥</span></> : null}
              </span>
            </div>
            <div className="ia">
              <button className="ib" aria-label="Move up" disabled={!i} onClick={() => s.move(id, -1)}>▲</button>
              <button className="ib" aria-label="Move down" disabled={i >= ids.length - 1} onClick={() => s.move(id, 1)}>▼</button>
              <button className="ib" aria-label={`Take ${f.t} out of the ranking`} onClick={() => s.unrank(id)}>✕</button>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function DuelPanel() {
  const s = useStore();
  const d = s.ensureDuel();
  const [ready, setReady] = useState<string | null>(null);
  const c = d ? s.byId(d.cand) : undefined;
  const o = d && d.pool.length && d.lo < d.hi && d.seen ? s.byId(d.pool[duelMid(d)]) : undefined;
  const key = c && o ? c.id + '|' + o.id : '';
  const want = c && o ? [s.posterSrc(c.id), s.posterSrc(o.id)].filter((x): x is string => !!x && !store.imgDone.has(x)) : [];
  useEffect(() => {
    if (!key || !want.length) return;
    let live = true;
    void preloadImgs(want).then(() => live && setReady(key));
    return () => {
      live = false;
    };
  }, [key, want.join()]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!d || !c) return <><h2>All ranked</h2><p className="q">Everything on your list has a place. Tap “Seen it” on more titles in Discover.</p></>;
  const k = kindOf(c);
  const any = s.kindIds(k).length;
  const r = s.meta(c.id).r || 0;
  if (!d.seen || !d.pool.length) {
    const head = !any ? `Start your ${k === 'tv' ? 'TV' : 'film'} ranking` : d.seen ? 'Ready to place' : 'Have you seen it?';
    const sub = !any
      ? `Pick a ${kindWord(k, 1)} you have seen. Every ${kindWord(k, 1)} after it gets placed by a few quick this-or-that picks.`
      : d.seen
        ? `It's your first ${stars(r)} ${kindWord(k, 1)}, so its stars decide where it goes.`
        : `Rate it first and it's only compared with ${kindWord(k, 2)} you gave the same stars.`;
    const placing = d.seen && any;
    return (
      <>
        <h2>{head}</h2>
        <p className="q">{sub}</p>
        <div className="solo">
          <Poster f={c} />
          <div>
            <b>{c.t}</b>
            <p className="dim">{c.y || ''}{k === 'tv' ? ' · TV' : ''}{c.d ? ' · ' + c.d : ''}</p>
            {!placing && (
              <>
                <p className="dim" style={{ marginTop: 8 }}>{r ? 'Your stars' : 'Seen it? Rate it'}</p>
                <QuickStars r={r} onRate={(v) => s.duelRate(v)} label="Rate it" />
              </>
            )}
            <div className="row2">
              <button className="btn pri" id="dSeen" onClick={() => s.duelSeen()}>{placing ? 'Place it' : 'Seen it, rank it'}</button>
              {!placing && <button className="btn" id="dNot" onClick={() => s.duelSkip()}>Not seen</button>}
            </div>
          </div>
        </div>
      </>
    );
  }
  if (!o) return null;
  if (want.length && ready !== key) return <><h2>Which do you like more?</h2><p className="q">Getting the posters ready…</p></>;
  const left = duelLeft(d);
  const total = d.steps + left;
  return (
    <>
      <h2>Which do you like more?</h2>
      <p className="q">Pick one. About {left} more {left === 1 ? 'pick' : 'picks'} to place {c.t}{r ? ` among your ${stars(r)} ${kindWord(k, 2)}` : ''}.</p>
      <div className="pair">
        <button className="pick" id="pA" onClick={() => s.duelPick(true)}>
          <Poster f={c} />
          <div className="cap">{c.t}<span>{c.y || ''} · new</span></div>
        </button>
        <button className="pick" id="pB" onClick={() => s.duelPick(false)}>
          <Poster f={o} />
          <div className="cap">{o.t}<span>{o.y || ''} · now #{s.rankNo(o.id) + 1}</span></div>
        </button>
      </div>
      <div className="prog"><i style={{ width: Math.round((d.steps / Math.max(1, total)) * 100) + '%' }} /></div>
      <div className="row2"><button className="btn" id="pSkip" onClick={() => s.duelSkip()}>Skip this one</button></div>
    </>
  );
}
