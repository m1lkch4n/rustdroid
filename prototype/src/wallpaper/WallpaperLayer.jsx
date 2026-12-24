// Full-screen user wallpaper layer. Sits above the WebGL canvas (both z0) and
// below the HUD scrim (z1). Decorative: hidden from assistive technology.
import { useEffect, useRef } from 'react';
import './wallpaper.css';

export default function WallpaperLayer({ wallpaper, media, reduceMotion }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (reduceMotion) {
      video.pause();
    } else {
      video.play().catch(() => {});
    }
  }, [reduceMotion, media?.url]);

  if (!wallpaper.enabled || !media?.url) return null;

  return (
    <div className="wallpaper-layer" data-fit={wallpaper.fit} aria-hidden="true">
      {media.kind === 'video' ? (
        <video
          ref={videoRef}
          className="wallpaper-media"
          src={media.url}
          muted
          loop
          playsInline
          preload="metadata"
        />
      ) : (
        <img className="wallpaper-media" src={media.url} alt="" decoding="async" />
      )}
      <div
        className="wallpaper-dim"
        style={{ '--wallpaper-dim': String(wallpaper.dim / 100) }}
      />
    </div>
  );
}
