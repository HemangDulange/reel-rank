import { useMemo, useRef, useState } from 'react';
import { defaultChoice, importLetterboxd, LbError, toApply, type LbChoice, type LbImport, type LbMatch } from '../lib/letterboxd';
import { DEMO, REPO_URL } from '../lib/demo';
import { IMG } from '../lib/tmdb';
import { useStore } from '../lib/useStore';

const starStr = (r: number | null) => (r ? '★'.repeat(Math.floor(r)) + (r % 1 ? '½' : '') : '');
const yr = (y: number | null) => (y ? ` (${y})` : '');

/** Letterboxd import: pick the export, review the uncertain matches, import. */
export function LetterboxdDialog({ close }: { close: () => void }) {
  const s = useStore();
  const [res, setRes] = useState<LbImport | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [choices, setChoices] = useState<LbChoice[]>([]);
  const [showAll, setShowAll] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    setErr('');
    try {
      const r = await importLetterboxd(files);
      setRes(r);
      setChoices(r.films.map(defaultChoice));
    } catch (e) {
      setErr(e instanceof LbError ? e.message : "Couldn't import that file.");
    } finally {
      setBusy(false);
    }
  };

  const review = useMemo(() => (res ? res.films.map((m, i) => [m, i] as const).filter(([m]) => m.needs_review) : []), [res]);
  const auto = useMemo(() => (res ? res.films.map((m, i) => [m, i] as const).filter(([m]) => !m.needs_review) : []), [res]);
  const picked = choices.filter((c) => c.kind !== 'skip').length;

  const set = (i: number, c: LbChoice) => setChoices((cs) => cs.map((x, j) => (j === i ? c : x)));

  const doImport = () => {
    if (!res) return;
    const items = res.films.map((m, i) => toApply(m, choices[i])).filter((x) => x !== null);
    const r = s.applyLetterboxd(items);
    s.toast(`Imported ${items.length} films from Letterboxd (${r.added} new). Your stars now teach the taste model.`, true);
    close();
  };

  return (
    <div className="modal" id="lbDialog" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="sheet lbsheet" role="dialog" aria-modal="true" aria-labelledby="lbTitle">
        <button className="x" aria-label="Close" onClick={close}>✕</button>
        <h2 id="lbTitle">Import from Letterboxd</h2>
        {!res && (
          <>
            <p className="dim" style={{ margin: '8px 0 14px' }}>
              On Letterboxd go to Settings → Data → Export your data, then choose the ZIP here (or the CSV files inside it).
              Stars, likes and watched films come across; stars also become comparisons for your taste model.
            </p>
            <input ref={fileRef} type="file" accept=".zip,.csv,application/zip,text/csv" multiple hidden data-testid="lb-file"
              onChange={(e) => { void upload([...(e.target.files || [])]); e.target.value = ''; }} />
            {DEMO && <p className="dim" id="lbDemo" style={{ marginBottom: 12 }}>Matching films with TMDB needs the Reel Rank server, so import is off in this demo. <a href={REPO_URL} target="_blank" rel="noreferrer">Run the full app</a> to try it.</p>}
            <button className="btn pri" id="lbPick" disabled={busy || DEMO} onClick={() => fileRef.current?.click()}>
              {busy ? 'Matching films with TMDB…' : 'Choose export ZIP or CSVs'}
            </button>
            {err && <p className="err" id="lbErr" role="alert">{err}</p>}
          </>
        )}
        {res && (
          <>
            <p id="lbSummary" style={{ margin: '8px 0 4px' }}>
              <b>{res.stats.films}</b> films · {res.stats.rated} rated · {res.stats.liked} liked ·{' '}
              <b>{res.stats.matched}</b> matched automatically · <b>{res.stats.review}</b> to check
            </p>
            {res.message && <p className="dim" id="lbMsg">{res.message}</p>}
            {review.length > 0 && (
              <>
                <h3 className="lbh">Check these matches</h3>
                <ul className="lbreview" id="lbReview">
                  {review.map(([m, i]) => <ReviewRow key={i} m={m} choice={choices[i]} set={(c) => set(i, c)} />)}
                </ul>
              </>
            )}
            {auto.length > 0 && (
              <>
                <button className="linkbtn" id="lbShowAll" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? 'Hide' : 'Show'} the {auto.length} automatic matches
                </button>
                {showAll && (
                  <ul className="lbauto">
                    {auto.map(([m, i]) => (
                      <li key={i}>
                        <label>
                          <input type="checkbox" checked={choices[i].kind !== 'skip'} onChange={(e) => set(i, e.target.checked ? defaultChoice(m) : { kind: 'skip' })} />
                          {m.film.name}{yr(m.film.year)} → {m.best!.title}{yr(m.best!.year)} <span className="stars">{starStr(m.film.rating)}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
            <div className="row2">
              <button className="btn pri" id="lbImport" disabled={!picked} onClick={doImport}>Import {picked} films</button>
              <button className="btn" onClick={close}>Cancel</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ReviewRow({ m, choice, set }: { m: LbMatch; choice: LbChoice; set: (c: LbChoice) => void }) {
  const cands = [m.best, ...m.alternatives].filter((c) => c !== null);
  const name = `lb-${m.film.name}-${m.film.year}`;
  return (
    <li className="lbxrow">
      <div className="lbfilm">
        <b>{m.film.name}</b>{yr(m.film.year)} <span className="stars">{starStr(m.film.rating)}</span>{m.film.liked && <span className="heart"> ♥</span>}
      </div>
      <div className="lbopts" role="radiogroup" aria-label={`Match for ${m.film.name}`}>
        {cands.map((c) => (
          <label key={c.tmdb_id} className="lbopt">
            <input type="radio" name={name} checked={choice.kind === 'tmdb' && choice.c.tmdb_id === c.tmdb_id} onChange={() => set({ kind: 'tmdb', c })} />
            {c.poster_path ? <img src={IMG + 'w92' + c.poster_path} alt="" loading="lazy" /> : <span className="lbnoimg" />}
            <span>{c.title}{yr(c.year)}{c.original_title && c.original_title !== c.title && <span className="dim"> · {c.original_title}</span>}</span>
          </label>
        ))}
        <label className="lbopt">
          <input type="radio" name={name} checked={choice.kind === 'typed'} onChange={() => set({ kind: 'typed' })} />
          <span>{cands.length ? 'None of these: add as typed' : 'Not found on TMDB: add as typed'}</span>
        </label>
        <label className="lbopt">
          <input type="radio" name={name} checked={choice.kind === 'skip'} onChange={() => set({ kind: 'skip' })} />
          <span>Skip</span>
        </label>
      </div>
    </li>
  );
}
