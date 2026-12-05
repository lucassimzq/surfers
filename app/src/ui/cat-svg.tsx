import { useId, type CSSProperties } from 'react';
import { avatarTone, defaultAccessoryOf, type AvatarAccessoryId, type AvatarId } from '../shared/avatars';

// Clean single-color Surfers cat SVG (viewBox 16 17 86 86):
// Fixed 3/4-right round mochi silhouette in one brilliant color, crisp blinking vertical pill eyes,
// clean floating flat look (no background or border), and optional single-tone surfer accessories (none by default).

const HEAD_PATH =
  'M 59.0 39.5 ' +
  'C 64.8 39.5, 69.2 40.2, 72.6 41.3 ' +
  'C 76.6 34.8, 81.2 31.8, 84.8 32.8 ' +
  'C 88.2 33.8, 89.8 37.5, 90.0 42.6 ' +
  'C 90.2 46.0, 90.1 48.8, 89.8 51.0 ' +
  'C 94.6 57.8, 96.6 66.2, 95.3 75.2 ' +
  'C 93.2 87.6, 80.2 96.0, 60.0 96.0 ' +
  'C 39.0 96.0, 25.4 87.6, 23.6 74.6 ' +
  'C 22.3 65.2, 24.6 56.8, 29.2 50.2 ' +
  'C 28.4 44.6, 28.8 37.2, 32.0 32.8 ' +
  'C 35.2 28.8, 40.4 31.2, 46.2 40.5 ' +
  'C 49.8 39.8, 54.2 39.5, 59.0 39.5 Z';

const EAR_NEAR_OUTER =
  'M 29.2 50.2 C 28.4 44.6, 28.8 37.2, 32.0 32.8 C 35.2 28.8, 40.4 31.2, 46.2 40.5 C 40.8 43.2, 34.8 46.6, 29.2 50.2 Z';
const EAR_FAR_OUTER =
  'M 72.6 41.3 C 76.6 34.8, 81.2 31.8, 84.8 32.8 C 88.2 33.8, 89.8 37.5, 90.0 42.6 C 90.2 46.0, 90.1 48.8, 89.8 51.0 C 84.2 47.4, 78.2 44.0, 72.6 41.3 Z';

function AccessoryBehind({ id, shade }: { id: AvatarAccessoryId; shade: string }) {
  if (id !== 'surfboard') return null;
  return (
    <g transform="translate(26, 64) rotate(-17)">
      <path d="M 0 -29 C 8.8 -18, 10.2 2, 7.6 18 C 6.2 23.5, 3.2 26.5, 0 26.5 C -3.2 26.5, -6.2 23.5, -7.6 18 C -10.2 2, -8.8 -18, 0 -29 Z" fill={shade} />
    </g>
  );
}

function AccessoryClipped({ id, shade }: { id: AvatarAccessoryId; shade: string }) {
  switch (id) {
    case 'sunglasses':
      return (
        <>
          <path d="M 46 49.0 L 26 53.0" stroke={shade} strokeWidth="2.6" strokeLinecap="round" />
          <path d="M 81 49.0 L 94 51.5" stroke={shade} strokeWidth="2.4" strokeLinecap="round" />
        </>
      );
    case 'goggles':
      return (
        <>
          <path d="M 22 55.5 Q 32 50.5 44 49.0" stroke={shade} strokeWidth="3.6" strokeLinecap="round" fill="none" />
          <path d="M 81 49.0 Q 89 50.5 96 54.0" stroke={shade} strokeWidth="3.6" strokeLinecap="round" fill="none" />
        </>
      );
    case 'bandana':
      return <path d="M 22 55.0 C 40 46.8, 76 46.8, 96 54.0 L 96 47.5 C 76 40.5, 40 40.5, 22 48.8 Z" fill={shade} />;
    default:
      return null;
  }
}

