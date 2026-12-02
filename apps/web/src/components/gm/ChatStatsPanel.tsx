import { useRef, useState, type DragEvent } from "react";
import { ArcadeButton, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { ChatStatsSummary } from "@rewind-rumble/protocol";
import { CHAT_FORMATS, friendlyError, type ChatFormat } from "../../api/client";
import { sampleWhatsAppExport } from "../../demo/demoChatParser";
import type { GmPanelProps } from "./RosterPanel";

const FORMAT_INFO: Record<ChatFormat, { label: string; hint: string; accept: string }> = {
  whatsapp: { label: "WhatsApp (.txt)", hint: "Chat → ⋮ / Contact name → Export chat → Without media", accept: ".txt,text/plain" },
  "imessage-csv": { label: "iMessage (CSV)", hint: "CSV from an iMessage exporter tool (date, sender, text columns)", accept: ".csv,text/csv" },
  "discord-json": { label: "Discord (JSON)", hint: "DiscordChatExporter → JSON format", accept: ".json,application/json" },
  "generic-csv": { label: "Other (CSV)", hint: "Any CSV with timestamp, sender and text columns", accept: ".csv,text/csv" },
};

export function ChatStatsPanel({ api, overview, setOverview }: GmPanelProps) {
  const { play } = useArcadeSfx();
  const [format, setFormat] = useState<ChatFormat>("whatsapp");
  const [year, setYear] = useState<string>(String(overview.year || 2026));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const stats = overview.chatStats;

  const parse = async (file: Blob, fileName: string) => {
    setBusy(true);
    setError(null);
    try {
      const y = year.trim() ? Number(year) : null;
      const summary = await api.gm.parseChatStats({ file, fileName, format, year: Number.isFinite(y) ? y : null });
      setOverview({ ...overview, chatStats: summary });
      play("fanfare");
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) void parse(f, f.name);
  };

  const trySample = () => {
    const names = overview.members.map((m) => m.nickname || m.name);
    const text = sampleWhatsAppExport(names, Number(year) || 2026);
    setFormat("whatsapp");
    void parse(new Blob([text], { type: "text/plain" }), "sample-chat.txt");
  };

  return (
    <div className="rr-stack-lg">
      <ToastBanner
        tone="success"
        title="🔒 100% Local & Offline — Parsed in Rust on your machine."
        description="Raw chat logs are never saved or sent to any AI/cloud. Only the summary numbers below are kept."
      />

      <ToyCard padding="md">
        <div className="rr-grid-2">
          <div className="rr-stack">
            <span className="rr-label">Chat app</span>
            <div className="rr-chips" role="radiogroup" aria-label="Chat format">
              {CHAT_FORMATS.map((f) => (
                <button key={f} type="button" role="radio" aria-checked={format === f} className="rr-chip" data-selected={format === f} onClick={() => setFormat(f)}>
                  {FORMAT_INFO[f].label}
                </button>
              ))}
            </div>
            <p className="rr-hint">How to export: {FORMAT_INFO[format].hint}</p>
            <label className="rr-label">
              Only count messages from year <span className="rr-muted">(blank = all years)</span>
              <input className="rr-input" inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/[^\d]/g, "").slice(0, 4))} style={{ maxWidth: 140 }} />
            </label>
          </div>
          <div
            className="rr-file-drop"
            data-dragging={dragging}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={onDrop}
          >
            <div style={{ fontSize: 44 }} aria-hidden>
              💬📊
            </div>
            <p>
              <strong>Drop your chat export here</strong>
            </p>
            <ArcadeButton variant="lavender" disabled={busy} onClick={() => input.current?.click()}>
              {busy ? "Crunching numbers…" : "Choose File"}
            </ArcadeButton>
            <input
              ref={input}
              type="file"
              hidden
              accept={FORMAT_INFO[format].accept}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void parse(f, f.name);
                e.target.value = "";
              }}
            />
            {api.kind === "demo" ? (
              <button type="button" className="rr-link-button" disabled={busy} onClick={trySample}>
                🧪 Try a made-up sample chat
              </button>
            ) : null}
          </div>
        </div>
      </ToyCard>

      {error ? <ToastBanner tone="error" title="Couldn't read that chat" description={error} /> : null}

      {stats ? <WrappedStats stats={stats} /> : <p className="rr-muted">No chat stats yet. Your Wrapped preview will appear here.</p>}
    </div>
  );
}

