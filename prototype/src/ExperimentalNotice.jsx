// Full-screen mandatory No-Box HUD notice shown before any launcher use until
// the user explicitly acknowledges experimental shaders/post-processing.
// No backdrop click / Esc / Back dismissal: only the 48px CONTINUE action.
// States (:focus-visible, :hover, :active, :disabled, reduced motion) live in experimentalNotice.css.
import { useEffect, useRef } from 'react';
import './experimentalNotice.css';

export default function ExperimentalNotice({ onAcknowledge, reduceMotion = false }) {
  const buttonRef = useRef(null);
  const dialogRef = useRef(null);

  useEffect(() => {
    // Make every sibling of the dialog inert for pointers, focus and screen
    // readers while the acknowledgement is pending.
    const node = dialogRef.current;
    const parent = node?.parentElement;
    const siblings = parent ? Array.from(parent.children).filter((el) => el !== node) : [];
    const previous = siblings.map((el) => ({
      el,
      inert: el.getAttribute('inert'),
      ariaHidden: el.getAttribute('aria-hidden'),
    }));
    for (const item of previous) {
      item.el.setAttribute('inert', '');
      item.el.setAttribute('aria-hidden', 'true');
    }
    buttonRef.current?.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape' || event.key === 'Back' || event.key === 'BrowserBack') {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        buttonRef.current?.focus();
      }
    };
    const onPopState = () => {
      // Hardware/browser Back must not bypass the notice.
      try {
        window.history.pushState({ rustdroidNotice: true }, '');
      } catch {
        /* history unavailable */
      }
      buttonRef.current?.focus();
    };
    const previousBack = window.__horizonOnBack;
    window.__horizonOnBack = () => true;
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('popstate', onPopState);
    try {
      window.history.pushState({ rustdroidNotice: true }, '');
    } catch {
      /* history unavailable */
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('popstate', onPopState);
      if (window.__horizonOnBack === undefined || previousBack !== undefined) {
        window.__horizonOnBack = previousBack;
      }
      for (const item of previous) {
        if (item.inert === null) item.el.removeAttribute('inert');
        else item.el.setAttribute('inert', item.inert);
        if (item.ariaHidden === null) item.el.removeAttribute('aria-hidden');
        else item.el.setAttribute('aria-hidden', item.ariaHidden);
      }
    };
  }, []);

  return (
    <div
      ref={dialogRef}
      className={`notice${reduceMotion ? ' is-reduced' : ''}`}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="notice-title"
      aria-describedby="notice-body"
      data-testid="experimental-notice"
    >
      <div className="notice__frame" aria-hidden="true">
        <span className="notice__tick notice__tick--tl" />
        <span className="notice__tick notice__tick--tr" />
        <span className="notice__tick notice__tick--bl" />
        <span className="notice__tick notice__tick--br" />
      </div>
      <div className="notice__grid">
        <header className="notice__head">
          <p className="notice__eyebrow">
            <span className="notice__mark" aria-hidden="true">
              !
            </span>
            RUSTDROID // FIRST RUN ACKNOWLEDGEMENT
          </p>
          <h1 className="notice__title" id="notice-title">
            EXPERIMENTAL
            <br />
            SHADERS
          </h1>
          <p className="notice__meta">
            BUILD <samp>1.0</samp> · M3 <samp>ON</samp> · SSR <samp>ON</samp> · AO <samp>ON</samp>
          </p>
        </header>
        <div className="notice__copy" id="notice-body">
          <p className="notice__lead">
            RUSTDROID 1.0 uses experimental post-processing: M3 (AgX/bloom/auto exposure), SSR
            reflections and AO. Visual glitches or lower FPS are possible.
          </p>
          <p className="notice__hint">
            You can turn shaders off at any time in ENGINE → RENDER SETTINGS. Continue only if you
            understand.
          </p>
          <ul className="notice__list" role="list" aria-label="Experimental shader features">
            <li>
              <span className="tabular-nums">01</span> POST-PROCESSING (M3)
            </li>
            <li>
              <span className="tabular-nums">02</span> SSR REFLECTIONS
            </li>
            <li>
              <span className="tabular-nums">03</span> AMBIENT OCCLUSION
            </li>
          </ul>
          <p className="notice__ru" lang="ru">
            ЭКСПЕРИМЕНТАЛЬНЫЕ ШЕЙДЕРЫ: возможны визуальные глитчи или снижение FPS. Отключить
            можно в ENGINE → RENDER SETTINGS.
          </p>
        </div>
        <div className="notice__action">
          <button
            ref={buttonRef}
            type="button"
            className="notice__continue"
            data-jelly="1"
            data-press-scale="0.97"
            onClick={onAcknowledge}
          >
            <span className="notice__continue-label">I UNDERSTAND // CONTINUE</span>
            <span className="notice__continue-arrow" aria-hidden="true">
              →
            </span>
          </button>
          <p className="notice__foot">
            ACKNOWLEDGEMENT REQUIRED // STORED ON THIS DEVICE
          </p>
        </div>
      </div>
    </div>
  );
}