function AccessoryFront({ id, shade }: { id: AvatarAccessoryId; shade: string }) {
  switch (id) {
    case 'backwards-cap':
      return (
        <>
          <path d="M 44 40.5 C 36 40.2, 29 41.8, 26.8 44.6 C 26.4 46.2, 30.0 47.4, 36.8 46.2 C 41.0 45.4, 44.5 43.8, 47.5 42.2 Z" fill={shade} />
          <path d="M 43 41.2 C 44.2 28.0, 53.5 23.4, 63.5 23.8 C 72.5 24.2, 77.8 30.6, 78.8 40.6 C 68.2 37.8, 52.8 38.0, 43 41.2 Z" fill={shade} />
          <circle cx="61.5" cy="23.2" r="2.6" fill={shade} />
        </>
      );
    case 'hibiscus':
      return (
        <g transform="translate(32.5, 44.5)">
          <ellipse cx="0" cy="-5.2" rx="4.0" ry="5.2" fill={shade} />
          <ellipse cx="5.0" cy="-1.6" rx="4.0" ry="5.2" transform="rotate(72 5.0 -1.6)" fill={shade} />
          <ellipse cx="3.1" cy="4.2" rx="4.0" ry="5.2" transform="rotate(144 3.1 4.2)" fill={shade} />
          <ellipse cx="-3.1" cy="4.2" rx="4.0" ry="5.2" transform="rotate(216 -3.1 4.2)" fill={shade} />
          <ellipse cx="-5.0" cy="-1.6" rx="4.0" ry="5.2" transform="rotate(288 -5.0 -1.6)" fill={shade} />
        </g>
      );
    case 'beanie':
      return (
        <>
          <circle cx="60.0" cy="21.5" r="3.8" fill={shade} />
          <path d="M 44.0 40.2 C 45.0 28.0, 52.2 22.8, 60.5 23.0 C 69.2 23.3, 75.0 29.0, 76.0 40.2 Z" fill={shade} />
          <path d="M 41.8 40.2 C 50.5 36.2, 69.0 36.2, 78.2 40.5 C 79.4 42.8, 77.8 45.4, 75.0 45.2 C 66.5 42.2, 51.8 42.2, 44.2 45.0 C 41.4 45.2, 40.5 42.6, 41.8 40.2 Z" fill={shade} />
        </>
      );
    case 'sunglasses':
      return (
        <>
          <path d="M 61.2 48.6 Q 63.6 46.6 66.2 48.6" stroke={shade} strokeWidth="2.6" strokeLinecap="round" fill="none" />
          <circle cx="53.4" cy="49.0" r="7.4" fill={shade} />
          <ellipse cx="73.6" cy="49.0" rx="6.8" ry="7.2" fill={shade} />
        </>
      );
    case 'straw-hat':
      return (
        <g transform="rotate(-6 59 39)">
          <ellipse cx="59.5" cy="39.5" rx="25.0" ry="6.4" fill={shade} />
          <path d="M 45.0 38.6 C 46.2 26.8, 53.5 23.4, 61.5 23.8 C 69.2 24.2, 74.0 29.4, 74.8 38.2 Z" fill={shade} />
        </g>
      );
    case 'bucket-hat':
      return (
        <g transform="rotate(-3 59 41)">
          <path d="M 41.5 41.0 L 45.2 26.8 C 52.5 24.0, 66.5 24.0, 73.8 27.0 L 77.2 41.0 Z" fill={shade} />
          <path d="M 30.5 46.2 C 39.5 38.6, 78.5 38.6, 87.5 46.4 C 88.5 48.8, 84.5 49.8, 80.2 48.2 C 70.0 44.2, 48.5 44.2, 38.2 48.2 C 33.8 49.8, 29.5 48.6, 30.5 46.2 Z" fill={shade} />
        </g>
      );
    case 'goggles':
      return (
        <path d="M 45.5 42.4 C 52.0 40.6, 74.5 40.6, 80.8 42.8 C 84.0 44.0, 84.6 49.4, 82.0 52.8 C 78.8 55.6, 71.8 55.2, 66.8 52.6 C 64.5 51.4, 62.2 51.4, 59.8 52.6 C 54.8 55.2, 47.6 55.6, 44.2 52.8 C 41.5 49.4, 42.2 44.0, 45.5 42.4 Z" fill={shade} />
      );
    case 'seashell':
      return (
        <g transform="translate(33.5, 45.5) rotate(-18)">
          <path d="M 0 4.6 C -6.2 3.8, -8.8 -2.6, -6.6 -6.2 C -4.4 -8.4, -2.2 -7.0, 0 -8.4 C 2.2 -7.0, 4.4 -8.4, 6.6 -6.2 C 8.8 -2.6, 6.2 3.8, 0 4.6 Z" fill={shade} />
        </g>
      );
    case 'bandana':
      return (
        <>
          <circle cx="27.2" cy="52.6" r="3.2" fill={shade} />
          <path d="M 25.8 53.6 L 19.6 58.6 L 22.6 61.0 L 27.6 55.2 Z" fill={shade} />
        </>
      );
    case 'sailor-cap':
      return (
        <g transform="rotate(-5 60 37)">
          <path d="M 43.0 37.5 C 44.0 26.2, 53.0 23.2, 61.8 23.6 C 70.6 24.0, 76.2 28.2, 77.0 37.5 Z" fill={shade} />
          <path d="M 57.0 39.4 C 66.5 38.4, 77.8 39.4, 83.8 42.4 C 83.8 44.4, 79.0 45.2, 71.5 44.2 C 65.2 43.2, 59.2 41.8, 57.0 39.4 Z" fill={shade} />
        </g>
      );
    case 'lei':
      return (
        <g>
          <circle cx="42" cy="92.5" r="4.0" fill={shade} />
          <circle cx="51" cy="95.4" r="4.2" fill={shade} />
          <circle cx="60" cy="96.5" r="4.3" fill={shade} />
          <circle cx="69" cy="95.4" r="4.2" fill={shade} />
          <circle cx="78" cy="92.5" r="4.0" fill={shade} />
        </g>
      );
    default:
      return null;
  }
}