export function WrappedStats({ stats }: { stats: ChatStatsSummary }) {
  const top = stats.participants.slice(0, 10);
  const max = Math.max(1, ...top.map((p) => p.messageCount));
  const owls = [...stats.participants].sort((a, b) => b.nightOwlMessages - a.nightOwlMessages).filter((p) => p.nightOwlMessages > 0).slice(0, 3);
  const streak = [...stats.participants].sort((a, b) => b.longestStreakDays - a.longestStreakDays)[0];

  return (
    <section className="rr-wrapped" aria-label="Wrapped stats preview">
      <header className="rr-row rr-wrap">
        <h3 className="rr-h2" style={{ margin: 0 }}>
          🎁 Chat Wrapped {stats.yearFilter ?? ""}
        </h3>
        <ToyBadge variant="neutral">{FORMAT_INFO[stats.sourceFormat]?.label ?? stats.sourceFormat}</ToyBadge>
      </header>

      <div className="rr-stat-tiles">
        <StatTile label="Messages" value={stats.totalMessages.toLocaleString()} emoji="💬" />
        <StatTile label="Words" value={stats.totalWords.toLocaleString()} emoji="📝" />
        <StatTile label="Photos & media" value={stats.totalMediaMentions.toLocaleString()} emoji="📸" />
        <StatTile
          label="Busiest day"
          value={stats.busiestDay ? `${stats.busiestDay.count}` : "—"}
          sub={stats.busiestDay?.date}
          emoji="🔥"
        />
      </div>

      <div className="rr-grid-2">
        <ToyCard padding="md">
          <h4 className="rr-h3">🏅 Chattiest family members</h4>
          <ol className="rr-leaderboard">
            {top.map((p, i) => (
              <li key={p.name}>
                <span className="rr-rank">{i + 1}</span>
                <span className="rr-lb-name">
                  {p.name} {p.topEmojis[0]?.emoji ?? ""}
                </span>
                <span className="rr-lb-bar" aria-hidden>
                  <span style={{ width: `${(p.messageCount / max) * 100}%` }} />
                </span>
                <span className="rr-lb-count">{p.messageCount.toLocaleString()}</span>
              </li>
            ))}
          </ol>
        </ToyCard>
        <div className="rr-stack">
          <ToyCard padding="md">
            <h4 className="rr-h3">😂 Top emojis</h4>
            {stats.topEmojis.length ? (
              <div className="rr-emoji-row">
                {stats.topEmojis.slice(0, 8).map((e) => (
                  <span key={e.emoji} className="rr-emoji-chip">
                    <span className="rr-emoji-big">{e.emoji}</span>
                    {e.count.toLocaleString()}
                  </span>
                ))}
              </div>
            ) : (
              <p className="rr-muted">No emojis found.</p>
            )}
          </ToyCard>
          <ToyCard padding="md">
            <h4 className="rr-h3">🦉 Night owls (midnight – 5am)</h4>
            {owls.length ? (
              <ul className="rr-plain-list">
                {owls.map((p) => (
                  <li key={p.name}>
                    <strong>{p.name}</strong> — {p.nightOwlMessages.toLocaleString()} late-night messages
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rr-muted">Everyone sleeps. Impressive.</p>
            )}
            {streak && streak.longestStreakDays > 1 ? (
              <p className="rr-hint">
                📅 Longest streak: <strong>{streak.name}</strong> chatted {streak.longestStreakDays} days in a row.
              </p>
            ) : null}
          </ToyCard>
        </div>
      </div>

      {stats.suggestedOverUnder.length ? (
        <ToyCard padding="md">
          <h4 className="rr-h3">🎯 Over/Under trivia questions</h4>
          <ul className="rr-ou-list">
            {stats.suggestedOverUnder.map((q) => (
              <OverUnder key={q.id} q={q} />
            ))}
          </ul>
        </ToyCard>
      ) : null}
    </section>
  );
}

function OverUnder({ q }: { q: ChatStatsSummary["suggestedOverUnder"][number] }) {
  const [show, setShow] = useState(false);
  return (
    <li>
      <span>{q.question}</span>
      <button type="button" className="rr-link-button" onClick={() => setShow((s) => !s)}>
        {show ? `${q.answer.toLocaleString()} ${q.unit}` : "Reveal answer"}
      </button>
    </li>
  );
}

function StatTile({ label, value, sub, emoji }: { label: string; value: string; sub?: string; emoji: string }) {
  return (
    <ToyCard padding="sm" className="rr-stat-tile">
      <span className="rr-stat-emoji" aria-hidden>
        {emoji}
      </span>
      <span className="rr-stat-value">{value}</span>
      <span className="rr-stat-label">{label}</span>
      {sub ? <span className="rr-hint">{sub}</span> : null}
    </ToyCard>
  );
}
