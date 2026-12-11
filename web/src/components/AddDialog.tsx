import { useEffect, useRef, useState } from 'react';
import { filmId } from '../lib/ranking';
import { compact, IMG, tmdb } from '../lib/tmdb';
import type { Kind, TmdbItem } from '../lib/types';
import { useStore } from '../lib/useStore';
import { Poster } from './Poster';

const cache = new Map<string, TmdbItem[]>(); // search text -> results, this visit only
async function search(q: string): Promise<TmdbItem[]> {
  const key = q.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const j = await tmdb('search/multi', { query: q, include_adult: 'false' }, true);
  const r = (j.results || [])
    .filter((x: { media_type: string }) => x.media_type === 'movie' || x.media_type === 'tv')
    .map((x: unknown) => compact(x))
    .filter((c: TmdbItem) => c.t)
    .slice(0, 12);
  cache.set(key, r);
  return r;
}

const HINT = 'Type a title. Press Enter to add the top result.';

export function AddDialog({ close, opened }: { close: () => void; opened: (id: string) => void }) {
  const s = useStore();
  const [q, setQ] = useState('');
  const [res, setRes] = useState<TmdbItem[]>([]);
  const [shownFor, setShownFor] = useState('');
  const [msg, setMsg] = useState(HINT);
  const [manual, setManual] = useState(false);
  const seq = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const inp = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inp.current?.focus();
    return () => clearTimeout(timer.current);
  }, []);

  const run = async (text: string): Promise<TmdbItem[] | null> => {
    const my = ++seq.current;
    setMsg('Searching TMDB…');
    try {
      const r = await search(text);
      if (my !== seq.current) return null;
      setRes(r);
      setShownFor(text);
      setMsg(r.length ? '' : `Nothing found for “${text}”. Try another spelling, or add it manually below.`);
      return r;
    } catch {
      if (my !== seq.current) return null;
      setRes([]);
      setShownFor('');
      setMsg(navigator.onLine === false
        ? "You're offline, so search isn't available right now. You can still add the title manually below."
        : "Couldn't reach TMDB just now. Try again in a moment, or add the title manually below.");
      return null;
    }
  };

  return (
    <div className="modal" id="adder" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="aTitle">
        <button className="x" aria-label="Close" onClick={close}>✕</button>
        <h2 id="aTitle">Add a film or show</h2>
        <label className="srch">Search films and TV
          <input
            id="aQ" ref={inp} type="search" placeholder="Title, e.g. Sholay or Panchayat" autoComplete="off" enterKeyHint="go" value={q}
            onChange={(e) => {
              const v = e.target.value;
              setQ(v);
              clearTimeout(timer.current);
              const t = v.trim();
              if (!t) {
                seq.current++;
                setRes([]);
                setShownFor('');
                setMsg(HINT);
                return;
              }
              timer.current = setTimeout(() => void run(t), 350);
            }}
            onKeyDown={async (e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              clearTimeout(timer.current);
              const t = q.trim();
              if (!t) return;
              const r = shownFor === t ? res : await run(t);
              if (r && r.length) s.seenOrAdd(r[0], false);
            }}
          />
        </label>
        {msg && <p className="dim amsg" id="aMsg" aria-live="polite">{msg}</p>}
        <div className="results" id="aRes">
          {res.map((h, i) => {
            const on = s.listMatch(h);
            const seen = on && s.isSeen(on.id);
            return (
              <div className="res" key={h.k + h.tm + '-' + i}>
                <div><Poster f={{ id: filmId(h.t, h.y, h.k), t: h.t, y: h.y, k: h.k }} size="sm" own={h.pp ? IMG + 'w154' + h.pp : null} /></div>
                <div><b>{h.t}</b><span className="dim">{[h.y, h.k === 'tv' ? 'TV series' : 'Film'].filter(Boolean).join(' · ')}</span></div>
                <div className="ra">
                  {seen ? <span className="on">✓ Seen</span> : on ? (
                    <><span className="on">On your list</span><button className="btn addb" onClick={() => s.seenOrAdd(h, true)}>Seen it</button></>
                  ) : (
                    <>
                      <button className="btn addb" data-seen={i} aria-label={`Seen ${h.t}`} onClick={() => s.seenOrAdd(h, true)}>Seen it</button>
                      <button className="btn addb" data-add={i} aria-label={`Add ${h.t}`} onClick={() => s.seenOrAdd(h, false)}>Add</button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <p className="note"><button className="lnk" id="aManual" type="button" onClick={() => setManual(true)}>Can't find it? Add manually</button></p>
        {manual && <ManualForm initial={q.trim()} done={(id) => { close(); opened(id); }} />}
      </div>
    </div>
  );
}

function ManualForm({ initial, done }: { initial: string; done: (id: string) => void }) {
  const s = useStore();
  const [t, setT] = useState(initial);
  const [d, setD] = useState('');
  const [y, setY] = useState('');
  const [k, setK] = useState<Kind>('movie');
  return (
    <form className="form" id="addForm" style={{ marginTop: 14 }} onSubmit={(e) => {
      e.preventDefault();
      const title = t.trim();
      if (!title) return;
      const id = s.addManual(title, parseInt(y, 10) || null, d.trim(), k);
      if (id) done(id);
    }}>
      <label className="full">Title<input id="aT" required maxLength={120} value={t} autoFocus onChange={(e) => setT(e.target.value)} /></label>
      <label>Director<input id="aD" maxLength={80} value={d} onChange={(e) => setD(e.target.value)} /></label>
      <label>Type<select id="aK" value={k} onChange={(e) => setK(e.target.value as Kind)}><option value="movie">Film</option><option value="tv">TV series</option></select></label>
      <label>Year<input id="aY" type="number" min={1888} max={2035} inputMode="numeric" value={y} onChange={(e) => setY(e.target.value)} /></label>
      <div className="full"><button className="btn pri" type="submit">Add to my films</button></div>
    </form>
  );
}