export function CatSvg({ id, accessory, noBlink }: { id: AvatarId; accessory?: AvatarAccessoryId; noBlink?: boolean }) {
  const clipId = useId();
  const tone = avatarTone(id);
  const acc = accessory ?? defaultAccessoryOf(id);
  const eyeClass = noBlink ? undefined : 'cat-eye';
  const fill = `var(--c-fill, ${tone.fill})`;
  const shade = `var(--c-shade, ${tone.shade})`;
  const eye = `var(--c-eye, ${tone.eye})`;
  const style = {
    '--c-fill-d': tone.fill,
    '--c-fill-l': tone.fillLight ?? tone.fill,
    '--c-shade-d': tone.shade,
    '--c-shade-l': tone.shadeLight ?? tone.shade,
    '--c-eye-d': tone.eye,
    '--c-eye-l': tone.eyeLight ?? tone.eye,
  } as CSSProperties;

  return (
    <svg className="avatar-svg" style={style} viewBox="16 17 86 86" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <path d={HEAD_PATH} />
        </clipPath>
      </defs>
      <g transform="rotate(-3.2 60 66)">
        <AccessoryBehind id={acc} shade={shade} />
        <g clipPath={`url(#${clipId})`}>
          <rect width="120" height="120" fill={fill} />
          <AccessoryClipped id={acc} shade={shade} />
        </g>
        <rect className={eyeClass} x="53.4" y="62.0" width="8.4" height="15.2" rx="4.2" fill={eye} />
        <rect className={eyeClass} x="75.2" y="62.0" width="7.8" height="15.0" rx="3.9" fill={eye} />
        <AccessoryFront id={acc} shade={shade} />
        {acc === 'bucket-hat' && (
          <>
            <path d={EAR_NEAR_OUTER} fill={fill} />
            <path d={EAR_FAR_OUTER} fill={fill} />
          </>
        )}
      </g>
    </svg>
  );
}
