/** DER-181: one switch that takes every built-in demo board (or starter) out of the show, in GM Studio → 🔥 Survey. */
export interface BuiltinsToggleProps {
  /** Plural, as in "Built-in demo boards". */
  noun: "boards" | "starters";
  on: boolean;
  /** Built-ins in the book. */
  count: number;
  disabled: boolean;
  testId: string;
  onToggle: () => void;
}

export function BuiltinsToggle({ noun, on, count, disabled, testId, onToggle }: BuiltinsToggleProps) {
  const label = `Include built-in demo ${noun}`;
  return (
    <div className="rr-builtins-toggle">
      <div>
        <strong>{label}</strong>
        <p className="rr-hint" style={{ margin: 0 }}>
          {on
            ? `Turn this off to play only your own ${noun} and the ones players pitch.`
            : `Built-in demo ${noun} are off (${count} hidden). Add your own below or let players pitch from /submit.`}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        className="rr-switch"
        data-on={on}
        data-testid={testId}
        disabled={disabled}
        onClick={onToggle}
      >
        <span />
      </button>
    </div>
  );
}

/**
 * The draft to keep when a new list arrives: an edit of a built-in closes once the built-ins are switched off (its card
 * is gone). A new entry, or an edit of any other, stays open.
 */
export function keepDraft<D extends { id: string | null }>(draft: D | null, list: { id: string; source: string }[], includeBuiltins: boolean): D | null {
  const editsBuiltin = list.some((x) => x.id === draft?.id && x.source === "builtin");
  return editsBuiltin && !includeBuiltins ? null : draft;
}
