import { useEffect, useRef, useState } from 'react';
import { AddDialog } from './components/AddDialog';
import { DetailSheet } from './components/DetailSheet';
import { DiscoverView } from './components/DiscoverView';
import { FilmsView } from './components/FilmsView';
import { DEMO, REPO_URL } from './lib/demo';
import { LetterboxdDialog } from './components/LetterboxdDialog';
import { TasteView } from './components/TasteView';
import { LeaderboardView } from './components/LeaderboardView';
import { RankingView } from './components/RankingView';
import { StatsView } from './components/StatsView';
import { ImportError, parseImportFile } from './lib/migrate';
import { kindOf } from './lib/ranking';
import { useRoute, useStore } from './lib/useStore';

function ProfilePicker() {
  const s = useStore();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const active = s.activeProfile();
  if (naming) {
    return (
      <form className="profform" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { void s.useProfile({ create: name.trim() }); setNaming(false); setName(''); } }}>
        <input id="profName" autoFocus placeholder="Profile name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} aria-label="New profile name" />
        <button className="btn" type="submit">Create</button>
        <button className="btn" type="button" onClick={() => setNaming(false)}>Cancel</button>
      </form>
    );
  }
  return (
    <label className="profile">
      <span>Profile</span>
      <select id="profile" value={active ?? ''} onChange={(e) => {
        const v = e.target.value;
        if (v === '+') setNaming(true);
        else { const p = s.profiles?.find((x) => x.id === v); if (p) void s.useProfile(p); }
      }}>
        {!active && <option value="">This browser only</option>}
        {(s.profiles || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option value="+">New profile…</option>
      </select>
    </label>
  );
}

type Confirm = { title: string; text: string; yes: () => void; yesLabel?: string } | null;

export default function App() {
  const s = useStore();
  const view = useRoute();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [copyText, setCopyText] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [lbOpen, setLbOpen] = useState(false);

  const closeAll = () => {
    setOpenId(null);
    setAdding(false);
    setCopyText(null);
    setConfirm(null);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeAll();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const fs = s.idx.list;
  const watched = fs.filter((f) => s.isSeen(f.id)).length;
  const rs = fs.map((f) => s.meta(f.id).r).filter((x): x is number => !!x);
  const avg = rs.length ? (rs.reduce((a, b) => a + b, 0) / rs.length / 2).toFixed(1) : '–';
  const liked = fs.filter((f) => s.meta(f.id).l).length;
  const figs: [string | number, string][] = [
    [fs.length, fs.some((f) => kindOf(f) === 'tv') ? 'titles' : 'films'], [watched, 'watched'], [s.state.order.length, 'ranked'], [avg, 'average stars'], [liked, 'liked'],
  ];
  const pp = s.posterProgress();

  const doCopy = async () => {
    if (!s.state.order.length) return s.toast('Rank a film first');
    const t = s.rankingText();
    try {
      await navigator.clipboard.writeText(t);
      s.toast('Ranking copied');
    } catch {
      setCopyText(t);
    }
  };
  const doExport = async () => {
    const blob = new Blob([JSON.stringify(await s.exportData(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'reelrank-export.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    s.toast('Exported reelrank-export.json');
  };
  const onImportFile = async (file: File) => {
    try {
      const snap = parseImportFile(await file.text());
      setConfirm({
        title: 'Import from v1?',
        text: `This replaces what's in this browser with ${snap.state.order.length} ranked titles, ${Object.keys(snap.state.m).length} rated or watched titles and ${snap.state.custom.length} added titles from ${file.name}.`,
        yesLabel: 'Import',
        yes: () => void s.importSnapshot(snap),
      });
    } catch (e) {
      s.toast(e instanceof ImportError ? e.message : "Couldn't read that file.");
    }
  };

  return (
    <>
      <header className="band">
        <div className="wrap">
          <div className="hrow">
            <h1>Reel Rank</h1>
            <div className="figs" id="figs">{figs.map(([v, l]) => <div key={l}><b>{v}</b><span>{l}</span></div>)}</div>
          </div>
          <div className="bar">
            <nav className="tabs" aria-label="Views">
              {(['ranking', 'films', 'stats', 'discover'] as const).map((v) => (
                <a key={v} href={'#' + v} id={'t-' + v} aria-current={view === v || (v === 'stats' && (view === 'leaderboard' || view === 'taste')) ? 'page' : undefined}>{v[0].toUpperCase() + v.slice(1)}</a>
              ))}
            </nav>
            <div className="acts">
              {s.profiles && <ProfilePicker />}
              <span className="save" id="save" aria-live="polite">{s.saveStatus}</span>
              {s.posterMode === 'real' && pp.active && <span className="save" id="pstat">Posters: {pp.loaded}/{pp.total} loaded</span>}
              <button className="btn" id="undo" disabled={!s.undoStack.length} onClick={() => s.undo()}>Undo</button>
              <button className="btn" id="copy" onClick={doCopy}>Copy my ranking</button>
              <button className="btn" id="exportBtn" onClick={doExport}>Export JSON</button>
              <button className="btn" id="importBtn" onClick={() => fileRef.current?.click()}>Import from v1</button>
              <button className="btn" id="lbBtn" onClick={() => setLbOpen(true)}>Import from Letterboxd</button>
              <input ref={fileRef} type="file" accept=".json,application/json" hidden data-testid="import-file" onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onImportFile(f);
                e.target.value = '';
              }} />
              <button className="btn" id="pRefresh" onClick={() => s.refreshPosters()}>Refresh posters</button>
              <div className="seg" role="group" aria-label="Poster style">
                <span>Posters:</span>
                <button id="pmReal" aria-pressed={s.posterMode === 'real'} onClick={() => s.setPosterMode('real')}>Real</button>
                <button id="pmDrawn" aria-pressed={s.posterMode === 'drawn'} onClick={() => s.setPosterMode('drawn')}>Drawn</button>
              </div>
            </div>
          </div>
        </div>
      </header>

      {DEMO && (
        <div className="band demobar" id="demoBar">
          <div className="wrap">Demo with a sample profile: everything runs in your browser and your changes stay in it. Posters are drawn; TV deep dives and Letterboxd import need the <a href={REPO_URL} target="_blank" rel="noreferrer">full app</a>.</div>
        </div>
      )}
      <main className="band">
        <div className="wrap">
          {!s.ready ? <p className="dim">Loading your list…</p> : (
            <>
              {view === 'ranking' && <RankingView open={setOpenId} />}
              {view === 'films' && <FilmsView open={setOpenId} add={() => setAdding(true)} />}
              {view === 'stats' && <StatsView />}
              {view === 'leaderboard' && <LeaderboardView />}
              {view === 'taste' && <TasteView />}
              {view === 'discover' && <DiscoverView open={setOpenId} confirm={(title, text, yes) => setConfirm({ title, text, yes, yesLabel: 'Add them' })} />}
            </>
          )}
        </div>
      </main>
      <footer className="band foot"><div className="wrap">Film and TV data and posters from <a href="https://www.themoviedb.org/" target="_blank" rel="noopener noreferrer">TMDB</a>. This product uses the TMDB API but is not endorsed or certified by TMDB.</div></footer>

      {openId && (
        <DetailSheet key={openId} id={openId} close={() => setOpenId(null)} rankIt={(id) => {
          setOpenId(null);
          s.rankIt(id);
          location.hash = 'ranking';
        }} />
      )}
      {adding && <AddDialog close={() => setAdding(false)} opened={(id) => setOpenId(id)} />}
      {copyText !== null && (
        <div className="modal" id="copier" onClick={(e) => e.target === e.currentTarget && setCopyText(null)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="cTitle">
            <button className="x" aria-label="Close" onClick={() => setCopyText(null)}>✕</button>
            <h2 id="cTitle">Your ranking as text</h2>
            <p className="dim" style={{ margin: '6px 0 12px' }}>Select all and copy it.</p>
            <textarea id="cText" readOnly style={{ minHeight: 260 }} value={copyText} onFocus={(e) => e.target.select()} autoFocus />
          </div>
        </div>
      )}
      {lbOpen && <LetterboxdDialog close={() => setLbOpen(false)} />}
      {confirm && (
        <div className="modal" id="confirmer" onClick={(e) => e.target === e.currentTarget && setConfirm(null)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="cfTitle" style={{ width: 'min(460px,100%)' }}>
            <h2 id="cfTitle">{confirm.title}</h2>
            <p id="cfText" style={{ margin: '10px 0 4px' }}>{confirm.text}</p>
            <div className="row2">
              <button className="btn pri" id="cfYes" autoFocus onClick={() => { const y = confirm.yes; setConfirm(null); y(); }}>{confirm.yesLabel || 'Yes'}</button>
              <button className="btn" onClick={() => setConfirm(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {s.toastMsg && (
        <div className="toast" id="toast" role="status">
          {s.toastMsg.text}
          {s.toastMsg.undo && s.undoStack.length > 0 && <button className="toastundo" onClick={() => s.undo()}>Undo</button>}
        </div>
      )}
    </>
  );
}
