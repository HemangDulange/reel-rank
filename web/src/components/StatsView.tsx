import { stars } from '../lib/ranking';
import type { Title } from '../lib/types';
import { useStore } from '../lib/useStore';
import { decades } from './FilmsView';

export function StatsView() {
  const s = useStore();
  const fs = s.idx.list;
  const rated = fs.filter((f) => s.meta(f.id).r);
  const counts = Array.from({ length: 10 }, (_, i) => rated.filter((f) => s.meta(f.id).r === i + 1).length);
  const mx = Math.max(1, ...counts);
  const watched = fs.filter((f) => s.isSeen(f.id));
  const dec = (f: Title) => Math.floor((f.y || 0) / 10) * 10;
  const ds = decades(fs).map((d) => [d, fs.filter((f) => dec(f) === d).length, watched.filter((f) => dec(f) === d).length]);
  const tf = s.kindIds('movie').slice(0, 5).map((id) => s.byId(id)!);
  const tt = s.kindIds('tv').slice(0, 5).map((id) => s.byId(id)!);
  const li = (f: Title, i: number) => (
    <li key={f.id}><span><b>{i + 1}.</b> {f.t}</span><span className="stars">{stars(s.meta(f.id).r)}</span></li>
  );
  return (
    <section className="view" id="v-stats">
      <div className="statgrid">
        <div className="sbox">
          <h3>Ratings</h3>
          <div className="hist" id="hist">
            {counts.map((c, i) => (
              <div key={i} title={`${(i + 1) / 2} stars: ${c}`}><small>{c || ''}</small><i style={{ height: (c / mx) * 100 + '%' }} /></div>
            ))}
          </div>
          <div className="hx"><span>½</span><span>★★★★★</span></div>
        </div>
        <div className="sbox">
          <h3>Watched by decade</h3>
          <div id="decs">
            {ds.map(([d, n, w]) => (
              <div className="hrow2" key={d}><span>{d}s</span><div className="t"><i style={{ width: (n ? (w / n) * 100 : 0) + '%' }} /></div><span className="v">{w}/{n}</span></div>
            ))}
          </div>
        </div>
        <div className="sbox">
          <h3>TV shows over time</h3>
          <p className="dim" style={{ marginTop: 8 }}>Which shows stayed great, which peaked highest and which fell off hardest, from IMDb's episode ratings.</p>
          <p className="ttlink"><a className="btn" href="#leaderboard" id="lbLink">Open the TV leaderboard</a></p>
          <p className="dim" style={{ marginTop: 8 }}>Every TV show's detail sheet has a Deep dive tab too.</p>
        </div>
        <div className="sbox">
          <h3>Taste match</h3>
          <p className="dim" style={{ marginTop: 8 }}>Swap profile files with a friend: a compatibility score, what you both love, what you'll argue about and what to watch together.</p>
          <p className="ttlink"><a className="btn" href="#taste" id="tasteLink">Open taste match</a></p>
        </div>
        <div className="sbox">
          <h3>Your top five</h3>
          <ol className="top5" id="top5">
            {tf.length || tt.length ? (
              <>
                {tf.map(li)}
                {tt.length > 0 && <li className="dim" style={{ marginTop: 8 }}>TV shows</li>}
                {tt.map(li)}
              </>
            ) : <li className="dim">Rank a few films to see your top five.</li>}
          </ol>
        </div>
      </div>
    </section>
  );
}
