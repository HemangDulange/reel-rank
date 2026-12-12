import { useEffect, useRef, useState } from 'react';
import { DEMO, demoData } from '../lib/demo';
import { LbError, parseProfile, tasteMatch, verdict, type ProfileFile, type TasteItem, type TasteResult } from '../lib/letterboxd';
import { useStore } from '../lib/useStore';

const NAME_KEY = 'reelrank-profile-name';

export function download(name: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const fileName = (n: string) => `reelrank-profile-${n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'me'}.json`;

/** Taste match: export your profile, load a friend's, see how your tastes line up. */
export function TasteView() {
  const [preset, setPreset] = useState<{ friend: ProfileFile; result: TasteResult } | null | undefined>(DEMO ? undefined : null);
  useEffect(() => {
    if (DEMO) void demoData().then((d) => setPreset({ friend: d.friend, result: d.taste }));
  }, []);
  if (preset === undefined) return <section className="view" id="v-taste"><p className="dim">Loading…</p></section>;
  return <TasteLive preset={preset ?? undefined} />;
}

function TasteLive({ preset }: { preset?: { friend: ProfileFile; result: TasteResult } }) {
  const s = useStore();
  const [name, setName] = useState(() => {
    try {
      return localStorage.getItem(NAME_KEY) || '';
    } catch {
      return '';
    }
  });
  const [friend, setFriend] = useState<ProfileFile | null>(preset?.friend ?? null);
  const [res, setRes] = useState<TasteResult | null>(preset?.result ?? null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const saveName = (v: string) => {
    setName(v);
    try {
      localStorage.setItem(NAME_KEY, v);
    } catch {
      /* private mode: the name just isn't remembered */
    }
  };
  const exportMine = () => {
    const p = s.profileFile(name);
    download(fileName(p.name), p);
    s.toast(`Saved ${fileName(p.name)}. Send it to a friend so they can compare.`);
  };
  const load = async (f: File) => {
    setErr('');
    setBusy(true);
    try {
      const other = parseProfile(await f.text());
      setFriend(other);
      setRes(await tasteMatch(s.profileFile(name), other));
    } catch (e) {
      setErr(e instanceof LbError ? e.message : "Couldn't compare with that file.");
      setRes(null);
    } finally {
      setBusy(false);
    }
  };

  const them = friend?.name || 'Them';
  const c = res?.components;
  return (
    <section className="view" id="v-taste">
      <div className="statgrid">
        <div className="sbox">
          <h3>Your profile</h3>
          <p className="dim" style={{ margin: '8px 0' }}>A small file with your ranking, stars and likes (no notes). Swap files with a friend to compare.</p>
          <label className="lbl" htmlFor="tasteName">Your name</label>
          <input id="tasteName" className="inp" value={name} placeholder="Me" maxLength={60} onChange={(e) => saveName(e.target.value)} />
          <p className="ttlink"><button className="btn" id="tasteExport" onClick={exportMine}>Export my profile</button></p>
        </div>
        <div className="sbox">
          <h3>Compare with a friend</h3>
          <p className="dim" style={{ margin: '8px 0' }}>Load the profile file they exported from their Reel Rank.</p>
          {DEMO && <p className="dim" id="tasteDemo" style={{ margin: '8px 0' }}>Demo: showing a match with a sample friend, Asha, computed by the real model when this page was built. Comparing new files needs the full app.</p>}
          <input ref={fileRef} type="file" accept=".json,application/json" hidden data-testid="taste-file"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void load(f); e.target.value = ''; }} />
          <p className="ttlink"><button className="btn pri" id="tasteLoad" disabled={busy || DEMO} onClick={() => fileRef.current?.click()}>{busy ? 'Comparing…' : "Load a friend's profile"}</button></p>
          {err && <p className="err" id="tasteErr" role="alert">{err}</p>}
        </div>
      </div>
      {res && (
        <div id="tasteResult">
          <div className="sbox tastehead">
            <div className="tastescore" id="tasteScore" aria-label={`Compatibility ${res.compatibility ?? 'unknown'} out of 100`}>
              {res.compatibility ?? '–'}<small>/100</small>
            </div>
            <div>
              <h3 id="tasteVerdict">{verdict(res.compatibility)}</h3>
              <p className="dim">You and {them} have {res.shared_titles} titles in common.</p>
              <ul className="tastecomp">
                {c?.ranking && <li><b>Rankings</b> agree on {pct((c.ranking.tau + 1) / 2)} of pairs ({c.ranking.co_ranked} titles both ranked, Kendall τ {c.ranking.tau.toFixed(2)})</li>}
                {c?.ratings && <li><b>Stars</b> correlate at r = {c.ratings.r.toFixed(2)} ({c.ratings.co_rated} titles both rated)</li>}
                {c?.genres && <li><b>Genres</b> overlap {pct((c.genres.cosine + 1) / 2)} ({c.genres.shared_genres} genres you both have views on)</li>}
              </ul>
            </div>
          </div>
          <div className="statgrid">
            <TasteList id="tasteLove" title="You both love" items={res.both_love} empty="No shared favourites yet." them={them} />
            <TasteList id="tasteFight" title="You'll fight about" items={res.fight_about} empty="Nothing you strongly disagree on." them={them} />
            <div className="sbox">
              <h3>Watch together</h3>
              <p className="dim" style={{ margin: '6px 0' }}>Neither of you has seen these; the taste model predicts you'd both like them.</p>
              <ol className="top5" id="tasteTogether">
                {res.watch_together.length ? res.watch_together.map((w) => (
                  <li key={w.id}>
                    <span>{w.title}{w.year ? ` (${w.year})` : ''}</span>
                    <button className="btn sm" onClick={() => s.addFilms([{ t: w.title, y: w.year, tm: w.tmdb_id ?? undefined, k: w.kind }])}>Add</button>
                  </li>
                )) : <li className="dim">Rank a few more titles each to get suggestions.</li>}
              </ol>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function TasteList({ id, title, items, empty, them }: { id: string; title: string; items: TasteItem[]; empty: string; them: string }) {
  const bar = (v: number) => <i className="tbar" style={{ width: `${((v + 1) / 2) * 100}%` }} />;
  return (
    <div className="sbox">
      <h3>{title}</h3>
      <ol className="top5" id={id}>
        {items.length ? items.map((x) => (
          <li key={x.key} className="titem">
            <span>{x.title}{x.year ? ` (${x.year})` : ''}</span>
            <span className="tbars" title={`You ${x.you.toFixed(2)} · ${them} ${x.them.toFixed(2)} (from -1 to 1)`}>
              <span><small>You</small>{bar(x.you)}</span>
              <span><small>{them}</small>{bar(x.them)}</span>
            </span>
          </li>
        )) : <li className="dim">{empty}</li>}
      </ol>
    </div>
  );
}
