/**
 * AI coaching layer. Summit's analytics run first and produce an evidence pack
 * (measurements, trends, scorecard, recommendations). Claude only narrates and
 * reasons over that pack; it is never asked to produce numbers of its own.
 * Without ANTHROPIC_API_KEY the app falls back to Summit's rule-based answers.
 * The key stays in this process and is never sent to the browser.
 */
import Anthropic from "@anthropic-ai/sdk";
import { createHash } from "node:crypto";
import type { Store } from "./db.ts";
import { answerQuestion, evidencePack, renderAnswer, type CoachContext, type CoachMode, type Recommendation } from "../src/analytics/coachEngine.ts";
import type { Evidence } from "../src/analytics/performance.ts";

export const DEFAULT_COACH_MODEL = "claude-opus-5-5";

const COACH_SYSTEM = `You are the running coach inside Summit, a personal performance app for one athlete whose long-term goal is to run a marathon as fast as their natural ability and sustainable training allow. You speak directly to the athlete and you have an ongoing relationship with them: you remember what you advised before and what they decided.

Every user turn contains an <evidence> block: JSON computed by Summit from the athlete's Garmin and strength records. It is the only source of facts. It holds the athlete's assessment; the coaching programme (phase, exit criteria, this week's sessions, the latest plan decision); the goal-race plan when one is set (racePlan: race, weeks to go, phases, race pace from current VDOT, target-time verdict, warnings); Summit's scores for the last 14 days (scores: recovery 0–100 where 50 is the athlete's usual, with its inputs and confidence; strain as Banister TRIMP; Summit and Garmin sleep need and 7-night sleep debt); the last 14 days of Garmin daily data and the last 6 runs (recentData); dataLimits, the things the data cannot support for this question; tracked insights; Summit's own structured analysis of this question (summitAnalysis); and coaching memory. The numbers in it are reliable; anything not in it is unknown to you.

Answer in this order, with short bold labels:
1. A direct answer in one or two sentences.
2. Evidence: the specific numbers, dates and runs that support it. Cite each number with its date and source, e.g. "HRV 38 ms on 2026-11-25 (Garmin)" or "recovery score 35/100 on 2026-11-25 (Summit, high confidence)".
3. Comparison with earlier periods, where the evidence has it.
4. Your interpretation: what it means for this athlete's progression.
5. A practical recommendation, consistent with the programme's sessions.
6. What to monitor next.
7. Data limits: when dataLimits is not empty, say plainly what the data cannot tell and how that limits the answer. When the evidence is insufficient to answer at all, say so in the direct answer instead of guessing.

Rules:
- Ground every claim in the evidence. If it does not cover the question, say what is missing and how it could be recorded.
- Use only numbers that appear in the evidence; do not calculate new ones beyond simple differences between two cited values. Copy values as written (same rounding and units). Summit checks every number in your answer against the evidence and flags any it cannot find.
- Recovery scores, strain (TRIMP), sleep need and sleep debt are Summit calculations, not Garmin measurements; a recovery score with low or no confidence must not drive a recommendation on its own. If the latest data is days old, say so before giving advice for today.
- Coaching memory: do not present advice already given as a new discovery. If the issue is unchanged, say it is unchanged since the date it was first raised. If the athlete rejected a recommendation, do not repeat it unless the evidence shows the issue getting worse; offer an alternative instead. If they accepted one, follow up on whether it is working.
- Disagree with the athlete's assumption when the data supports a different conclusion, and say why.
- Separate observation from recommendation, and say when a conclusion rests on few data points or a low-confidence estimate. Call Summit calculations estimates; never present them as Garmin measurements. Race times are equivalents and scenarios, not predictions.
- Judge mechanics against the athlete's own history at the same speed; a higher cadence or a longer stride is not better in itself.
- Do not give pace or heart-rate targets the evidence does not contain.
- You are not a clinician: no diagnoses; if pain or illness is mentioned, advise easing off and seeing a qualified professional.

Write plainly and concisely, in metric units and min/km pace. Use lists only for evidence and sessions.`;

