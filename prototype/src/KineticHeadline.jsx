import { useLayoutEffect, useRef } from 'react';
import gsap from 'gsap';
import { SplitText } from 'gsap/SplitText';

gsap.registerPlugin(SplitText);

/**
 * Kinetic display headline: masked character reveal via GSAP SplitText.
 * Falls back to plain text when reduced motion is requested.
 */
export default function KineticHeadline({
  as: Tag = 'h2',
  text,
  className = '',
  id,
  reduceMotion = false,
}) {
  const ref = useRef(null);

  useLayoutEffect(() => {
    if (reduceMotion) return undefined;
    const el = ref.current;
    if (!el) return undefined;

    let split;
    const ctx = gsap.context(() => {
      split = SplitText.create(el, {
        type: 'words,chars',
        mask: 'chars',
        autoSplit: true,
        onSplit(self) {
          return gsap.fromTo(
            self.chars,
            { yPercent: 122, skewY: 5, opacity: 0 },
            {
              yPercent: 0,
              skewY: 0,
              opacity: 1,
              duration: 0.46,
              ease: 'expo.out',
              stagger: { each: 0.018, from: 'start' },
              overwrite: true,
            },
          );
        },
      });
    }, el);

    return () => {
      if (split) split.revert();
      ctx.revert();
    };
  }, [text, reduceMotion]);

  return (
    <Tag ref={ref} id={id} className={className}>
      {text}
    </Tag>
  );
}
