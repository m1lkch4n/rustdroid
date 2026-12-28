// Wallpaper controls for ENGINE -> OTHER: file pick, preview, fit, dim,
// show/hide and remove. UI only: the file is previewed through an object URL.
// States: :focus-visible, :hover (fine pointers), :active, :disabled are
// defined in wallpaper.css.
import { useEffect, useRef } from 'react';
import { WALLPAPER_MAX_DIM } from './model.js';

const formatBytes = (bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '--';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
};

export default function WallpaperControls({
  wallpaper,
  media,
  nativeAvailable,
  nativePick,
  reduceMotion,
  error,
  onChange,
  onPick,
  onNativePick,
  onClear,
}) {
  const inputRef = useRef(null);
  const videoRef = useRef(null);

  // Reduced motion: show the first frame instead of a looping preview.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (reduceMotion) video.pause();
    else video.play().catch(() => {});
  }, [reduceMotion, media?.url]);

  const pickFile = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onPick(file);
  };

  return (
    <section className="wp-controls" aria-label="Wallpaper settings">
      <div className="wp-head">
        <span className="wp-title">WALLPAPER</span>
        <span className="wp-state">{media ? (wallpaper.enabled ? 'ON' : 'HIDDEN') : 'NONE'}</span>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept="image/*,video/*"
        className="wp-file"
        aria-label="Choose wallpaper file"
        onChange={pickFile}
        tabIndex={-1}
        aria-hidden="true"
      />

      {media ? (
        <>
          <div className="wp-preview">
            {media.kind === 'video' ? (
              <video ref={videoRef} src={media.url} muted loop playsInline preload="metadata" />
            ) : (
              <img src={media.url} alt="" />
            )}
          </div>
          <div className="wp-meta">
            <span className="wp-name">{media.name}</span>
            <span className="wp-size">
              {media.kind.toUpperCase()} // {formatBytes(media.size)}
            </span>
          </div>

          <div className="wp-row">
            <span className="wp-label">FIT</span>
            <div className="wp-seg" role="group" aria-label="Wallpaper fit">
              {['FILL', 'FIT'].map((fit) => (
                <button
                  key={fit}
                  type="button"
                  className={`seg-btn${wallpaper.fit === fit ? ' is-active' : ''}`}
                  aria-pressed={wallpaper.fit === fit}
                  data-jelly="1"
                  data-press-scale="0.93"
                  onClick={() => onChange({ ...wallpaper, fit })}
                >
                  {fit}
                </button>
              ))}
            </div>
          </div>

          <div className="wp-row">
            <label className="wp-label" htmlFor="wp-dim">
              DIM
            </label>
            <input
              id="wp-dim"
              className="wp-range"
              type="range"
              min="0"
              max={WALLPAPER_MAX_DIM}
              step="5"
              value={wallpaper.dim}
              aria-label="Wallpaper dim percentage"
              onChange={(event) =>
                onChange({ ...wallpaper, dim: Number(event.target.value) })
              }
            />
            <samp className="wp-value">{wallpaper.dim}%</samp>
          </div>

          <div className="wp-actions">
            <button
              type="button"
              className="wp-text"
              aria-pressed={wallpaper.enabled}
              data-jelly="1"
              data-press-scale="0.95"
              onClick={() => onChange({ ...wallpaper, enabled: !wallpaper.enabled })}
            >
              {wallpaper.enabled ? 'HIDE' : 'SHOW'}
            </button>
            <button
              type="button"
              className="wp-text wp-text--danger"
              data-jelly="1"
              data-press-scale="0.95"
              onClick={onClear}
            >
              REMOVE
            </button>
          </div>
        </>
      ) : (
        <p className="wp-empty">NO WALLPAPER // THE SCENE STAYS VISIBLE</p>
      )}

      {error ? (
        <p className="wp-error" role="alert">
          {error}
        </p>
      ) : null}

      <button
        type="button"
        className="wp-pick"
        data-jelly="1"
        data-press-scale="0.97"
        onClick={() => (nativePick && onNativePick ? onNativePick() : inputRef.current?.click())}
      >
        {media ? 'REPLACE FILE' : 'CHOOSE FILE'}
      </button>

      <p className="wp-note">
        {nativeAvailable
          ? 'SAF STORAGE // PERSISTENT IN APK'
          : 'SESSION PREVIEW // SAF PERSIST IN APK'}
      </p>
    </section>
  );
}
