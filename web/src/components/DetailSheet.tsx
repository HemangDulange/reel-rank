import { useEffect, useRef, useState } from 'react';
import { kindOf, starText } from '../lib/ranking';
import { compact, IMG, tmdb } from '../lib/tmdb';
import type { Title, TmdbItem } from '../lib/types';
import { useStore } from '../lib/useStore';
import { DeepDive } from './DeepDive';
import { Poster } from './Poster';
import { RateControl } from './Stars';

export const subLine = (f: Title): string =>
  [f.y, kindOf(f) === 'tv' ? 'TV series' : '', f.d ? (kindOf(f) === 'tv' ? 'created by ' : 'directed by ') + f.d : ''].filter(Boolean).join(' · ');

const picks = new Map<string, TmdbItem[] | null>(); // search results per title, this visit only

export function DetailSheet({ id, close, rankIt }: { id: string; close: () => void; rankIt: (id: string) => void }) {
  const s = useStore();
  const f = s.byId(id);
  const [picker, setPicker] = useState(false);
  const [tab, setTab] = useState<'details' | 'deep'>('details');
  const [note, setNote] = useState(f ? s.meta(id).n || '' : '');
  const noteTimer = useRef<ReturnType<typeof setTimeout>>();
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), [id]);
  useEffect(() => {
    if (f) s.fillDirector(id);
  }, [id, s.posters[id]?.tm]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  if (!f) return null;
  const m = s.meta(id);
  const i = s.rankOf(id);
  const e = s.posters[id] || {};
  const seen = s.isSeen(id);
  return (
    <div className="modal" id="detail" onClick={(ev) => ev.target === ev.currentTarget && close()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="dTitle" id="dSheet">
        <button className="x" ref={closeRef} aria-label="Close" onClick={close}>✕</button>
        {kindOf(f) === 'tv' && (
          <div className="seg dtabs" role="tablist" aria-label="Show views">
            <button role="tab" id="tabDetails" aria-selected={tab === 'details'} aria-pressed={tab === 'details'} onClick={() => setTab('details')}>Details</button>
            <button role="tab" id="tabDeep" aria-selected={tab === 'deep'} aria-pressed={tab === 'deep'} onClick={() => setTab('deep')}>Deep dive</button>
          </div>
        )}
        {tab === 'deep' && kindOf(f) === 'tv' ? (
          <>
            <h2 id="dTitle">{f.t}</h2>
            <DeepDive tmdbId={e.tm ?? f.tm} />
          </>
        ) : (<>
        <div className="dgrid">
          <div>
            <Poster f={f} size="lg" />
            <div className="pfix">
              <button className="lnk" id="dWrong" aria-expanded={picker} onClick={() => setPicker(!picker)}>Wrong poster?</button>
              {e.tm && <a className="lnk" href={`https://www.themoviedb.org/${e.k === 'tv' ? 'tv' : 'movie'}/${e.tm}`} target="_blank" rel="noopener noreferrer">Open on TMDB</a>}
            </div>
          </div>
          <div>
            <h2 id="dTitle">{f.t}</h2>
            <p className="sub" id="dSub">{subLine(f)}</p>
            {e.ov && <p className="plot" id="dPlot">{e.ov}</p>}
            <RateControl r={m.r || 0} onRate={(r) => s.rate(id, r)} />
            <p className="dim">{m.r ? starText(m.r) + '. Tap the same star again to clear.' : 'Tap the left half of a star for a half star.'}</p>
            <div className="tog">
              <button className="btn" id="dLike" aria-pressed={!!m.l} onClick={() => s.toggleLike(id)}>{m.l ? '♥ Liked' : '♡ Like'}</button>
              <button className="btn w" id="dWatch" aria-pressed={seen} onClick={() => s.toggleWatched(id)}>{seen ? '✓ Watched' : 'Mark watched'}</button>
              {i >= 0
                ? <button className="btn" id="dUnrank" onClick={() => s.unrank(id)}>Remove from ranking (#{s.rankNo(id) + 1})</button>
                : <button className="btn pri" id="dRank" onClick={() => rankIt(id)}>Rank it</button>}
            </div>
            <label className="dim" htmlFor="dNote">Your note</label>
            <textarea
              id="dNote" maxLength={2000} placeholder="What stayed with you?" value={note}
              onChange={(ev) => {
                const v = ev.target.value;
                setNote(v);
                clearTimeout(noteTimer.current);
                noteTimer.current = setTimeout(() => s.setNote(id, v), 600);
              }}
            />
            <p className="note"><button className="btn" id="dDel" onClick={() => { s.deleteTitle(id); close(); }}>Delete from my list</button></p>
          </div>
        </div>
        {picker && <Picker f={f} done={() => setPicker(false)} />}
        </>)}
      </div>
    </div>
  );
}

function Picker({ f, done }: { f: Title; done: () => void }) {
  const s = useStore();
  const [res, setRes] = useState<TmdbItem[] | null | undefined>(picks.get(f.id));
  useEffect(() => {
    if (res !== undefined) return;
    let live = true;
    tmdb('search/multi', { query: f.t, include_adult: 'false' }, true)
      .then(
        (j) => (j.results || [])
          .filter((r: { media_type: string; poster_path?: string }) => (r.media_type === 'movie' || r.media_type === 'tv') && r.poster_path)
          .map((r: unknown) => compact(r))
          .sort((a: TmdbItem, b: TmdbItem) => (a.y === f.y ? 0 : 1) - (b.y === f.y ? 0 : 1))
          .slice(0, 12) as TmdbItem[],
        () => null,
      )
      .then((r) => {
        if (r) picks.set(f.id, r);
        if (live) setRes(r);
      });
    return () => {
      live = false;
    };
  }, [f.id, res]); // eslint-disable-line react-hooks/exhaustive-deps
  const e = s.posters[f.id] || {};
  let body;
  if (res === undefined) body = <p className="dim" style={{ marginTop: 12 }}>Searching TMDB…</p>;
  else if (res === null) body = <p className="dim" style={{ marginTop: 12 }}>{navigator.onLine === false ? "You're offline. Connect and try again." : "Couldn't reach TMDB. Try again in a moment."}</p>;
  else if (!res.length) body = <p className="dim" style={{ marginTop: 12 }}>No matches with posters on TMDB.</p>;
  else body = (
    <div className="pickgrid">
      {res.map((c, i) => (
        <button key={c.k + c.tm + '-' + i} aria-label={`Use ${c.t}${c.y ? ', ' + c.y : ''}`} onClick={() => {
          s.pinPoster(f.id, { tm: c.tm, k: c.k, pp: c.pp, ov: c.ov || '', g: c.g, va: c.va, lock: true }, s.posterMode === 'real' ? 'Saved' : 'Saved. Switch to Real to see the poster.');
          done();
        }}>
          <div className="poster"><img className="pimg" src={IMG + 'w185' + c.pp} loading="lazy" referrerPolicy="no-referrer" alt="" /></div>
          <small><b>{c.t}</b>{[c.y, c.k === 'tv' ? 'TV' : 'Film'].filter(Boolean).join(' · ')}</small>
        </button>
      ))}
    </div>
  );
  return (
    <div className="picker" id="dPick">
      <h3>Choose the right title</h3>
      <p className="dim" style={{ marginTop: 4 }}>TMDB results for “{f.t}”. Your pick also sets the plot, the link and the recommendations, and is kept until you change it.</p>
      <div className="row2">
        <button className="btn" id="pkDrawn" onClick={() => { s.pinPoster(f.id, { ...e, pin: 'drawn', lock: true }, 'This title now uses drawn art'); done(); }}>Use drawn art</button>
        {e.lock && <button className="btn" id="pkAuto" onClick={() => { s.unpinPoster(f.id); done(); }}>Back to automatic</button>}
      </div>
      {body}
    </div>
  );
}
