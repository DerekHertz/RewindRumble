import React from "react";
import type { ToyHatId } from "@rewind-rumble/protocol";
import {
  ArcadeButton,
  ArcadeInput,
  ArcadeModal,
  ArcadeProgressBar,
  ArcadeTabs,
  ArcadeTextarea,
  ChoiceGrid,
  Icons,
  StepperDial,
  StickerAvatar,
  ToastBanner,
  TOY_COLOR_IDS,
  ToyBadge,
  ToyCard,
  useArcadeSfx,
  type ArcadeVariant,
  type AvatarStatus,
  type ToastTone,
} from "../index";
import { FAMILY } from "./demo";

const VARIANTS: ArcadeVariant[] = ["coral", "sunbeam", "mint", "sky", "lavender", "neutral"];
const EXTRA: ArcadeVariant[] = ["peach", "berry", "tangerine"];

export function Buttons() {
  const [loading, setLoading] = React.useState<string | null>(null);
  return (
    <div className="g-stack">
      <ToyCard padding="lg">
        <div className="g-btn-matrix">
          <span />
          <span className="rr-caption">Rest</span>
          <span className="rr-caption">Selected</span>
          <span className="rr-caption">Locked in</span>
          <span className="rr-caption">Loading</span>
          <span className="rr-caption">Disabled</span>
          {VARIANTS.map((v) => (
            <React.Fragment key={v}>
              <code className="g-btn-matrix__name">{v}</code>
              <ArcadeButton variant={v} sfx="click">
                Press me
              </ArcadeButton>
              <ArcadeButton variant={v} selected sfx="click">
                Picked
              </ArcadeButton>
              <ArcadeButton variant={v} locked>
                Locked
              </ArcadeButton>
              <ArcadeButton variant={v} loading>
                Sending
              </ArcadeButton>
              <ArcadeButton variant={v} disabled>
                Wait…
              </ArcadeButton>
            </React.Fragment>
          ))}
        </div>
      </ToyCard>

      <ToyCard title="Sizes" padding="lg">
        <div className="g-row g-wrap" style={{ alignItems: "flex-end" }}>
          <ArcadeButton size="sm" variant="sky" sfx="click">
            Small · 56
          </ArcadeButton>
          <ArcadeButton size="md" variant="mint" sfx="click">
            Medium · 64
          </ArcadeButton>
          <ArcadeButton size="lg" variant="sunbeam" sfx="pop">
            Large · 76
          </ArcadeButton>
          <ArcadeButton size="xl" variant="coral" sfx="success" icon={<Icons.Star />}>
            Hero · 92
          </ArcadeButton>
        </div>
        <p className="g-small g-muted">Every size clears the 56px grandparent minimum. Primary choices use lg or xl.</p>
      </ToyCard>

      <ToyCard title="Player colours & icons" padding="lg">
        <div className="g-row g-wrap">
          {EXTRA.map((v) => (
            <ArcadeButton key={v} variant={v} sfx="click">
              {v}
            </ArcadeButton>
          ))}
          <ArcadeButton variant="neutral" icon={<Icons.Plus />} sfx="pop">
            Add photo
          </ArcadeButton>
          <ArcadeButton variant="mint" iconEnd={<Icons.Check />} sfx="success">
            Done
          </ArcadeButton>
          <ArcadeButton
            variant="sky"
            loading={loading === "save"}
            sfx="click"
            onClick={() => {
              setLoading("save");
              window.setTimeout(() => setLoading(null), 1600);
            }}
          >
            Try loading
          </ArcadeButton>
        </div>
        <div style={{ marginTop: 20 }}>
          <ArcadeButton fullWidth size="xl" variant="coral" sfx="fanfare">
            Start the party!
          </ArcadeButton>
        </div>
      </ToyCard>
    </div>
  );
}

