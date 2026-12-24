import { useState } from "react";
import { displayPhotoUrl } from "../../lib/photoCache";

export function StagePhoto({ url, alt }: { url: string; alt: string }) {
  const [loaded, setLoaded] = useState("");
  return (
    <img
      key={url}
      className="rr-stage-photo"
      src={displayPhotoUrl(url, 1600)}
      decoding="async"
      fetchPriority="high"
      alt={alt}
      data-loaded={loaded === url}
      onLoad={() => setLoaded(url)}
    />
  );
}
