import { ImpactMap } from './ImpactMap';

export function ShotSnapshots({ shots, error }) {
  return (
    <section className="shot-snapshots" aria-label="Strike snapshots">
      <div className="snapshot-section-heading">
        <div><h3>Strike snapshots</h3><p>Each shot’s impact position and results, captured together.</p></div>
        <span className="badge badge-neutral">{shots.length} {shots.length === 1 ? 'shot' : 'shots'}</span>
      </div>
      {error && <p className="recording-error" role="alert">{error}</p>}
      {!shots.length && <div className="snapshot-empty"><strong>No strikes yet</strong><p>Your shots will appear here with their individual impact maps.</p></div>}
      <div className="snapshot-grid">
        {shots.slice().reverse().map(shot => (
          <article className="shot-snapshot" key={shot.id} aria-label={`Shot ${shot.index} snapshot`}>
            <header className="snapshot-heading">
              <div><h4>Shot {shot.index.toString().padStart(2, '0')}</h4><time dateTime={new Date(shot.createdAt).toISOString()}>{new Date(shot.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' })} · {shot.timestamp}</time></div>
              <span className={`snapshot-location ${shot.centered ? 'snapshot-center' : shot.x >= 0 ? 'snapshot-toe' : 'snapshot-heel'}`}>{shot.side}</span>
            </header>
            <ImpactMap shot={shot} caption={shot.bias} />
            <dl className="snapshot-metrics">
              <div><dt>Club speed</dt><dd>{shot.clubSpeed.toFixed(1)} <small>mph</small></dd></div>
              <div><dt>Face angle</dt><dd>{shot.faceAngle > 0 ? '+' : ''}{shot.faceAngle.toFixed(1)}<small>°</small></dd></div>
              <div><dt>Strike offset</dt><dd>{shot.distance.toFixed(1)} <small>px</small></dd></div>
              <div><dt>Consistency</dt><dd>{shot.score}<small> / 100</small></dd></div>
            </dl>
          </article>
        ))}
      </div>
    </section>
  );
}
