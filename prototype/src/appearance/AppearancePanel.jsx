// Appearance panel (ENGINE -> INTERFACE): accent, radius, text scale, density,
// animations, HUD visibility and UI profiles. No-Box HUD: hairline rows,
// square corners, existing tokens, touch targets >= 48px, micro text >= 12px.
// States: :focus-visible, :hover (fine pointers), :active, :disabled are
// defined in appearance.css.
import { useRef } from 'react';
import {
  ACCENT_OPTIONS,
  ANIMATION_OPTIONS,
  DENSITY_OPTIONS,
  RADIUS_MAX,
  TEXT_SCALE_MAX,
  TEXT_SCALE_MIN,
  VISIBILITY_KEYS,
  contrastRatio,
  requestedAccentHex,
  resolveAccent,
} from './model.js';
import './appearance.css';

const VISIBILITY_LABELS = {
  status: 'STATUS',
  engine: 'ENGINE',
  lastWorld: 'LAST WORLD',
};

function Seg({ label, options, value, onChange, groupLabel }) {
  const labelId = `appearance-${groupLabel}-label`;
  return (
    <div className="appearance-row">
      <span className="appearance-label" id={labelId}>
        {label}
      </span>
      <div className="appearance-seg" role="group" aria-labelledby={labelId}>
        {options.map((option) => (
          <button
            key={option}
            type="button"
            className={`seg-btn${option === value ? ' is-active' : ''}`}
            aria-pressed={option === value}
            data-jelly="1"
            data-press-scale="0.93"
            onClick={() => onChange(option)}
          >
            {option}
          </button>
        ))}
      </div>
    </div>
  );
}

function Range({ id, label, min, max, step, value, unit, onChange }) {
  return (
    <div className="appearance-row">
      <label className="appearance-label" htmlFor={id}>
        {label}
      </label>
      <input
        id={id}
        className="appearance-range"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={`${label} ${value}${unit}`}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <samp className="appearance-value">
        {value}
        {unit}
      </samp>
    </div>
  );
}

