import { useEffect, useRef, useState } from "react";
import { ArcadeButton, ToastBanner, ToyBadge, ToyCard, useArcadeSfx } from "@rewind-rumble/design-system";
import type { SubmissionItem, SubmitSessionResponse } from "@rewind-rumble/protocol";
import { friendlyError, type SubmitApi } from "../../api/client";
import { formatBytes } from "../../lib/format";
import { detectExif2026Date, fallback2026Date } from "../../lib/exifDate";

interface StagedFile {
  key: string;
  file: File;
  happenedAt: string;
  dateTouched: boolean;
  previewUrl: string;
  kind: "photo" | "video";
  caption: string;
  triviaOn: boolean;
  triviaPrompt: string;
  progress: number | null;
  error: string | null;
}

export interface MediaDropStepProps {
  token: string;
  api: SubmitApi;
  session: SubmitSessionResponse;
  myMedia: SubmissionItem[];
  onMediaChange: (items: SubmissionItem[]) => void;
}

let keySeq = 0;

export function MediaDropStep({ token, api, session, myMedia, onMediaChange }: MediaDropStepProps) {
  const { play } = useArcadeSfx();
  const input = useRef<HTMLInputElement>(null);
  const [staged, setStaged] = useState<StagedFile[]>([]);
  const [notice, setNotice] = useState<{ tone: "success" | "error" | "warning"; title: string; description?: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const stagedRef = useRef(staged);
  stagedRef.current = staged;

  useEffect(() => () => stagedRef.current.forEach((s) => URL.revokeObjectURL(s.previewUrl)), []);

  const { maxItemsPerMember, maxPhotoBytes, maxVideoBytes } = session.limits;
  const slotsLeft = Math.max(0, maxItemsPerMember - myMedia.length);

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const accepted: StagedFile[] = [];
    const problems: string[] = [];
    const room = slotsLeft - staged.length;
    for (const file of Array.from(files)) {
      const isVideo = file.type.startsWith("video/") || /\.(mov|mp4|webm)$/i.test(file.name);
      const isPhoto = file.type.startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(file.name);
      if (!isVideo && !isPhoto) {
        problems.push(`"${file.name}" isn't a photo or video.`);
        continue;
      }
      const limit = isVideo ? maxVideoBytes : maxPhotoBytes;
      if (file.size > limit) {
        problems.push(`"${file.name}" is too big (max ${formatBytes(limit)} for ${isVideo ? "videos" : "photos"}).`);
        continue;
      }
      if (accepted.length >= room) {
        problems.push(`You can drop up to ${maxItemsPerMember} items — some were left out.`);
        break;
      }
      accepted.push({
        key: `f${++keySeq}`,
        file,
        previewUrl: URL.createObjectURL(file),
        kind: isVideo ? "video" : "photo",
        happenedAt: fallback2026Date(file.lastModified),
        dateTouched: false,
        caption: "",
        triviaOn: false,
        triviaPrompt: "",
        progress: null,
        error: null,
      });
    }
    if (accepted.length) {
      play("pop");
      setStaged((s) => [...s, ...accepted]);
      for (const { key, file, kind } of accepted) {
        if (kind !== "photo") continue;
        void detectExif2026Date(file).then((date) => {
          if (date) setStaged((list) => list.map((s) =>
            s.key === key && !s.dateTouched && s.progress === null ? { ...s, happenedAt: date } : s));
        });
      }
    }
    setNotice(problems.length ? { tone: "warning", title: "Heads up", description: problems.join(" ") } : null);
  };

  const patch = (key: string, p: Partial<StagedFile>) =>
    setStaged((list) => list.map((s) => (s.key === key ? { ...s, ...p } : s)));

  const removeStaged = (key: string) => {
    setStaged((list) => {
      const gone = list.find((s) => s.key === key);
      if (gone) URL.revokeObjectURL(gone.previewUrl);
      return list.filter((s) => s.key !== key);
    });
  };

  const uploadOne = async (s: StagedFile, current: SubmissionItem[]): Promise<SubmissionItem[]> => {
    patch(s.key, { progress: 0, error: null });
    try {
      const item = await api.uploadMedia(
        token,
        {
          file: s.file,
          fileName: s.file.name,
          happenedAt: s.happenedAt || undefined,
          caption: s.caption,
          triviaPrompt: s.triviaOn ? s.triviaPrompt : undefined,
        },
        (f) => patch(s.key, { progress: f }),
      );
      removeStaged(s.key);
      return [...current, item];
    } catch (e) {
      patch(s.key, { progress: null, error: friendlyError(e) });
      return current;
    }
  };

  const uploadAll = async () => {
    let current = myMedia;
    const queue = staged.filter((s) => s.progress === null);
    for (const { key } of queue) {
      // A queued photo may have finished reading EXIF during the previous upload.
      const next = stagedRef.current.find((s) => s.key === key);
      if (!next) continue;
      current = await uploadOne(next, current);
      onMediaChange(current);
    }
    const added = current.length - myMedia.length;
    if (added > 0) {
      play("success");
      setNotice({
        tone: "success",
        title: added === 1 ? "Dropped! 🎁" : `${added} drops added! 🎁`,
        description: "They're tucked away safely in your private drops below.",
      });
    }
  };

  const deleteItem = async (item: SubmissionItem) => {
    try {
      await api.deleteMedia(token, item.id);
      onMediaChange(myMedia.filter((m) => m.id !== item.id));
      play("click");
      setConfirmDelete(null);
    } catch (e) {
      setNotice({ tone: "error", title: "Couldn't delete that", description: friendlyError(e) });
    }
  };

  const busy = staged.some((s) => s.progress !== null);

  return (
    <div className="rr-stack-lg">
      <ToyCard padding="lg" className="rr-dropzone">
        <div className="rr-dropzone-emoji" aria-hidden>
          📷🎬
        </div>
        <ArcadeButton
          variant="coral"
          size="xl"
          fullWidth
          disabled={slotsLeft - staged.length <= 0}
          onClick={() => input.current?.click()}
        >
          ➕ Add Photos & Videos
        </ArcadeButton>
        <input
          ref={input}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <p className="rr-hint" style={{ textAlign: "center" }}>
          {slotsLeft > 0
            ? `You can drop ${slotsLeft} more. Photos up to ${formatBytes(maxPhotoBytes)}, videos up to ${formatBytes(maxVideoBytes)}.`
            : "You've used all your drop slots. Delete one below to add another."}
        </p>
        <p className="rr-hint" style={{ textAlign: "center" }}>
          🤖 On Android you can pick straight from Google Photos.
        </p>
        <details className="rr-tip">
          <summary>📱 iPhone + Google Photos app? Tap here</summary>
          <p>
            In Google Photos, open the picture → tap <strong>Share</strong> → <strong>Save to device</strong>. Then tap the
            big button above and pick it from <strong>Recents</strong>.
          </p>
        </details>
      </ToyCard>

      {notice ? <ToastBanner tone={notice.tone} title={notice.title} description={notice.description} /> : null}

      {staged.length > 0 ? (
        <section className="rr-stack" aria-label="Ready to drop">
          <h3 className="rr-h3">Ready to drop ({staged.length})</h3>
          {staged.map((s) => (
            <ToyCard key={s.key} padding="sm" className="rr-staged">
              <div className="rr-staged-thumb">
                {s.kind === "video" ? (
                  <video src={s.previewUrl} muted playsInline preload="metadata" />
                ) : (
                  <img src={s.previewUrl} alt="" />
                )}
                <ToyBadge variant={s.kind === "video" ? "lavender" : "sky"}>{s.kind === "video" ? "🎬 Video" : "📷 Photo"}</ToyBadge>
              </div>
              <div className="rr-staged-body">
                <label className="rr-label">📅 When in 2026?
                  <input className="rr-input" type="date" min="2026-01-01" max="2026-12-31"
                    disabled={busy} value={s.happenedAt}
                    onChange={(e) => patch(s.key, { happenedAt: e.target.value, dateTouched: true })} />
                </label>
                <label className="rr-label">
                  What's happening here? <span className="rr-muted">(optional)</span>
                  <input
                    className="rr-input"
                    value={s.caption}
                    maxLength={200}
                    placeholder="e.g. Grandpa vs. the giant pumpkin"
                    onChange={(e) => patch(s.key, { caption: e.target.value })}
                    disabled={s.progress !== null}
                  />
                </label>
                <label className="rr-check">
                  <input
                    type="checkbox"
                    checked={s.triviaOn}
                    onChange={(e) => patch(s.key, { triviaOn: e.target.checked })}
                    disabled={s.progress !== null}
                  />
                  🧠 Make it a trivia question!
                </label>
                {s.triviaOn ? (
                  <input
                    className="rr-input"
                    value={s.triviaPrompt}
                    maxLength={200}
                    placeholder={s.kind === "video" ? "What happens next?" : "Where was this taken?"}
                    onChange={(e) => patch(s.key, { triviaPrompt: e.target.value })}
                    disabled={s.progress !== null}
                  />
                ) : null}
                {s.progress !== null ? (
                  <div className="rr-progress" role="progressbar" aria-valuenow={Math.round(s.progress * 100)} aria-valuemin={0} aria-valuemax={100}>
                    <div style={{ width: `${Math.round(s.progress * 100)}%` }} />
                    <span>Uploading… {Math.round(s.progress * 100)}%</span>
                  </div>
                ) : null}
                {s.error ? <p className="rr-error">{s.error}</p> : null}
                {s.progress === null ? (
                  <button type="button" className="rr-link-button" onClick={() => removeStaged(s.key)}>
                    Remove
                  </button>
                ) : null}
              </div>
            </ToyCard>
          ))}
          <ArcadeButton variant="mint" size="xl" fullWidth disabled={busy} onClick={uploadAll}>
            {busy ? "Dropping…" : staged.length === 1 ? "🎁 Drop It!" : `🎁 Drop All ${staged.length}!`}
          </ArcadeButton>
        </section>
      ) : null}

      <section aria-labelledby="my-drops-h" className="rr-stack">
        <h3 id="my-drops-h" className="rr-h3">
          🔒 My Drops <span className="rr-muted">(Private — Only You & GM Can See)</span>
        </h3>
        {myMedia.length === 0 ? (
          <p className="rr-muted">Nothing here yet. Your drops will show up here — nobody else in the family can see them.</p>
        ) : (
          <div className="rr-gallery">
            {myMedia.map((item) => {
              const url = api.mediaFileUrl(token, item);
              return (
                <ToyCard key={item.id} padding="sm" className="rr-gallery-item">
                  <div className="rr-gallery-thumb">
                    {item.kind === "video" ? (
                      <video src={url} muted playsInline preload="metadata" controls />
                    ) : (
                      <img src={url} alt={item.caption || "Your photo"} loading="lazy" />
                    )}
                  </div>
                  {item.happenedAt ? <ToyBadge variant="neutral">📅 {item.happenedAt}</ToyBadge> : null}
                  {item.caption ? <p className="rr-gallery-caption">{item.caption}</p> : null}
                  {item.triviaPrompt ? <p className="rr-hint">🧠 {item.triviaPrompt}</p> : null}
                  {confirmDelete === item.id ? (
                    <div className="rr-row">
                      <ArcadeButton variant="coral" onClick={() => deleteItem(item)}>
                        Yes, delete
                      </ArcadeButton>
                      <ArcadeButton variant="neutral" onClick={() => setConfirmDelete(null)}>
                        Keep it
                      </ArcadeButton>
                    </div>
                  ) : (
                    <ArcadeButton variant="neutral" onClick={() => setConfirmDelete(item.id)}>
                      🗑️ Delete
                    </ArcadeButton>
                  )}
                </ToyCard>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
