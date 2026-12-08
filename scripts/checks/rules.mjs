// The rule list scripts/checks runs. Each rule names the mistake class it closes (see CLAUDE.md).
import invariantIds from './rules/invariant-ids.mjs';
import journeyEvidence from './rules/journey-evidence.mjs';
import lockRegistry from './rules/lock-registry.mjs';
import lateAttribution from './rules/late-attribution.mjs';
import roomGmUrls from './rules/room-gm-urls.mjs';
import versionedCommands from './rules/versioned-commands.mjs';

export const RULES = [lateAttribution, lockRegistry, versionedCommands, journeyEvidence, roomGmUrls, invariantIds];
