# @rewind-rumble/design-system

Cozy Isometric Arcade components, tokens, and a synthesized sound engine.

```bash
pnpm --filter @rewind-rumble/design-system dev        # gallery on :5174
pnpm --filter @rewind-rumble/design-system typecheck
pnpm --filter @rewind-rumble/design-system build      # typecheck + static gallery in dist/
```

## Use in an app

```tsx
import { SoundProvider, ArcadeButton, ChoiceGrid } from "@rewind-rumble/design-system";
// tokens.css + components.css are imported by the package entry.

<SoundProvider>
  <ArcadeButton variant="mint" size="xl" sfx="success">Lock it in!</ArcadeButton>
</SoundProvider>
```

- **Themes:** paper is the default. Put `data-rr-theme="stage"` on a container (or use
  `IsometricStageSurface`) for twilight TV screens.
- **Tokens:** CSS custom properties in `src/tokens.css` (`--rr-coral-500`, `--rr-space-4`,
  `--rr-ease-spring`, …), mirrored as TS values in `src/tokens.ts` for canvas/three.js.
- **Ergonomics:** every control is ≥56px; primary choices are 72px+.
- **Sound:** `useArcadeSfx().play("toot")`. Works without `SoundProvider`, but the provider
  unlocks audio on first gesture and remembers mute/volume.
