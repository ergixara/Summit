import { Send } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MODE_LABEL, SUGGESTED_QUESTIONS, type CoachMode, type MemoryItem, type Recommendation } from "../analytics/coachEngine";
import type { Evidence } from "../analytics/performance";
import { DataState, DateLabel, EvidenceList, PageHeading, Section } from "../components/PageUI";
import { clearCoachHistory, getCoachHistory, getStatus } from "../data/api";
import { provider } from "../data";
import { useAnalysis } from "../lib/useAnalysis";

interface Message {
  role: "user" | "coach";
  content: string;
  evidence: Evidence[];
  recommendations: Recommendation[];
  engine: string | null;
  mode?: string | null;
  notice?: string | null;
}

/** The kinds of coaching analysis, each a different evidence pack and set of rules. */
const MODES: { mode: CoachMode; question: string }[] = [
  { mode: "daily", question: "What should I do today or tomorrow?" },
  { mode: "weekly", question: "Review last week and tell me what to focus on this week." },
  { mode: "monthly", question: "Am I improving compared with last month?" },
  { mode: "block", question: "Am I ready to move to the next training phase?" },
  { mode: "marathon", question: "How far am I from being marathon-ready?" },
  { mode: "activity", question: "What did my last run tell us?" },
  { mode: "recovery", question: "Am I recovering properly?" },
  { mode: "plateau", question: "Why is my pace not improving?" },
];
const STATUS_LABEL: Record<MemoryItem["status"], string> = { open: "open", accepted: "accepted", rejected: "rejected", done: "done" };

