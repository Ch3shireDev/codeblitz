import { useEffect, useRef, useState } from 'react';
import { languageOf, monaco } from './monaco';
import type { Frame } from './engine';
import type { Side } from '../types';

/** Read-only editor that shows one side of the workspace at the current replay frame. */
export function CodeView({ side, frame, now, focused, fallback }: { side: Side; frame: Frame; now: number; focused: boolean; fallback: string | null }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const decorations = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);

  useEffect(() => {
    editor.current = monaco.editor.create(host.current!, {
      readOnly: true,
      theme: 'vs-dark',
      minimap: { enabled: false },
      fontSize: 12,
      automaticLayout: true,
      scrollBeyondLastLine: false,
      renderLineHighlight: 'none',
      domReadOnly: true,
    });
    decorations.current = editor.current.createDecorationsCollection();
    return () => editor.current?.dispose();
  }, []);

  const files = frame.files[side];
  const followed = frame.active[side] ?? fallback;
  const path = pinned && files.has(pinned) ? pinned : followed && files.has(followed) ? followed : [...files.keys()][0] ?? null;
  const content = path ? files.get(path) ?? '' : '';

  useEffect(() => {
    const ed = editor.current;
    if (!ed) return;
    const uri = monaco.Uri.parse(`replay://${side}/${path ?? 'empty'}`);
    let model = monaco.editor.getModel(uri);
    if (!model) model = monaco.editor.createModel(content, path ? languageOf(path) : 'plaintext', uri);
    if (ed.getModel() !== model) ed.setModel(model);
    if (model.getValue() !== content) model.setValue(content);

    const decos: monaco.editor.IModelDeltaDecoration[] = [];
    const cur = frame.cursor[side];
    if (cur && cur.path === path) {
      const pos = model.getPositionAt(Math.min(cur.o, content.length));
      const anc = model.getPositionAt(Math.min(cur.a, content.length));
      if (cur.a !== cur.o) {
        const [s, e] = cur.a < cur.o ? [anc, pos] : [pos, anc];
        decos.push({ range: new monaco.Range(s.lineNumber, s.column, e.lineNumber, e.column), options: { className: 'replay-selection' } });
      }
      decos.push({ range: new monaco.Range(pos.lineNumber, pos.column, pos.lineNumber, pos.column), options: { beforeContentClassName: 'replay-cursor' } });
      if (!pinned) ed.revealPositionInCenterIfOutsideViewport(pos);
    }
    const le = frame.lastEdit[side];
    if (le && le.path === path && now - le.t < 1500 && le.len > 0) {
      const s = model.getPositionAt(Math.min(le.o, content.length));
      const e = model.getPositionAt(Math.min(le.o + le.len, content.length));
      decos.push({ range: new monaco.Range(s.lineNumber, s.column, e.lineNumber, e.column), options: { className: 'replay-recent', isWholeLine: false } });
    }
    decorations.current?.set(decos);
  });

  return (
    <section className={`pane code ${focused ? 'focused' : ''}`}>
      <header>
        <span>{side === 'backend' ? 'Backend' : 'Frontend'}</span>
        <select value={pinned ?? ''} onChange={(e) => setPinned(e.target.value || null)}>
          <option value="">↻ śledź: {followed ?? '—'}</option>
          {[...files.keys()].sort().map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </header>
      <div className="pane-body" ref={host} />
    </section>
  );
}
