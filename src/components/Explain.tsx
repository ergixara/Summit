import { useEffect, useRef, type ReactNode } from "react";
import type { Evidence } from "../analytics/performance";
import { EvidenceList } from "./PageUI";

export interface Explanation {
  title: string;
  /** What your data shows you are doing now. */
  now?: { label: string; value: string }[];
  /** What to do instead. */
  instead?: ReactNode;
  why?: ReactNode;
  evidence?: Evidence[];
  /** What should change, and when. */
  expected?: ReactNode;
  measure?: ReactNode;
  rule?: ReactNode;
}

/** Side panel explaining a recommendation: now → instead → why → evidence → how it's measured. */
export function ExplainPanel({ explanation, onClose }: { explanation: Explanation | null; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (explanation && !dialog.open) dialog.showModal();
    if (!explanation && dialog.open) dialog.close();
  }, [explanation]);
  const e = explanation;
  return (
    <dialog ref={ref} className="explain" onClose={onClose} onClick={(ev) => ev.target === ref.current && onClose()} aria-labelledby="explain-title">
      {e && (
        <div className="explain-body">
          <header>
            <h2 id="explain-title">{e.title}</h2>
            <button className="link" onClick={onClose}>Close</button>
          </header>
          {e.now && e.now.length > 0 && (
            <section>
              <h3>What you are doing now</h3>
              <table className="t">
                <tbody>{e.now.map((row, i) => <tr key={i}><td>{row.label}</td><td className="num">{row.value}</td></tr>)}</tbody>
              </table>
            </section>
          )}
          {e.instead && <section><h3>Do this instead</h3><div className="lead">{e.instead}</div></section>}
          {e.why && <section><h3>Why</h3><div>{e.why}</div></section>}
          {e.evidence && e.evidence.length > 0 && <section><h3>Data behind it</h3><EvidenceList evidence={e.evidence} /></section>}
          {e.expected && <section><h3>What should change</h3><div>{e.expected}</div></section>}
          {e.measure && <section><h3>How it is measured</h3><div>{e.measure}</div></section>}
          {e.rule && <section><h3>Rule used</h3><div className="muted small">{e.rule}</div></section>}
        </div>
      )}
    </dialog>
  );
}