const HATS: ToyHatId[] = ["crown", "beanie", "chef", "cone", "party", "sunglasses", "cat-ears", "none"];
const STATUSES: AvatarStatus[] = ["ready", "thinking", "offline", "winner"];

export function CardsBadgesAvatars() {
  return (
    <div className="g-stack">
      <div className="g-grid g-grid--3">
        <ToyCard>
          <h3 className="rr-title-3" style={{ margin: 0 }}>
            Plain toy card
          </h3>
          <p className="g-muted" style={{ marginBottom: 0 }}>
            White face, cream block lip. The default container on phones.
          </p>
        </ToyCard>
        <ToyCard accent="sky" title="Chat stats" titleIcon={<Icons.Info />} sticker="NEW">
          <p style={{ margin: 0 }}>
            Coloured header stripe, matching block lip, die-cut corner sticker.
          </p>
        </ToyCard>
        <ToyCard tone="stage" accent="sunbeam" title="On the TV" sticker="+3">
          <p style={{ margin: 0 }}>Twilight tone for stage moments.</p>
        </ToyCard>
      </div>

      <ToyCard title="Badges" padding="lg">
        <div className="g-row g-wrap">
          {VARIANTS.map((v) => (
            <ToyBadge key={v} variant={v}>
              {v}
            </ToyBadge>
          ))}
        </div>
        <div className="g-row g-wrap" style={{ marginTop: 14 }}>
          <ToyBadge appearance="soft" variant="mint" icon={<Icons.Check />}>
            Ready
          </ToyBadge>
          <ToyBadge appearance="soft" variant="sunbeam">
            Thinking…
          </ToyBadge>
          <ToyBadge appearance="soft" variant="coral" icon={<Icons.Alert />}>
            Disconnected
          </ToyBadge>
          <ToyBadge size="sm" variant="lavender">
            Round 3
          </ToyBadge>
          <ToyBadge size="lg" sticker variant="sunbeam" icon={<Icons.Star />}>
            MVP
          </ToyBadge>
          <ToyBadge sticker variant="coral">
            HOT TAKE
          </ToyBadge>
        </div>
      </ToyCard>

      <ToyCard title="Sticker avatars" padding="lg">
        <div className="g-row g-wrap g-avatars">
          {HATS.map((hat, i) => (
            <StickerAvatar
              key={hat}
              name={FAMILY[i]!.name}
              color={TOY_COLOR_IDS[i]}
              hat={hat}
              size={84}
              tilt
              showName
            />
          ))}
        </div>
        <div className="g-row g-wrap g-avatars" style={{ marginTop: 28 }}>
          {STATUSES.map((status, i) => (
            <div key={status} className="g-col-center">
              <StickerAvatar name={FAMILY[i + 2]!.name} color={FAMILY[i + 2]!.color} status={status} size={72} />
              <code className="g-small">{status}</code>
            </div>
          ))}
          <div className="g-col-center">
            <StickerAvatar name="Leo" color="peach" size={72} badge="3" hat="party" />
            <code className="g-small">badge</code>
          </div>
          <div className="g-col-center">
            <StickerAvatar name="Maya" color="sunbeam" size={44} />
            <code className="g-small">44px</code>
          </div>
          <div className="g-col-center">
            <StickerAvatar name="Grandma Jo" color="lavender" size={140} hat="crown" status="winner" badge="1st" />
            <code className="g-small">140px</code>
          </div>
        </div>
      </ToyCard>
    </div>
  );
}

const TOASTS: Array<{ tone: ToastTone; title: string; description: string }> = [
  { tone: "success", title: "Answer locked in!", description: "Sit tight, waiting on 3 more players." },
  { tone: "info", title: "Uncle Ray joined", description: "Scanned the QR code from the TV." },
  { tone: "warning", title: "10 seconds left", description: "Pick fast!" },
  { tone: "error", title: "Lost connection", description: "Trying to reconnect to the TV…" },
];

