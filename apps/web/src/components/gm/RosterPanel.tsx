import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { Link } from "react-router-dom";
import { ArcadeButton, StickerAvatar, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { FamilyMember, GmStudioOverview, InviteRecord } from "@rewind-rumble/protocol";
import { friendlyError, type ApiClient } from "../../api/client";
import { copyText } from "../../lib/clipboard";
import { formatWhen } from "../../lib/format";
import { activeSubmitBase, buildInviteLink, buildInviteMessage, isQuickTunnelUrl, normalizeBaseUrl, type SubmitBase } from "../../lib/invite";

export interface GmPanelProps {
  api: ApiClient;
  overview: GmStudioOverview;
  setOverview: Dispatch<SetStateAction<GmStudioOverview>>;
  refresh: () => Promise<GmStudioOverview | void>;
}

export interface RosterPanelProps extends GmPanelProps {
  /**
   * DER-71: the live Quick Tunnel URL from GM Studio's `/api/gm/room-code` poll (fresher than the overview),
   * so invite links flip to it the moment the tunnel goes live, with no reload. `undefined` = no poll yet.
   */
  liveQuickTunnelUrl?: string | null;
}

/** "Links use: …" — which address invite links carry right now, and whether phones can open it. */
export function InviteBaseBadge({ base }: { base: SubmitBase }) {
  const shown = base.url || "(not set)";
  if (base.via === "tunnel") {
    return (
      <ToyBadge variant="mint" data-testid="invite-base" data-via="tunnel">
        Links use: 🔒 Permanent HTTPS tunnel — {shown}
      </ToyBadge>
    );
  }
  if (base.via === "quick-tunnel") {
    return (
      <ToyBadge variant={base.live ? "sky" : "sunbeam"} data-testid="invite-base" data-via="quick-tunnel" data-live={base.live}>
        Links use: 🌐 Temporary Quick Tunnel —{" "}
        {base.live
          ? "works on any phone while this server stays open; restarting creates new links"
          : "update if you restart cloudflared"}{" "}
        — {shown}
      </ToyBadge>
    );
  }
  if (base.thisPcOnly) {
    return (
      <ToyBadge variant="sunbeam" data-testid="invite-base" data-via="lan" data-this-pc-only="true" role="alert">
        ⚠️ This PC only — start Quick Tunnel or enter a tunnel URL so phones can open it — {shown}
      </ToyBadge>
    );
  }
  return (
    <ToyBadge variant="neutral" data-testid="invite-base" data-via="lan">
      Links use: 🏠 Home Wi-Fi only — {shown}
    </ToyBadge>
  );
}

/** The toast after saving the tunnel field: honest about which base invite links will actually use. */
export function tunnelSaveToast(typed: string, liveQuickTunnelUrl: string | null | undefined): string {
  const value = normalizeBaseUrl(typed);
  if (!value) return "Tunnel URL cleared — invite links use your live Quick Tunnel when it's running.";
  if (isQuickTunnelUrl(value) && normalizeBaseUrl(liveQuickTunnelUrl)) {
    return "Saved — invite links will keep using your live Quick Tunnel while it's running.";
  }
  return "Tunnel URL saved — invite links now use it.";
}

/**
 * Saves the tunnel field and returns its toast. The toast reads the live Quick Tunnel only AFTER the save and
 * refresh resolve (the polled value via `latestLive`, else the saved overview's), so a tunnel that came up while
 * the request was in flight is still reported honestly.
 */
export async function saveTunnelSetting(opts: {
  api: ApiClient;
  typed: string;
  setOverview: (o: GmStudioOverview) => void;
  refresh: () => Promise<GmStudioOverview | void>;
  latestLive: () => string | null | undefined;
}): Promise<string> {
  const saved = await opts.api.gm.updateSettings({ tunnelSubmitBaseUrl: normalizeBaseUrl(opts.typed) });
  opts.setOverview(saved);
  const refreshed = await opts.refresh();
  // An active poll's `null` means the tunnel went down: trust it rather than a stale overview value.
  const polled = opts.latestLive();
  const live = polled !== undefined ? polled : (refreshed ? refreshed.liveQuickTunnelUrl : saved.liveQuickTunnelUrl);
  return tunnelSaveToast(opts.typed, live);
}

export function RosterPanel({ api, overview, setOverview, refresh, liveQuickTunnelUrl }: RosterPanelProps) {
  const { play } = useArcadeSfx();
  const [name, setName] = useState("");
  const [nickname, setNickname] = useState("");
  const [tunnel, setTunnel] = useState(overview.tunnelSubmitBaseUrl ?? "");
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "info"; title: string; description?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: "rotate" | "remove"; memberId: string } | null>(null);
  const [confirmDemo, setConfirmDemo] = useState(false);
  const rosterCount = overview.members.length;

  useEffect(() => setTunnel(overview.tunnelSubmitBaseUrl ?? ""), [overview.tunnelSubmitBaseUrl]);

  // The poll's answer wins once it has one: a tunnel that just went live (or down) shows here at once.
  const bases = { ...overview, liveQuickTunnelUrl: liveQuickTunnelUrl === undefined ? overview.liveQuickTunnelUrl : liveQuickTunnelUrl };
  const base = activeSubmitBase(bases);
  const liveRef = useRef(liveQuickTunnelUrl);
  useEffect(() => {
    liveRef.current = liveQuickTunnelUrl;
  }, [liveQuickTunnelUrl]);
  const inviteFor = (m: FamilyMember): InviteRecord | undefined =>
    overview.invites.find((i) => i.memberId === m.id && !i.revoked);

  const run = async (fn: () => Promise<void | string>, success?: string) => {
    setBusy(true);
    try {
      const title = (await fn()) || success;
      if (title) {
        play("success");
        setNotice({ tone: "success", title });
      }
    } catch (e) {
      play("toot");
      setNotice({ tone: "error", title: "That didn't work", description: friendlyError(e) });
    } finally {
      setBusy(false);
    }
  };

  const addMember = () =>
    run(async () => {
      if (!name.trim()) throw new Error("Type a name first.");
      await api.gm.createMember({ name: name.trim(), nickname: nickname.trim() || undefined });
      setName("");
      setNickname("");
      await refresh();
    }, `Added ${name.trim()}! Their personal link is ready.`);

  // Seeding never touches a non-empty roster unless the GM explicitly confirms a replace (force).
  const loadDemo = (replace: boolean) =>
    run(async () => {
      await api.gm.seedDemo(replace ? { force: true } : undefined);
      setConfirmDemo(false);
      await refresh();
    }, replace ? "Demo family loaded — your old roster was replaced." : "Demo family loaded! Try copying a link or previewing a portal.");

  const saveTunnel = () =>
    run(() => saveTunnelSetting({ api, typed: tunnel, setOverview, refresh, latestLive: () => liveRef.current }));

  const copy = async (text: string, what: string) => {
    const ok = await copyText(text);
    play(ok ? "success" : "toot");
    setNotice(ok ? { tone: "success", title: `${what} copied! 📋` } : { tone: "error", title: "Couldn't copy", description: text });
  };

  return (
    <div className="rr-stack-lg">
      <div className="rr-grid-2">
        <ToyCard padding="md">
          <h3 className="rr-h3">➕ Add a family member</h3>
          <div className="rr-stack">
            <label className="rr-label">
              Name
              <input
                className="rr-input"
                value={name}
                placeholder="Grandma Rose"
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addMember()}
              />
            </label>
            <label className="rr-label">
              Nickname <span className="rr-muted">(optional, used in their welcome)</span>
              <input className="rr-input" value={nickname} placeholder="Nana" onChange={(e) => setNickname(e.target.value)} />
            </label>
            <ArcadeButton variant="coral" size="lg" disabled={busy || !name.trim()} onClick={addMember}>
              Add & Create Invite
            </ArcadeButton>
            {rosterCount === 0 ? (
              <ArcadeButton variant="sunbeam" disabled={busy} onClick={() => loadDemo(false)}>
                👪 Load Demo Family
              </ArcadeButton>
            ) : confirmDemo ? (
              <div className="rr-stack" role="group" aria-label="Replace roster with the demo family">
                <p className="rr-hint">
                  ⚠️ This replaces your {rosterCount} {rosterCount === 1 ? "person" : "people"} with the demo family and
                  deletes their invite links, photos and answers.
                </p>
                <div className="rr-row rr-wrap">
                  <ArcadeButton size="sm" variant="coral" disabled={busy} onClick={() => loadDemo(true)}>
                    Yes, replace with demo
                  </ArcadeButton>
                  <ArcadeButton size="sm" variant="neutral" onClick={() => setConfirmDemo(false)}>
                    Keep my roster
                  </ArcadeButton>
                </div>
              </div>
            ) : (
              <div className="rr-row rr-wrap">
                <ToyBadge variant="mint">✅ Roster active · {rosterCount} {rosterCount === 1 ? "player" : "players"}</ToyBadge>
                <ArcadeButton
                  size="sm"
                  variant="neutral"
                  disabled={busy}
                  onClick={() => {
                    play("click");
                    setConfirmDemo(true);
                  }}
                >
                  👪 Load Demo Family…
                </ArcadeButton>
              </div>
            )}
          </div>
        </ToyCard>

        <ToyCard padding="md">
          <h3 className="rr-h3">🌐 Invite link address</h3>
          <p className="rr-hint">
            Leave blank to automatically use your live Quick Tunnel link (it works on any phone). Have a permanent HTTPS
            tunnel to port <strong>3002</strong>? Paste it here and links always use it.
          </p>
          <label className="rr-label">
            Tunnel base URL <span className="rr-muted">(optional)</span>
            <input
              className="rr-input"
              value={tunnel}
              placeholder="Leave blank for your live Quick Tunnel, or https://rumble.example.com"
              inputMode="url"
              onChange={(e) => setTunnel(e.target.value)}
            />
          </label>
          <div className="rr-row rr-wrap" style={{ marginTop: 12 }}>
            <ArcadeButton variant="sky" disabled={busy} onClick={saveTunnel}>
              Save URL
            </ArcadeButton>
            <InviteBaseBadge base={base} />
          </div>
        </ToyCard>
      </div>

      {notice ? <ToastBanner tone={notice.tone} title={notice.title} description={notice.description} /> : null}

      <section className="rr-stack" aria-label="Family roster">
        <h3 className="rr-h3">👪 Family roster ({overview.members.length})</h3>
        {overview.members.length === 0 ? (
          <p className="rr-muted">No one yet. Add family members above, or load the demo family to try things out.</p>
        ) : null}
        {overview.members.map((m) => {
          const invite = inviteFor(m);
          const link = invite ? buildInviteLink(bases, invite.token) : "";
          const message = invite ? buildInviteMessage(m.name, link, overview.year) : "";
          const confirming = confirm?.memberId === m.id ? confirm.kind : null;
          return (
            <ToyCard key={m.id} padding="sm" className="rr-roster-row">
              <StickerAvatar name={m.name} color={m.avatar.bodyColor} imageUrl={api.gm.memberSelfieUrl(m)} size={56} />
              <div className="rr-roster-main">
                <div className="rr-row rr-wrap">
                  <strong className="rr-roster-name">{m.name}</strong>
                  {m.nickname && m.nickname !== m.name ? <span className="rr-muted">({m.nickname})</span> : null}
                  <ToyBadge variant={invite && invite.submissionCount > 0 ? "mint" : "neutral"}>
                    📦 {invite?.submissionCount ?? 0} submitted
                  </ToyBadge>
                  <ToyBadge variant={m.avatar.selfieUrl ? "sky" : "neutral"}>
                    {m.avatar.selfieUrl ? "🧸 Avatar ready" : "🙂 No selfie yet"}
                  </ToyBadge>
                  {invite?.lastSubmittedAt ? <span className="rr-hint">last drop {formatWhen(invite.lastSubmittedAt)}</span> : null}
                </div>
                {invite ? (
                  <code className="rr-link-preview" title={link}>
                    {link}
                  </code>
                ) : (
                  <span className="rr-error">No active invite — rotate to create one.</span>
                )}
                <div className="rr-row rr-wrap">
                  <ArcadeButton size="sm" variant="sky" disabled={!invite} onClick={() => copy(link, "Link")}>
                    🔗 Copy Link
                  </ArcadeButton>
                  <ArcadeButton size="sm" variant="mint" disabled={!invite} onClick={() => copy(message, "Text message")}>
                    💬 Copy Text Message
                  </ArcadeButton>
                  {invite && api.kind === "demo" ? (
                    <Link className="rr-link-button" to={`/submit?invite=${encodeURIComponent(invite.token)}&demo=1`}>
                      👀 Preview their portal
                    </Link>
                  ) : invite ? (
                    <a className="rr-link-button" href={link} target="_blank" rel="noreferrer">
                      Open ↗
                    </a>
                  ) : null}
                  <span className="rr-spacer" />
                  {confirming === "rotate" ? (
                    <>
                      <span className="rr-hint">Old link stops working.</span>
                      <ArcadeButton
                        size="sm"
                        variant="sunbeam"
                        onClick={() => run(async () => {
                          await api.gm.rotateToken(m.id);
                          setConfirm(null);
                          await refresh();
                        }, `New link made for ${m.name}. Send it to them!`)}
                      >
                        Yes, new link
                      </ArcadeButton>
                      <ArcadeButton size="sm" variant="neutral" onClick={() => setConfirm(null)}>
                        Cancel
                      </ArcadeButton>
                    </>
                  ) : confirming === "remove" ? (
                    <>
                      <span className="rr-hint">Deletes their drops too.</span>
                      <ArcadeButton
                        size="sm"
                        variant="coral"
                        onClick={() => run(async () => {
                          await api.gm.deleteMember(m.id);
                          setConfirm(null);
                          await refresh();
                        }, `${m.name} removed.`)}
                      >
                        Yes, remove
                      </ArcadeButton>
                      <ArcadeButton size="sm" variant="neutral" onClick={() => setConfirm(null)}>
                        Cancel
                      </ArcadeButton>
                    </>
                  ) : (
                    <>
                      <ArcadeButton size="sm" variant="neutral" onClick={() => setConfirm({ kind: "rotate", memberId: m.id })}>
                        🔄 Rotate Token
                      </ArcadeButton>
                      <ArcadeButton size="sm" variant="neutral" onClick={() => setConfirm({ kind: "remove", memberId: m.id })}>
                        🗑️ Remove
                      </ArcadeButton>
                    </>
                  )}
                </div>
              </div>
            </ToyCard>
          );
        })}
      </section>
    </div>
  );
}