export default function AppearancePanel({
  appearance,
  profiles,
  activeProfileId,
  onSelectProfile,
  onChange,
  onApplyProfile,
  onDuplicateProfile,
  onDeleteProfile,
  onExport,
  onImport,
  onReset,
  note,
}) {
  const importRef = useRef(null);
  const accent = resolveAccent(appearance);
  const requested = requestedAccentHex(appearance);
  const ratio = requested ? contrastRatio(requested) : accent.ratio;

  const handleImport = (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) onImport(file);
  };

  return (
    <section className="appearance appearance--embedded" aria-label="Appearance and UI profiles">
      <div className="appearance-body" id="appearance-body">
        <div className="appearance-row appearance-row--accent">
          <span className="appearance-label" id="appearance-accent-label">
            ACCENT
          </span>
          <div className="appearance-swatches" role="group" aria-labelledby="appearance-accent-label">
            {ACCENT_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                className={`appearance-swatch is-${option.toLowerCase()}${
                  appearance.accent === option ? ' is-active' : ''
                }`}
                aria-pressed={appearance.accent === option}
                aria-label={`Accent ${option}`}
                data-jelly="1"
                data-press-scale="0.94"
                onClick={() => onChange({ accent: option })}
              >
                <span className="appearance-swatch-dot" aria-hidden="true" />
                <span className="appearance-swatch-label">{option}</span>
              </button>
            ))}
            {appearance.accent === 'CUSTOM' && (
              <input
                className="appearance-color"
                type="color"
                aria-label="Custom accent colour"
                value={appearance.accentHex || '#ff5b1f'}
                onChange={(event) => onChange({ accentHex: event.target.value })}
              />
            )}
          </div>
        </div>
        <p className={`appearance-contrast${ratio >= 4.5 ? ' is-ok' : ' is-low'}`}>
          CONTRAST {ratio.toFixed(2)}:1 {ratio >= 4.5 ? '// AA' : '// AUTO-LIFTED FOR AA'}
        </p>

        <Range
          id="appearance-radius"
          label="RADIUS"
          min={0}
          max={RADIUS_MAX}
          step={1}
          value={appearance.radius}
          unit="PX"
          onChange={(radius) => onChange({ radius })}
        />
        <Range
          id="appearance-text-scale"
          label="TEXT SCALE"
          min={TEXT_SCALE_MIN}
          max={TEXT_SCALE_MAX}
          step={5}
          value={appearance.textScale}
          unit="%"
          onChange={(textScale) => onChange({ textScale })}
        />

        <Seg
          label="DENSITY"
          groupLabel="density"
          options={DENSITY_OPTIONS}
          value={appearance.density}
          onChange={(density) => onChange({ density })}
        />
        <Seg
          label="ANIMATIONS"
          groupLabel="animations"
          options={ANIMATION_OPTIONS}
          value={appearance.animations}
          onChange={(animations) => onChange({ animations })}
        />

        <div className="appearance-row">
          <span className="appearance-label" id="appearance-visibility-label">
            VISIBILITY
          </span>
          <div className="appearance-seg" role="group" aria-labelledby="appearance-visibility-label">
            {VISIBILITY_KEYS.map((key) => (
              <button
                key={key}
                type="button"
                className={`seg-btn${appearance.visibility[key] ? ' is-active' : ''}`}
                aria-pressed={appearance.visibility[key]}
                data-jelly="1"
                data-press-scale="0.93"
                onClick={() =>
                  onChange({
                    visibility: { ...appearance.visibility, [key]: !appearance.visibility[key] },
                  })
                }
              >
                {VISIBILITY_LABELS[key]}
              </button>
            ))}
          </div>
        </div>

        <div className="appearance-row appearance-row--profile">
          <label className="appearance-label" htmlFor="appearance-profile">
            PROFILE
          </label>
          <span className="appearance-select-wrap">
            <select
              id="appearance-profile"
              className="appearance-select"
              aria-label="UI profile"
              value={activeProfileId}
              onChange={(event) => onSelectProfile(event.target.value)}
            >
              {profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
            <span className="appearance-select-chevron" aria-hidden="true">
              ▾
            </span>
          </span>
        </div>

        <div className="appearance-actions appearance-actions--profile">
          <button
            type="button"
            className="appearance-apply"
            data-jelly="1"
            data-press-scale="0.96"
            onClick={onApplyProfile}
          >
            APPLY
          </button>
          <button
            type="button"
            className="appearance-text"
            data-jelly="1"
            data-press-scale="0.96"
            onClick={onDuplicateProfile}
          >
            DUPLICATE
          </button>
          <button
            type="button"
            className="appearance-text appearance-text--danger"
            data-jelly="1"
            data-press-scale="0.96"
            disabled={activeProfileId === 'default'}
            onClick={onDeleteProfile}
          >
            DELETE
          </button>
        </div>

        <div className="appearance-actions appearance-actions--utility">
          <button
            type="button"
            className="appearance-text"
            data-jelly="1"
            data-press-scale="0.96"
            onClick={onExport}
          >
            EXPORT
          </button>
          <button
            type="button"
            className="appearance-text"
            data-jelly="1"
            data-press-scale="0.96"
            onClick={() => importRef.current?.click()}
          >
            IMPORT
          </button>
          <button
            type="button"
            className="appearance-text"
            data-jelly="1"
            data-press-scale="0.96"
            onClick={onReset}
          >
            RESET
          </button>
        </div>

        <input
          ref={importRef}
          type="file"
          accept="application/json,.json"
          className="appearance-file"
          aria-label="Import appearance profile"
          onChange={handleImport}
          tabIndex={-1}
          aria-hidden="true"
        />

        {note ? (
          <p className="appearance-note" role="status">
            {note}
          </p>
        ) : null}
      </div>
    </section>
  );
}
