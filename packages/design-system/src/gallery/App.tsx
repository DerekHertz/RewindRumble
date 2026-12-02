import React from "react";
import { IsometricStageSurface, MuteToggle, StickerAvatar, ToyBadge } from "../index";
import { Buttons, CardsBadgesAvatars, GamePrimitives, Toasts } from "./Components";
import { FAMILY } from "./demo";
import { Palette, ShapeAndMotion, Typography } from "./Foundations";
import { PhonePreview, Soundboard, TvPreview } from "./Previews";

const SECTIONS = [
  { id: "palette", title: "Palette", blurb: "Eight toy colours, each with a full ramp. Labels are always plum ink: it beats white on every colour." },
  { id: "type", title: "Typography", blurb: "Fredoka for anything you read from the couch, Nunito for sentences. 18px body minimum." },
  { id: "shape", title: "Shape, depth & motion", blurb: "Thick ink outlines, solid lips instead of blurry shadows, springy release." },
  { id: "buttons", title: "Arcade buttons", blurb: "The lip stays put and the face travels, so the tap target never moves under a finger." },
  { id: "cards", title: "Cards, badges & avatars", blurb: "Die-cut stickers with hats and status rings." },
  { id: "toasts", title: "Toasts", blurb: "Big, friendly, one idea at a time." },
  { id: "game", title: "Game primitives", blurb: "The building blocks for every round." },
  { id: "phone", title: "Phone controller · 390px", blurb: "What Grandma sees. Try picking someone and locking in." },
  { id: "tv", title: "TV stage · 1920×1080", blurb: "Twilight stage with the isometric floor, scaled to fit." },
  { id: "sound", title: "Soundboard", blurb: "Every effect is a tiny Web Audio synth. Tap away." },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

const CONTENT: Record<SectionId, React.ReactNode> = {
  palette: <Palette />,
  type: <Typography />,
  shape: <ShapeAndMotion />,
  buttons: <Buttons />,
  cards: <CardsBadgesAvatars />,
  toasts: <Toasts />,
  game: <GamePrimitives />,
  phone: <PhonePreview />,
  tv: <TvPreview />,
  sound: <Soundboard />,
};

export function App() {
  return (
    <>
      <IsometricStageSurface className="g-hero" spotlight="sunbeam">
        <div className="g-wrap-inner g-hero__inner">
          <div className="g-hero__top">
            <ToyBadge variant="sunbeam" sticker size="lg">
              Toybox v0.1
            </ToyBadge>
            <MuteToggle />
          </div>
          <h1 className="rr-display-1 g-hero__title">Rewind Rumble Toybox</h1>
          <p className="rr-body-lg g-hero__sub">
            The Cozy Isometric Arcade design system. Chunky, warm, and readable from the far end of the couch.
          </p>
          <div className="g-hero__cast">
            {FAMILY.map((p) => (
              <StickerAvatar key={p.id} name={p.name} color={p.color} hat={p.hat} size={64} tilt />
            ))}
          </div>
        </div>
      </IsometricStageSurface>

      <nav className="g-nav" aria-label="Sections">
        <div className="g-wrap-inner g-nav__inner">
          {SECTIONS.map((s) => (
            <a key={s.id} href={`#${s.id}`} className="g-nav__link">
              {s.title.split(" · ")[0]}
            </a>
          ))}
        </div>
      </nav>

      <main className="g-wrap-inner">
        {SECTIONS.map((s) => (
          <section key={s.id} id={s.id} className="g-section">
            <header className="g-section__head">
              <h2 className="rr-title-1" style={{ margin: 0 }}>
                {s.title}
              </h2>
              <p className="g-muted" style={{ margin: 0 }}>
                {s.blurb}
              </p>
            </header>
            {CONTENT[s.id]}
          </section>
        ))}
      </main>
      <footer className="g-footer g-muted g-small">Rewind Rumble design system · packages/design-system</footer>
    </>
  );
}