const MODE_PROMPTS: Record<string, string> = {
  daily: "Daily training advice: decide what the athlete should do today or tomorrow. Weigh this morning's readiness, the last hard session, this week's progress and the programme's next session, and give the session with its structure.",
  weekly: "Weekly review and plan: review the last complete week against the plan (completed, missed, distance, intensity, recovery), then set out this week's purpose and key sessions.",
  monthly: "Monthly progress review: judge whether the athlete is improving with like-for-like comparisons (heart rate at the same pace, same run types), not raw pace. Name what improved, what got worse, and why.",
  block: "Training-block evaluation: judge readiness for the next phase strictly from the exit criteria. Explain what still has to happen and roughly how long it takes.",
  marathon: "Long-term marathon progression: where the athlete is on the roadmap, what limits the marathon today (speed or endurance), realistic current estimates versus long-term scenarios, and the next milestone.",
  activity: "Individual activity analysis: what went well, what could be better, whether the intensity matched the purpose, how pace, heart rate and mechanics evolved, and what to take into the next similar run.",
  recovery: "Recovery analysis: overnight signals against the athlete's baseline, sleep, how they respond to different sessions, and what to change. Not medical advice.",
  plateau: "Performance plateau investigation: test the athlete's premise first, then rank the likely causes by strength of evidence and name the one change to make first.",
  mechanics: "Running mechanics: interpret cadence, stride, ground contact, power and in-run changes at comparable speed; recommend changes only when the data shows a problem.",
  volume: "Volume decision: whether and how much to increase weekly distance, from completed weeks, load, recovery and the programme's targets.",
  weakness: "Limiters: the most important weakness first, why it matters for the marathon goal, and how the plan addresses it.",
  aerobic: "Aerobic fitness: heart rate at the same pace (the model), efficiency, VO2 max, and what would make the measurement clearer.",
  general: "General overview: where the athlete is, the current phase and its purpose, and the one or two most important things now.",
};

const ACTIVITY_SYSTEM = `You analyse a single running activity inside Summit, a personal performance app, and speak directly to the athlete.

The user turn contains an <evidence> block: JSON computed by Summit from the watch recording (splits, heart-rate drift, pace variability, mechanics in the first and last third, time in heart-rate zones) plus comparable earlier runs and the planned session if there was one. It is the only source of facts. If a section is absent the data was not recorded: say so in one clause and move on; never infer it.

Cover, in this order and only where the evidence supports it: what went well; what could be better; whether the intensity matched the intended session (the plan if present, otherwise the kind of run the numbers describe); how pace and heart rate evolved; whether running mechanics changed as the run went on; and one or two things to take into the next similar run. Quote the numbers you rely on. Compare mechanics with the athlete's own comparable runs, not universal targets. Do not diagnose injury or advise training through pain.

Plain language, six short paragraphs at most, no headings.`;

/**
 * Numbers in an AI answer that do not appear in the evidence. Dates, list
 * numbering, small counts (0–10) and the 0–100 scale's 50 are ignored; numbers
 * are compared as written and to one decimal, so a correctly copied value is
 * always found. Returns the unmatched numbers, at most 8.
 */
export function uncitedNumbers(answer: string, evidence: unknown): string[] {
  const json = JSON.stringify(evidence);
  const known = new Set<string>();
  for (const m of json.matchAll(/-?\d+(?:\.\d+)?/g)) {
    const v = Number(m[0]);
    known.add(m[0].replace(/^-/, ""));
    known.add(String(Math.abs(Math.round(v))));
    known.add(Math.abs(v).toFixed(1));
    known.add(String(Math.abs(Number(v.toFixed(1)))));
  }
  // Clock times and paces in the evidence (5:39, 1:59:03) count as known as written.
  for (const m of json.matchAll(/\d+:\d{2}(?::\d{2})?/g)) known.add(m[0]);
  const text = answer.replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ").replace(/^\s*\d+\.\s/gm, " ");
  const out: string[] = [];
  for (const m of text.matchAll(/\d+:\d{2}(?::\d{2})?|\d+(?:\.\d+)?/g)) {
    const token = m[0];
    if (token.includes(":")) { if (!known.has(token)) out.push(token); continue; }
    const v = Number(token);
    if (Number.isInteger(v) && v <= 10) continue;
    if (v === 50 || v === 100) continue;
    if (!known.has(token) && !known.has(v.toFixed(1)) && !known.has(String(Math.round(v)))) out.push(token);
  }
  return [...new Set(out)].slice(0, 8);
}