export function Toasts() {
  const { play } = useArcadeSfx();
  const [live, setLive] = React.useState<Array<{ key: number; i: number }>>([]);
  return (
    <div className="g-grid g-grid--2">
      <div className="g-stack g-stack--tight">
        {TOASTS.map((t) => (
          <ToastBanner key={t.tone} {...t} />
        ))}
      </div>
      <div className="g-stack g-stack--tight">
        <ArcadeButton
          variant="sunbeam"
          size="lg"
          fullWidth
          onClick={() => {
            const i = Math.floor(Math.random() * TOASTS.length);
            play(TOASTS[i]!.tone === "success" ? "success" : TOASTS[i]!.tone === "error" ? "boing" : "pop");
            setLive((l) => [{ key: Date.now(), i }, ...l].slice(0, 3));
          }}
        >
          Pop a toast
        </ArcadeButton>
        {live.map((t) => (
          <ToastBanner
            key={t.key}
            {...TOASTS[t.i]!}
            onDismiss={() => setLive((l) => l.filter((x) => x.key !== t.key))}
          />
        ))}
        <ToastBanner
          tone="info"
          title="Grandpa Lou wants a rematch"
          action={
            <ArcadeButton size="sm" variant="mint">
              OK!
            </ArcadeButton>
          }
        />
      </div>
    </div>
  );
}

