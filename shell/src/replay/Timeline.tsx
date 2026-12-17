import { useRef } from 'react';
import type { Analysis } from './analysis';
import type { SessionRecord } from '../types';
import { fmtTime } from '../format';

/** Scrubbable overview: edit density per side, splits, idle gaps, red builds, failed checks. */
export function Timeline({ rec, analysis, pos, onSeek }: { rec: SessionRecord; analysis: Analysis; pos: number; onSeek: (ms: number) => void }) {
  const ref = useRef<SVGSVGElement>(null);
  const d = analysis.duration;
  const W = 1000;
  const x = (ms: number) => (ms / d) * W;
  const { bucketMs, backend, frontend } = analysis.activity;
  const max = Math.max(1, ...backend, ...frontend);

  const seek = (clientX: number) => {
    const box = ref.current!.getBoundingClientRect();
    onSeek(Math.max(0, Math.min(d, ((clientX - box.left) / box.width) * d)));
  };

  return (
    <svg
      ref={ref}
      className="timeline"
      viewBox={`0 0 ${W} 70`}
      preserveAspectRatio="none"
      onPointerDown={(e) => {
        (e.target as Element).setPointerCapture?.(e.pointerId);
        seek(e.clientX);
      }}
      onPointerMove={(e) => e.buttons === 1 && seek(e.clientX)}
    >
      {analysis.idle.map((g, i) => <rect key={`i${i}`} x={x(g.from)} width={Math.max(1, x(g.to) - x(g.from))} y={0} height={70} className="tl-idle" />)}
      {analysis.buildRed.map((b, i) => (
        <rect key={`b${i}`} x={x(b.from)} width={Math.max(1, x(b.to) - x(b.from))} y={b.side === 'backend' ? 0 : 64} height={6} className="tl-red" />
      ))}
      {backend.map((v, i) => v > 0 && <rect key={`kb${i}`} x={x(i * bucketMs)} width={Math.max(1, x(bucketMs) - 0.5)} y={34 - (v / max) * 26} height={(v / max) * 26} className="tl-backend" />)}
      {frontend.map((v, i) => v > 0 && <rect key={`kf${i}`} x={x(i * bucketMs)} width={Math.max(1, x(bucketMs) - 0.5)} y={36} height={(v / max) * 26} className="tl-frontend" />)}
      {analysis.failures.map((f, i) => <line key={`f${i}`} x1={x(f.t)} x2={x(f.t)} y1={62} y2={70} className="tl-fail" />)}
      {rec.splits.filter((s) => s.at !== null).map((s) => (
        <g key={s.id}>
          <line x1={x(s.at!)} x2={x(s.at!)} y1={0} y2={70} className="tl-split" />
          <title>{`${s.name} — ${fmtTime(s.at)}`}</title>
        </g>
      ))}
      <line x1={x(pos)} x2={x(pos)} y1={0} y2={70} className="tl-pos" />
    </svg>
  );
}