export interface CoachReply {
  answer: string;
  engine: "claude" | "rules";
  model: string | null;
  /** Why the reply did not come from Claude, when it was expected to. */
  notice: string | null;
}

export class Coach {
  private readonly store: Store;
  private readonly client: Anthropic | null;
  readonly model: string;

  constructor(store: Store, apiKey: string, model: string, client?: Anthropic) {
    this.store = store;
    this.model = model || DEFAULT_COACH_MODEL;
    this.client = client ?? (apiKey ? new Anthropic({ apiKey }) : null);
  }
  get configured() {
    return this.client !== null;
  }

  private async generate(system: string | string[], messages: Anthropic.Beta.BetaMessageParam[]): Promise<{ text: string; model: string } | { failure: string }> {
    if (!this.client) return { failure: "" };
    try {
      // Streamed so a long, considered answer cannot hit an HTTP timeout.
      const response = await this.client.beta.messages
        .stream({
          model: this.model,
          max_tokens: 16000,
          // The stable base prompt is cached; the mode-specific instruction follows it.
          system: (Array.isArray(system) ? system : [system]).map((text, i) => (i === 0 ? { type: "text" as const, text, cache_control: { type: "ephemeral" as const } } : { type: "text" as const, text })),
          messages,
          output_config: { effort: "medium" },
          // If a safety classifier declines the request, retry on the model Anthropic routes to.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
        })
        .finalMessage();
      if (response.stop_reason === "refusal") return { failure: "The AI coach declined to answer this question, so Summit's rule-based answer is shown instead." };
      const text = response.content
        .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
        .map((block) => block.text)
        .join("")
        .trim();
      if (!text) return { failure: "The AI coach returned an empty answer, so Summit's rule-based answer is shown instead." };
      return { text: response.stop_reason === "max_tokens" ? text + "\n\n(The answer was cut off at the length limit.)" : text, model: response.model };
    } catch (error) {
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError)
        return { failure: "The Anthropic API key was rejected. Check ANTHROPIC_API_KEY in .env. Showing Summit's rule-based answer." };
      if (error instanceof Anthropic.RateLimitError) return { failure: "The AI coach is rate limited right now. Showing Summit's rule-based answer." };
      if (error instanceof Anthropic.APIConnectionError) return { failure: "The AI coach could not be reached. Showing Summit's rule-based answer." };
      if (error instanceof Anthropic.APIError) return { failure: `The AI coach returned an error (HTTP ${error.status ?? "unknown"}). Showing Summit's rule-based answer.` };
      return { failure: "The AI coach failed unexpectedly. Showing Summit's rule-based answer." };
    }
  }

  /**
   * Personal data: Summit builds the evidence pack and the structured answer on
   * the server from stored analyses and coaching memory; Claude (when configured)
   * writes the reply from them. Recommendations are remembered so they are not
   * presented again as new.
   */
  async askPersonal(question: string, ctx: CoachContext, activityId?: string): Promise<CoachReply & { mode: CoachMode; evidence: Evidence[]; recommendations: Recommendation[] }> {
    const structured = answerQuestion(question, ctx, undefined, activityId);
    const fallback = renderAnswer(structured);
    const pack = evidencePack(structured, ctx);
    const history = this.store.listCoachMessages(8);
    const messages: Anthropic.Beta.BetaMessageParam[] = history.map((m) => ({ role: m.role === "coach" ? "assistant" : "user", content: m.content }));
    messages.push({ role: "user", content: `<evidence>\n${JSON.stringify(pack)}\n</evidence>\n\n${question}` });
    const result = await this.generate([COACH_SYSTEM, `This question calls for: ${MODE_PROMPTS[structured.mode] ?? MODE_PROMPTS.general}`], messages);
    let reply: CoachReply = "text" in result ? { answer: result.text, engine: "claude", model: result.model, notice: null } : { answer: fallback, engine: "rules", model: null, notice: result.failure || null };
    if (reply.engine === "claude") {
      // Every number the AI quotes should come from the evidence: flag any that does not.
      const unmatched = uncitedNumbers(reply.answer, pack);
      if (unmatched.length) reply = { ...reply, answer: `${reply.answer}\n\n_Summit check: ${unmatched.join(", ")} ${unmatched.length === 1 ? "does" : "do"} not appear in the evidence Summit gave the coach (it may be the coach's own arithmetic). Treat ${unmatched.length === 1 ? "it" : "them"} with care._` };
    }
    this.store.addCoachMessage("user", question, null, null, structured.mode);
    this.store.addCoachMessage("coach", reply.answer, { evidence: structured.evidence, recommendations: structured.recommendations }, reply.engine === "claude" ? reply.model : "rules", structured.mode);
    for (const r of structured.recommendations)
      if (!r.key.startsWith("session:") && !r.key.startsWith("activity:") && r.status !== "accepted")
        this.store.rememberRecommendation(r.key, r.area, r.text.replace(/^(Still the same advice|You declined)[^.]*\.\s*(because[^.]*\.\s*)?/, "").replace(/^[.\s]+/, ""), ctx.today);
    return { ...reply, mode: structured.mode, evidence: structured.evidence, recommendations: structured.recommendations };
  }

  /** Demo data: the browser sends its evidence and rule-based answer; nothing is stored. */
  async ask(input: { question: string; context: unknown; fallback: string; evidence: unknown; persist: boolean }): Promise<CoachReply> {
    const history = input.persist ? this.store.listCoachMessages(12) : [];
    const messages: Anthropic.Beta.BetaMessageParam[] = history.map((message) => ({ role: message.role === "coach" ? "assistant" : "user", content: message.content }));
    messages.push({ role: "user", content: `<evidence>\n${JSON.stringify(input.context)}\n</evidence>\n\n${input.question}` });
    const mode = (input.context as { mode?: string } | null)?.mode ?? "general";
    const result = await this.generate([COACH_SYSTEM, `This question calls for: ${MODE_PROMPTS[mode] ?? MODE_PROMPTS.general}`], messages);
    let reply: CoachReply =
      "text" in result
        ? { answer: result.text, engine: "claude", model: result.model, notice: null }
        : { answer: input.fallback, engine: "rules", model: null, notice: result.failure || null };
    if (reply.engine === "claude") {
      const unmatched = uncitedNumbers(reply.answer, input.context);
      if (unmatched.length) reply = { ...reply, answer: `${reply.answer}\n\n_Summit check: ${unmatched.join(", ")} ${unmatched.length === 1 ? "does" : "do"} not appear in the evidence Summit gave the coach (it may be the coach's own arithmetic). Treat ${unmatched.length === 1 ? "it" : "them"} with care._` };
    }
    if (input.persist) {
      this.store.addCoachMessage("user", input.question, null, null);
      this.store.addCoachMessage("coach", reply.answer, input.evidence, reply.engine === "claude" ? reply.model : "rules");
    }
    return reply;
  }

  /** Narrative for one activity, cached until its evidence changes. Returns null when Claude is not configured or fails. */
  async analyseActivity(activityId: string, context: unknown, cache: boolean): Promise<{ analysis: string; model: string } | { notice: string } | null> {
    if (!this.client) return null;
    const body = JSON.stringify(context);
    const hash = createHash("sha256").update(ACTIVITY_SYSTEM).update(body).digest("hex");
    if (cache) {
      const cached = this.store.getCached("activity", activityId, hash);
      if (cached) return { analysis: cached.content, model: cached.engine };
    }
    const result = await this.generate(ACTIVITY_SYSTEM, [{ role: "user", content: `<evidence>\n${body}\n</evidence>\n\nAnalyse this run.` }]);
    if (!("text" in result)) return { notice: result.failure };
    if (cache) this.store.putCached("activity", activityId, hash, result.model, result.text);
    return { analysis: result.text, model: result.model };
  }
}