export function GamePrimitives() {
  const [guess, setGuess] = React.useState(120);
  const [locked, setLocked] = React.useState(false);
  const [pick, setPick] = React.useState<string | null>(null);
  const [pickLocked, setPickLocked] = React.useState(false);
  const [revealed, setRevealed] = React.useState(false);
  const [tab, setTab] = React.useState("photos");
  const [modal, setModal] = React.useState(false);
  const [name, setName] = React.useState("");
  const [progress, setProgress] = React.useState(1);
  const { play } = useArcadeSfx();

  React.useEffect(() => {
    const id = window.setInterval(() => setProgress((p) => (p <= 0 ? 1 : Math.max(0, p - 0.02))), 200);
    return () => window.clearInterval(id);
  }, []);

  const options = FAMILY.map((p) => ({
    id: p.id,
    label: p.name,
    variant: p.color,
    icon: <StickerAvatar name={p.name} color={p.color} hat={p.hat} size={40} />,
  }));

  return (
    <div className="g-stack">
      <div className="g-grid g-grid--2">
        <ToyCard title="StepperDial — Over / Under" accent="sky" padding="lg">
          <StepperDial
            label="How many voice notes did Grandpa Lou send this year?"
            value={guess}
            onChange={setGuess}
            min={0}
            max={1000}
            step={5}
            unit="voice notes"
            locked={locked}
          />
          <div style={{ marginTop: 20 }}>
            <ArcadeButton
              fullWidth
              size="lg"
              variant={locked ? "neutral" : "mint"}
              sfx={locked ? "click" : "success"}
              onClick={() => setLocked((l) => !l)}
            >
              {locked ? "Change my guess" : "Lock it in"}
            </ArcadeButton>
          </div>
        </ToyCard>

        <ToyCard title="Inputs" accent="lavender" padding="lg">
          <div className="g-stack g-stack--tight">
            <ArcadeInput label="Your name" placeholder="e.g. Grandma Jo" value={name} onChange={(e) => setName(e.target.value)} />
            <ArcadeInput label="Room code" placeholder="ABCD" maxLength={4} hint="It's on the TV screen" />
            <ArcadeTextarea label="Caption your photo" placeholder="What's happening here?" maxLength={140} hint="Keep it short and sweet" />
            <ArcadeInput label="Broken field" defaultValue="Wrong!" error="Room code must be 4 letters" />
          </div>
        </ToyCard>
      </div>

      <ToyCard title="ChoiceGrid — 2 × 5 family picker" accent="coral" padding="lg">
        <p className="rr-title-3" style={{ marginTop: 0 }}>
          Who sent “I’m outside, come open the door” 47 times?
        </p>
        <ChoiceGrid
          options={options}
          value={pick}
          onChange={(id) => setPick(id)}
          locked={pickLocked}
          correctId={revealed ? "lou" : null}
          label="Pick a family member"
        />
        <div className="g-row g-wrap" style={{ marginTop: 20 }}>
          <ArcadeButton
            size="lg"
            variant="mint"
            disabled={!pick || pickLocked}
            sfx="success"
            onClick={() => setPickLocked(true)}
          >
            Lock in answer
          </ArcadeButton>
          <ArcadeButton
            size="lg"
            variant="sunbeam"
            disabled={!pickLocked || revealed}
            onClick={() => {
              setRevealed(true);
              play(pick === "lou" ? "fanfare" : "boing");
            }}
          >
            Reveal
          </ArcadeButton>
          <ArcadeButton
            size="lg"
            variant="neutral"
            sfx="click"
            onClick={() => {
              setPick(null);
              setPickLocked(false);
              setRevealed(false);
            }}
          >
            Reset
          </ArcadeButton>
        </div>
      </ToyCard>

      <div className="g-grid g-grid--2">
        <ToyCard title="Tabs, progress & modal" accent="mint" padding="lg">
          <div className="g-stack g-stack--tight">
            <ArcadeTabs
              fullWidth
              value={tab}
              onChange={setTab}
              label="Submission type"
              tabs={[
                { id: "photos", label: "Photos", badge: 4 },
                { id: "chats", label: "Chats" },
                { id: "trivia", label: "Trivia" },
              ]}
            />
            <ArcadeTabs
              size="md"
              variant="sky"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: "photos", label: "Photos" },
                { id: "chats", label: "Chats" },
                { id: "trivia", label: "Trivia" },
                { id: "locked", label: "Bonus", disabled: true },
              ]}
            />
            <ArcadeProgressBar label="Round" valueLabel="3 / 10" value={3} max={10} segments={10} variant="lavender" striped={false} />
            <ArcadeProgressBar label="Uploading photos" valueLabel value={68} variant="mint" />
            <ArcadeProgressBar label="Time left" valueLabel={`${Math.ceil(progress * 20)}s`} value={progress} max={1} warnBelow={0.25} size="lg" />
            <ArcadeButton variant="lavender" size="lg" onClick={() => setModal(true)}>
              Open modal
            </ArcadeButton>
          </div>
        </ToyCard>
        <ToyCard title="Why these primitives" padding="lg">
          <ul className="g-list">
            <li>
              <strong>StepperDial</strong> — hold <Icons.Plus /> to accelerate (×5 after 1s, ×10 after 2.5s). Slider for big jumps,
              clicks rise in pitch as the number grows.
            </li>
            <li>
              <strong>ChoiceGrid</strong> — 76px tiles in each player’s own colour (or auto-cycled). Locked answers fade the rest, the
              reveal stamps ★ / ✗ stickers.
            </li>
            <li>
              <strong>Inputs</strong> — 64px fields, 22px text, a yellow + ink focus ring nobody can miss.
            </li>
            <li>
              <strong>Modal</strong> — native &lt;dialog&gt;, so Esc, focus trapping and TV remotes work for free.
            </li>
          </ul>
        </ToyCard>
      </div>

      <ArcadeModal
        open={modal}
        onClose={() => setModal(false)}
        title="Leave the game?"
        accent="coral"
        footer={
          <>
            <ArcadeButton variant="neutral" size="lg" onClick={() => setModal(false)}>
              Stay
            </ArcadeButton>
            <ArcadeButton variant="coral" size="lg" sfx="toot" onClick={() => setModal(false)}>
              Leave
            </ArcadeButton>
          </>
        }
      >
        <p className="rr-body-lg" style={{ margin: 0 }}>
          Your points are saved. You can rejoin by scanning the QR code on the TV again.
        </p>
      </ArcadeModal>
    </div>
  );
}
