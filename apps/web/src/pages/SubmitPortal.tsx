/**
 * /submit?invite=<token> — the personalised blind-drop portal family members open on their phones.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { ArcadeButton, MuteToggle, StickerAvatar, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { FamilyMember, FeudBoard, PromptSubmission, SentenceStarter, SubmissionItem, SubmitSessionResponse, SurveyAnswer } from "@rewind-rumble/protocol";
import { ApiError, friendlyError } from "../api/client";
import { BackendGate, useApi } from "../api/ApiProvider";
import { ChibiMaker } from "../components/ChibiMaker";
import { MediaDropStep } from "../components/submit/MediaDropStep";
import { PromptsStep } from "../components/submit/PromptsStep";
import { FeudPitchCard } from "../components/submit/FeudPitchCard";
import { SentencePitchCard } from "../components/submit/SentencePitchCard";
import { SurveyStep, surveyStepMeta } from "../components/submit/SurveyStep";

type Step = "toy" | "drops" | "prompts" | "survey" | "done";

const STEPS: Array<{ id: Exclude<Step, "done">; n: number; label: string; emoji: string }> = [
  { id: "toy", n: 1, label: "Make Your Toy", emoji: "🧸" },
  { id: "drops", n: 2, label: "Drop Photos & Videos", emoji: "📸" },
  { id: "prompts", n: 3, label: "Quick Prompts", emoji: "💬" },
  { id: "survey", n: 4, label: "Unhinged Survey", emoji: "🔥" },
];

export { surveyStepMeta };

export default function SubmitPortalPage() {
  return (
    <BackendGate audience="family">
      <SubmitPortal />
    </BackendGate>
  );
}

type LoadState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "invalid" }
  | { status: "error"; message: string }
  | { status: "ready"; session: SubmitSessionResponse };

function SubmitPortal() {
  const api = useApi();
  const [params, setParams] = useSearchParams();
  const token = params.get("invite")?.trim() ?? "";
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);

  // Demo Mode with no invite: jump straight into the first demo family member's portal.
  useEffect(() => {
    if (token || api.kind !== "demo") return;
    api.gm.getOverview().then((o) => {
      const first = o.invites.find((i) => !i.revoked);
      if (first) {
        const next = new URLSearchParams(params);
        next.set("invite", first.token);
        setParams(next, { replace: true });
      } else setLoad({ status: "missing" });
    });
  }, [api, token, params, setParams]);

  useEffect(() => {
    if (!token) {
      setLoad(api.kind === "demo" ? { status: "loading" } : { status: "missing" });
      return;
    }
    let cancelled = false;
    setLoad({ status: "loading" });
    api.submit
      .getSession(token)
      .then((session) => !cancelled && setLoad({ status: "ready", session }))
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError && (e.status === 404 || e.status === 401 || e.status === 403)) {
          setLoad({ status: "invalid" });
        } else setLoad({ status: "error", message: friendlyError(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [api, token, attempt]);

  if (load.status === "loading") {
    return (
      <div className="rr-center-screen" aria-busy="true">
        <div className="rr-spinner" aria-hidden />
        <p className="rr-muted">Opening your personal drop box…</p>
      </div>
    );
  }
  if (load.status === "missing" || load.status === "invalid") {
    return (
      <FriendlyProblem
        emoji={load.status === "missing" ? "🔗" : "🗝️"}
        title={load.status === "missing" ? "Oops — this link is missing a piece" : "This link doesn't open anymore"}
        body={
          load.status === "missing"
            ? "Please open the exact link that was texted to you. If you copied it, make sure the whole thing came along."
            : "It may have been replaced with a newer one. Ask the person running the game to send you a fresh link."
        }
      />
    );
  }
  if (load.status === "error") {
    return (
      <FriendlyProblem emoji="📶" title="Hmm, we couldn't load your page" body={load.message}>
        <ArcadeButton variant="sky" size="lg" fullWidth onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </ArcadeButton>
      </FriendlyProblem>
    );
  }
  return <Portal token={token} initial={load.session} />;
}

function FriendlyProblem({ emoji, title, body, children }: { emoji: string; title: string; body: string; children?: ReactNode }) {
  return (
    <div className="rr-center-screen">
      <ToyCard padding="lg" style={{ maxWidth: 440, textAlign: "center" }}>
        <div style={{ fontSize: 64 }} aria-hidden>
          {emoji}
        </div>
        <h1 className="rr-h2">{title}</h1>
        <p className="rr-muted" style={{ fontSize: 18 }}>
          {body}
        </p>
        {children}
      </ToyCard>
    </div>
  );
}

function Portal({ token, initial }: { token: string; initial: SubmitSessionResponse }) {
  const api = useApi();
  const { play } = useArcadeSfx();
  const [member, setMember] = useState<FamilyMember>(initial.member);
  const [media, setMedia] = useState<SubmissionItem[]>(initial.myMedia);
  const [prompts, setPrompts] = useState<PromptSubmission[]>(initial.myPrompts);
  const [surveyAnswers, setSurveyAnswers] = useState<SurveyAnswer[]>(initial.mySurveyAnswers);
  const [feudPitches, setFeudPitches] = useState<FeudBoard[]>(initial.myFeudBoards ?? []);
  const [sentencePitches, setSentencePitches] = useState<SentenceStarter[]>(initial.mySentenceStarters ?? []);
  const [step, setStep] = useState<Step>("toy");
  const [toySaved, setToySaved] = useState(Boolean(initial.member.avatar.selfieUrl));
  const session = initial;
  const firstName = member.nickname || member.name;

  const go = (s: Step) => {
    setStep(s);
    play("click");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const surveyTotal = session.surveyQuestions.length;
  const surveyAnswered = session.surveyQuestions.filter((q) => surveyAnswers.some((a) => a.questionId === q.id)).length;
  const done: Record<Exclude<Step, "done">, boolean> = {
    toy: toySaved,
    drops: media.length > 0,
    prompts: prompts.length > 0,
    survey: surveyTotal > 0 && surveyAnswered === surveyTotal,
  };
  const surveyMeta = surveyStepMeta(session);
  const steps = STEPS.filter((s) => s.id !== "survey" || surveyTotal > 0).map((s) => (s.id === "survey" ? { ...s, label: surveyMeta.label, emoji: surveyMeta.emoji } : s));

  if (step === "done") {
    return (
      <main className="rr-page rr-narrow">
        <ToyCard padding="lg" className="rr-celebrate">
          <div className="rr-confetti" aria-hidden>
            🎉🎊🥳🎊🎉
          </div>
          <h1 className="rr-h1">You're in the {session.year} show! 🎉</h1>
          <p style={{ fontSize: 18 }}>
            Thanks, {firstName}! Your drops are locked in the vault. Nobody (not even your family) sees them until game
            night.
          </p>
          <div className="rr-row rr-wrap rr-center">
            <ToyBadge variant="sky">📸 {media.length} photo/video drop{media.length === 1 ? "" : "s"}</ToyBadge>
            <ToyBadge variant="lavender">💬 {prompts.length} prompt answer{prompts.length === 1 ? "" : "s"}</ToyBadge>
            <ToyBadge variant={toySaved ? "mint" : "neutral"}>🧸 Toy {toySaved ? "ready" : "uses a smiley"}</ToyBadge>
            {surveyTotal > 0 ? (
              <ToyBadge variant={done.survey ? "mint" : "coral"}>
                🔥 {surveyAnswered} / {surveyTotal} survey answers
              </ToyBadge>
            ) : null}
          </div>
          <p className="rr-muted">You can come back with the same link any time to add or remove drops.</p>
          <ArcadeButton variant="neutral" size="lg" fullWidth onClick={() => go("drops")}>
            ➕ Add more
          </ArcadeButton>
        </ToyCard>
      </main>
    );
  }

  const idx = steps.findIndex((s) => s.id === step);
  const next = steps[idx + 1];

  return (
    <main className="rr-page rr-narrow">
      <header className="rr-welcome">
        <StickerAvatar
          name={member.name}
          color={member.avatar.bodyColor}
          imageUrl={api.submit.selfieUrl(token, member)}
          size={64}
        />
        <div className="rr-welcome-text">
          <h1 className="rr-h1">
            Hey {firstName}! 👋 Ready to drop your {session.year} moments for Rewind Rumble?
          </h1>
        </div>
        <MuteToggle className="rr-mute-compact rr-welcome-mute" />
      </header>

      <nav className="rr-steps" aria-label="Steps" data-count={steps.length}>
        {steps.map((s) => (
          <button
            key={s.id}
            type="button"
            className="rr-step-pill"
            data-active={step === s.id}
            data-done={done[s.id]}
            aria-current={step === s.id ? "step" : undefined}
            onClick={() => go(s.id)}
          >
            <span className="rr-step-num" aria-hidden>
              {done[s.id] ? "✓" : s.n}
            </span>
            <span>
              {s.emoji} {s.label}
            </span>
            {s.id === "survey" ? (
              <span className="rr-step-count" aria-label={`${surveyAnswered} of ${surveyTotal} answered`}>
                {done.survey ? "✓ all done" : `${surveyAnswered}/${surveyTotal}`}
              </span>
            ) : null}
          </button>
        ))}
      </nav>

      <section className="rr-step-body">
        {step === "toy" ? (
          <ChibiMaker
            token={token}
            api={api.submit}
            member={member}
            onSaved={(m) => {
              setMember(m);
              setToySaved(true);
            }}
          />
        ) : null}
        {step === "drops" ? (
          <MediaDropStep token={token} api={api.submit} session={session} myMedia={media} onMediaChange={setMedia} />
        ) : null}
        {step === "prompts" ? (
          <>
            <PromptsStep token={token} api={api.submit} session={session} myPrompts={prompts} onPromptsChange={setPrompts} />
            <FeudPitchCard token={token} api={api.submit} pitches={feudPitches} onPitchesChange={setFeudPitches} />
            <SentencePitchCard token={token} api={api.submit} pitches={sentencePitches} onPitchesChange={setSentencePitches} />
          </>
        ) : null}
        {step === "survey" ? (
          <SurveyStep token={token} api={api.submit} session={session} answers={surveyAnswers} onAnswersChange={setSurveyAnswers} />
        ) : null}
      </section>

      <footer className="rr-step-footer">
        {next ? (
          <ArcadeButton variant="sky" size="xl" fullWidth onClick={() => go(next.id)}>
            Next: {next.emoji} {next.label} →
          </ArcadeButton>
        ) : null}
        <ArcadeButton variant={next ? "neutral" : "mint"} size="lg" fullWidth onClick={() => go("done")}>
          🎉 I'm all done!
        </ArcadeButton>
        <p className="rr-hint" style={{ textAlign: "center" }}>
          🔒 Blind drop: only you and the game host can see what you send.
        </p>
      </footer>
    </main>
  );
}
