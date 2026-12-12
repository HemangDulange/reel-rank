import { useState } from 'react';
import { filmId, kindOf, stars } from '../lib/ranking';
import { IMG } from '../lib/tmdb';
import type { Candidate } from '../lib/store';
import { SOURCES } from '../lib/store';
import type { Kind } from '../lib/types';
import { useStore } from '../lib/useStore';
import { Poster } from './Poster';
import { QuickStars } from './Stars';

type Item = Candidate & { id: string; why?: string };

export function DiscoverView({ open, confirm }: { open: (id: string) => void; confirm: (title: string, text: string, yes: () => void) => void }) {
  const s = useStore();
  const [key, setKey] = useState<string | null>(null);
  const [hide, setHide] = useState(false);
  const [rKind, setRKind] = useState<'all' | Kind>('all');
  const [rFrom, setRFrom] = useState(2010);
  const dcKey = key ?? (s.idx.list.some((f) => s.rankOf(f.id) >= 0 || s.meta(f.id).r) ? 'foryou' : 'popm');
  const src = SOURCES.find((x) => x.key === dcKey) || SOURCES[0];

  let fs: Item[] = [];
  let note = '';
  let modelPicks = false;
  let L = null as ReturnType<typeof s.loadList> | null;
  if (src.col) fs = src.col.films.map(([t, y, d]) => ({ id: filmId(t, y), t, y, d }));
  else if (src.key === 'foryou') {
    // the backend's own preference model first; TMDB's recommendations when it isn't available
    const M = s.modelRecState(rKind, rFrom);
    if (M) fs = M.items;
    else {
      const R = s.recState(rKind, rFrom);
      fs = R.items;
      note = R.note;
    }
    modelPicks = !!M;
  } else {
    L = s.lists.get(src.key) || s.loadList(src);
    fs = L.items.map((c) => ({ ...c, id: filmId(c.t, c.y, c.k) }));
    if (!fs.length) note = L.err ? (navigator.onLine === false ? "You're offline. These lists need an internet connection." : "Couldn't reach TMDB. Tap the chip again to retry.") : 'Loading from TMDB…';
  }
  const missing = fs.filter((f) => !s.listMatch(f));
  const shown = hide ? missing : fs;
  const waiting = s.idx.list.filter((f) => s.rankOf(f.id) < 0 && (s.meta(f.id).w || s.meta(f.id).r) && !s.skip.has(f.id)).length;

  return (
    <section className="view" id="v-discover">
      <h2>Discover</h2>
      <p className="dim" style={{ margin: '4px 0 14px' }}>Tap “Seen it” on what you've watched and give it stars. Seen titles come up in the ranking picks, and “For you” learns from your ranking.</p>
      <div className="chips" id="chips" role="group" aria-label="Lists">
        {SOURCES.map((x) => (
          <button key={x.key} className="chip" data-dc={x.key} aria-pressed={x.key === dcKey} onClick={() => { s.retryList(x.key); if (x.key === 'foryou') s.recFail.clear(); setKey(x.key); }}>
            {x.name}{x.col ? <> <span>{x.col.films.length}</span></> : null}
          </button>
        ))}
      </div>
      {src.key === 'foryou' && (
        <p className="dim" id="recSource" style={{ margin: '-4px 0 10px' }}>{modelPicks ? 'Picked by your own taste model, trained on your duels and stars.' : 'Based on TMDB recommendations for your favourites.'}</p>
      )}
      {src.key === 'foryou' && (
        <div className="tools" id="recTools">
          <label>Show<select id="rKind" value={rKind} onChange={(e) => setRKind(e.target.value as 'all' | Kind)}><option value="all">Films and TV</option><option value="movie">Films</option><option value="tv">TV shows</option></select></label>
          <label>Released<select id="rFrom" value={rFrom} onChange={(e) => setRFrom(+e.target.value)}><option value={0}>Any year</option><option value={2000}>2000 or later</option><option value={2010}>2010 or later</option><option value={2020}>2020 or later</option></select></label>
        </div>
      )}
      <div className="tools">
        <label className="chk"><input type="checkbox" id="dHide" checked={hide} onChange={(e) => setHide(e.target.checked)} /> Hide titles already on my list</label>
        <button className="btn pri" id="dAll" disabled={!missing.length} onClick={() => {
          const n = missing.length;
          confirm(`Add ${n} ${n === 1 ? 'title' : 'titles'}?`, `This adds ${n} ${n === 1 ? 'title' : 'titles'} from “${src.name}” to your list as not seen yet. One Undo takes them all back.`,
            () => s.addFilms(missing, `Added ${n} titles from ${src.name}`));
        }}>Add all not yet on my list</button>
        <span className="dim" id="dCount" style={{ alignSelf: 'center' }}>{fs.length ? `${fs.length - missing.length} of ${fs.length}${src.col ? '' : ' shown'} already on your list` : ''}</span>
      </div>
      {waiting > 0 && <p className="dim" id="dWait" style={{ margin: '-6px 0 14px' }}>{waiting} seen {waiting === 1 ? 'title is' : 'titles are'} waiting to be ranked. <a href="#ranking">Rank them</a></p>}
      {note && <p className="empty" id="dNote" style={{ margin: '0 0 14px', padding: '14px 16px' }}>{note}</p>}
      <div className="wall" id="dWall">
        {shown.length ? shown.map((f) => <Card key={f.id} f={f} open={open} />) : fs.length ? <p className="empty" style={{ gridColumn: '1/-1' }}>Everything shown here is already on your list.</p> : null}
        {L && L.items.length > 0 && L.page < L.pages && (
          <button className="btn" id="dMore" style={{ gridColumn: '1/-1', justifySelf: 'center' }} disabled={L.busy} onClick={() => s.loadList(src)}>{L.busy ? 'Loading…' : 'Load more'}</button>
        )}
      </div>
    </section>
  );
}

