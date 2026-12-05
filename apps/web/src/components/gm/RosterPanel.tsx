import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArcadeButton, StickerAvatar, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { FamilyMember, GmStudioOverview, InviteRecord } from "@rewind-rumble/protocol";
import { friendlyError, type ApiClient } from "../../api/client";
import { copyText } from "../../lib/clipboard";
import { formatWhen } from "../../lib/format";
import { activeSubmitBase, buildInviteLink, buildInviteMessage, normalizeBaseUrl } from "../../lib/invite";

export interface GmPanelProps {
  api: ApiClient;
  overview: GmStudioOverview;
  setOverview: (o: GmStudioOverview) => void;
  refresh: () => Promise<void>;
}

export function RosterPanel({ api, overview, setOverview, refresh }: GmPanelProps) {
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

  const base = activeSubmitBase(overview);
  const inviteFor = (m: FamilyMember): InviteRecord | undefined =>
    overview.invites.find((i) => i.memberId === m.id && !i.revoked);

  const run = async (fn: () => Promise<void>, success?: string) => {
    setBusy(true);
    try {
      await fn();
      if (success) {
        play("success");
        setNotice({ tone: "success", title: success });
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
    run(async () => {
      const value = normalizeBaseUrl(tunnel);
      setOverview(await api.gm.updateSettings({ tunnelSubmitBaseUrl: value }));
    }, tunnel.trim() ? "Tunnel URL saved — invite links now use HTTPS." : "Tunnel cleared — invite links use your LAN address.");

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
            Paste your HTTPS tunnel URL (e.g. Cloudflare Tunnel pointed at port <strong>3002</strong>) so family can submit
            from anywhere. Leave blank to use your home Wi-Fi address.
          </p>
          <label className="rr-label">
            Tunnel base URL <span className="rr-muted">(optional)</span>
            <input
              className="rr-input"
              value={tunnel}
              placeholder="https://rewind-rumble.example.trycloudflare.com"
              inputMode="url"
              onChange={(e) => setTunnel(e.target.value)}
            />
          </label>
          <div className="rr-row rr-wrap" style={{ marginTop: 12 }}>
            <ArcadeButton variant="sky" disabled={busy} onClick={saveTunnel}>
              Save URL
            </ArcadeButton>
            <ToyBadge variant={base.via === "tunnel" ? "mint" : "neutral"}>
              {base.via === "none"
                ? "Links use: 📵 nothing phones can reach"
                : `Links use: ${base.via === "tunnel" ? "🔒 HTTPS tunnel" : "🏠 LAN"} — ${base.url}`}
            </ToyBadge>
          </div>
        </ToyCard>
      </div>

      {notice ? <ToastBanner tone={notice.tone} title={notice.title} description={notice.description} /> : null}
      {base.via === "none" ? (
        <ToastBanner
          tone="error"
          title="Phones can't reach this computer"
          description="The server found no Wi-Fi address for invite links (its startup log says why). Connect this computer to the home Wi-Fi and restart the server, or add an HTTPS tunnel above."
        />
      ) : null}

      <section className="rr-stack" aria-label="Family roster">
        <h3 className="rr-h3">👪 Family roster ({overview.members.length})</h3>
        {overview.members.length === 0 ? (
          <p className="rr-muted">No one yet. Add family members above, or load the demo family to try things out.</p>
        ) : null}
        {overview.members.map((m) => {
          const invite = inviteFor(m);
          const link = invite ? buildInviteLink(overview, invite.token) : "";
          const message = invite ? buildInviteMessage(m.name, link, overview.year) : "";
          const confirming = confirm?.memberId === m.id ? confirm.kind : null;
          return (
            <ToyCard key={m.id} padding="sm" className="rr-roster-row">
              <StickerAvatar name={m.name} color={m.avatar.bodyColor} imageUrl={api.gm.memberSelfieUrl(m)} size={56} />
              <div className="rr-roster-main">
                <div className="rr-row rr-wrap">
                  <strong className="rr-roster-name">{m.name}</strong>
                  {m.nickname ? <span className="rr-muted">“{m.nickname}”</span> : null}
                  <ToyBadge variant={invite && invite.submissionCount > 0 ? "mint" : "neutral"}>
                    📦 {invite?.submissionCount ?? 0} submitted
                  </ToyBadge>
                  <ToyBadge variant={m.avatar.selfieUrl ? "sky" : "neutral"}>
                    {m.avatar.selfieUrl ? "🧸 Avatar ready" : "🙂 No selfie yet"}
                  </ToyBadge>
                  {invite?.lastSubmittedAt ? <span className="rr-hint">last drop {formatWhen(invite.lastSubmittedAt)}</span> : null}
                </div>
                {invite && !link ? (
                  <span className="rr-error">No link yet: phones can't reach this computer.</span>
                ) : invite ? (
                  <code className="rr-link-preview" title={link}>
                    {link}
                  </code>
                ) : (
                  <span className="rr-error">No active invite — rotate to create one.</span>
                )}
                <div className="rr-row rr-wrap">
                  <ArcadeButton size="sm" variant="sky" disabled={!link} onClick={() => copy(link, "Link")}>
                    🔗 Copy Link
                  </ArcadeButton>
                  <ArcadeButton size="sm" variant="mint" disabled={!link} onClick={() => copy(message, "Text message")}>
                    💬 Copy Text Message
                  </ArcadeButton>
                  {invite && api.kind === "demo" ? (
                    <Link className="rr-link-button" to={`/submit?invite=${encodeURIComponent(invite.token)}&demo=1`}>
                      👀 Preview their portal
                    </Link>
                  ) : link ? (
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