/** Minimal rendering of the coach's text: paragraphs, bullet lists and **bold**. Nothing is interpreted as HTML. */
function RichText({ text }: { text: string }) {
  const inline = (line: string): ReactNode[] => line.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : part));
  const blocks: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length) blocks.push(<ul key={blocks.length}>{bullets.map((b, i) => <li key={i}>{inline(b)}</li>)}</ul>);
    bullets = [];
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const bullet = /^([•\-*]|\d+\.)\s+(.*)$/.exec(line);
    if (bullet) bullets.push(bullet[2]);
    else {
      flush();
      if (line) blocks.push(<p key={blocks.length}>{inline(line.replace(/^#+\s*/, ""))}</p>);
    }
  }
  flush();
  return <div className="rich-text">{blocks}</div>;
}

/** Remounted when the data source changes, so a demo conversation never carries over to personal data. */
export function CoachPage() {
  const { data } = useAnalysis();
  return <CoachView key={data.source} />;
}
function CoachView() {
  const { data, analysis } = useAnalysis();
  const [messages, setMessages] = useState<Message[]>([]);
  const [memory, setMemory] = useState<MemoryItem[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [engine, setEngine] = useState<{ configured: boolean; model: string | null } | "offline" | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const personal = data.source === "personal";

  useEffect(() => {
    let cancelled = false;
    getStatus().then((status) => !cancelled && setEngine(status.coach)).catch(() => !cancelled && setEngine("offline"));
    void provider().getCoachMemory().then((m) => !cancelled && setMemory(m)).catch(() => {});
    // Conversations about personal data are kept in Summit's database; demo conversations are not saved.
    if (personal)
      void getCoachHistory()
        .then((history) => !cancelled && setMessages(history.map((m) => {
          const ev = m.evidence as { evidence?: Evidence[]; recommendations?: Recommendation[] } | Evidence[] | null;
          return { role: m.role, content: m.content, evidence: Array.isArray(ev) ? ev : ev?.evidence ?? [], recommendations: Array.isArray(ev) ? [] : ev?.recommendations ?? [], engine: m.engine, mode: m.mode };
        })))
        .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [personal]);
  useEffect(() => {
    void bottom.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [messages, busy]);

  const ask = async (text: string) => {
    const asked = text.trim();
    if (!asked || !analysis || busy) return;
    setQuestion("");
    setBusy(true);
    setMessages((list) => [...list, { role: "user", content: asked, evidence: [], recommendations: [], engine: null }]);
    try {
      const reply = await provider().askCoach(asked);
      setMessages((list) => [...list, { role: "coach", content: reply.answer, evidence: reply.evidence, recommendations: reply.recommendations, engine: reply.engine === "claude" ? reply.model : "rules", mode: reply.mode, notice: reply.notice }]);
      setMemory(await provider().getCoachMemory());
    } catch (error) {
      setMessages((list) => [...list, { role: "coach", content: error instanceof Error ? error.message : "The coach could not answer.", evidence: [], recommendations: [], engine: null, notice: "Error" }]);
    }
    setBusy(false);
  };
  const feedback = async (key: string, status: MemoryItem["status"]) => {
    const note = status === "rejected" ? window.prompt("Why not? (optional: the coach will take it into account)") ?? undefined : undefined;
    try {
      setMemory(await provider().coachFeedback(key, status, note));
    } catch {
      /* Unknown recommendation (not yet remembered). */
    }
  };
  const statusOf = (key: string) => memory.find((m) => m.key === key)?.status;
  const ai = engine && engine !== "offline" && engine.configured;
  return (
    <div className="space-y-6">
      <PageHeading title="Coach" subtitle="Knows your full history, your plan and what it told you before">
        <DateLabel date={analysis?.end ?? ""} />
      </PageHeading>
      <DataState {...data} empty={!analysis} emptyText="The coach needs training data. Sync Garmin in Settings, or switch to demo data to explore." />
      {analysis && (
        <div className="cols-wide">
          <section className="coach">
            <div className="coach-status">
              <span className={`coach-engine ${ai ? "coach-engine-ai" : ""}`}>{engine === null ? "Checking…" : ai ? `AI coach · ${engine.model}` : "Summit coach (rules)"}</span>
              <p>
                {ai
                  ? "Summit builds an evidence pack for each kind of question (daily, weekly, monthly, block, marathon, activity, recovery, plateau) from your stored analysis and coaching memory; Claude writes the answer from it."
                  : "Answers come from Summit's coaching engine: the right analysis for each kind of question, from your own data, with memory of what it advised before. Add ANTHROPIC_API_KEY to .env and restart for free-form AI answers."}
                {!personal && " Demo data: answers describe the synthetic athlete, and this conversation is not saved."}
              </p>
              {personal && messages.length > 0 && <button className="btn" onClick={() => void clearCoachHistory().then(() => setMessages([])).catch(() => {})}>Clear conversation</button>}
            </div>
            <div className="coach-modes">
              {MODES.map((m) => <button key={m.mode} className="chip" disabled={busy} onClick={() => void ask(m.question)}>{MODE_LABEL[m.mode]}</button>)}
            </div>
            <div className="coach-thread" aria-live="polite">
              {!messages.length && (
                <div className="coach-empty">
                  <h2>What would you like to know?</h2>
                  <p>Pick a kind of analysis above, a question below, or ask in your own words.</p>
                </div>
              )}
              {messages.map((message, index) => (
                <div key={index} className={`coach-message coach-${message.role}`}>
                  {message.role === "user" ? <p>{message.content}</p> : <RichText text={message.content} />}
                  {message.role === "coach" && message.recommendations.filter((r) => !r.key.startsWith("session:") && !r.key.startsWith("activity:")).length > 0 && (
                    <div className="rows" style={{ marginTop: 8 }}>
                      {message.recommendations.filter((r) => !r.key.startsWith("session:") && !r.key.startsWith("activity:")).map((r) => (
                        <div key={r.key} className="effect">
                          <p>{r.text}</p>
                          <div className="rec-actions">
                            {statusOf(r.key) && statusOf(r.key) !== "open" ? <span className="pill">{STATUS_LABEL[statusOf(r.key)!]}</span> : null}
                            <button className="btn" onClick={() => void feedback(r.key, "accepted")}>I'll do this</button>
                            <button className="btn" onClick={() => void feedback(r.key, "rejected")}>Not for me</button>
                            <button className="btn" onClick={() => void feedback(r.key, "done")}>Already done</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {message.role === "coach" && (
                    <footer>
                      {message.mode && <span className="pill pill-accent">{MODE_LABEL[message.mode as CoachMode] ?? message.mode}</span>}
                      <span>{message.engine && message.engine !== "rules" ? `Claude (${message.engine})` : "Summit coaching engine"}</span>
                      {message.notice && <span className="coach-notice">{message.notice}</span>}
                      {message.evidence.length > 0 && (
                        <details>
                          <summary>Data behind this answer ({message.evidence.length})</summary>
                          <EvidenceList evidence={message.evidence} />
                        </details>
                      )}
                    </footer>
                  )}
                </div>
              ))}
              {busy && <div className="coach-message coach-coach coach-thinking">Looking at your data…</div>}
              <div ref={bottom} />
            </div>
            <div className="coach-suggestions">
              {SUGGESTED_QUESTIONS.map((suggestion) => <button key={suggestion} className="chip" disabled={busy} onClick={() => void ask(suggestion)}>{suggestion}</button>)}
            </div>
            <form className="coach-input" onSubmit={(event) => { event.preventDefault(); void ask(question); }}>
              <input aria-label="Ask the coach" placeholder="Ask about your training…" value={question} maxLength={2000} onChange={(e) => setQuestion(e.target.value)} />
              <button className="btn btn-primary" disabled={busy || !question.trim()} aria-label="Send"><Send size={16} /></button>
            </form>
            <p className="chart-note">Training guidance, not medical advice. The coach cannot diagnose injuries; with pain or symptoms, stop and see a qualified professional.</p>
          </section>
          <Section title="Coaching memory" note="What the coach has recommended, and what you decided. It does not repeat rejected advice unless the problem gets worse, and follows up on what you accepted.">
            {memory.length ? (
              <div className="memory-list">
                {memory.map((m) => (
                  <div key={m.key} className="effect">
                    <header><span className="small muted">{m.area} · first {m.firstGiven}{m.times > 1 ? ` · ${m.times}×` : ""}</span><span className={`pill ${m.status === "accepted" || m.status === "done" ? "pill-good" : m.status === "rejected" ? "pill-bad" : ""}`}>{STATUS_LABEL[m.status]}</span></header>
                    <p>{m.text}</p>
                    {m.note && <p className="muted small">Your note: {m.note}</p>}
                    <div className="rec-actions">
                      {(["accepted", "rejected", "done", "open"] as const).filter((s) => s !== m.status).map((s) => <button key={s} className="btn" onClick={() => void feedback(m.key, s)}>{s === "open" ? "Reopen" : s === "accepted" ? "Accept" : s === "rejected" ? "Reject" : "Done"}</button>)}
                    </div>
                  </div>
                ))}
              </div>
            ) : <p className="muted small">Nothing yet. Recommendations from your conversations appear here.</p>}
          </Section>
        </div>
      )}
    </div>
  );
}