function Card({ f, open }: { f: Item; open: (id: string) => void }) {
  const s = useStore();
  const on = s.listMatch(f);
  const m = on ? s.meta(on.id) : {};
  const seen = on && s.isSeen(on.id);
  const pic = on ? <Poster f={on} /> : f.tm && f.pp !== undefined ? <Poster f={f} own={f.pp ? IMG + 'w342' + f.pp : null} /> : <Poster f={f} />;
  return (
    <div className="card">
      {on ? <button data-open={on.id} aria-label={f.t} onClick={() => open(on.id)}>{pic}</button> : pic}
      <div className="cap2">
        <b>{f.t}</b> <span>{f.y || ''}{kindOf(f) === 'tv' ? ' · TV' : ''}</span>
        {f.why && !on && <small className="why">{f.why}</small>}
      </div>
      <div className="cact">
        {!on ? (
          <>
            <button className="btn addb" data-seen={f.id} aria-label={`Seen ${f.t}`} onClick={() => s.seenOrAdd(f, true)}>Seen it</button>
            <button className="btn addb" data-dadd={f.id} aria-label={`Add ${f.t} to my list`} onClick={() => s.seenOrAdd(f, false)}>+ List</button>
          </>
        ) : seen ? (
          <QuickStars r={m.r || 0} label={`Rate ${on.t}`} onRate={(r) => s.rate(on.id, r, r ? `${on.t}: ${stars(r)}` : `Cleared the stars on ${on.t}`)} />
        ) : (
          <>
            <span className="on">On your list</span>
            <button className="btn addb" data-seen={f.id} onClick={() => s.seenOrAdd(f, true)}>Seen it</button>
          </>
        )}
        {f.why && !on && f.tm && (
          <button className="ib nx" data-nope={f.id} aria-label={`Not interested in ${f.t}`} title="Not interested" onClick={() => s.hide({ k: kindOf(f), tm: f.tm!, t: f.t })}>✕</button>
        )}
      </div>
    </div>
  );
}
