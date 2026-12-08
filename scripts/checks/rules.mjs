// The rule list scripts/checks runs. Each rule names the mistake class it closes (see CLAUDE.md).
import lockRegistry from './rules/lock-registry.mjs';
import lateAttribution from './rules/late-attribution.mjs';
import versionedCommands from './rules/versioned-commands.mjs';

export const RULES = [lateAttribution, lockRegistry, versionedCommands];
