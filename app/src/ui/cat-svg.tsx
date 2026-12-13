import { useId } from 'react';
import type { AvatarAccessoryId, AvatarId } from '../shared/avatars';

// Standard composable 2D Surfers cat SVG (viewBox 16.67 20.71 86 86, centred on the tilted head's drawn box:
// x 23.43–95.91, y 31.35–96.07, so the cat sits exactly in the middle of its circle; it was 3.7 units low):
// Fixed 3/4-right round mochi cat silhouette, fixed vertical pill eyes + tiny nose,
// 12 distinct natural cat breeds (British Shorthair, Calico, Maine Coon, Orange Tabby,
// Siamese, Tuxedo, Bombay, Ragdoll, Silver Tabby, Bengal, Abyssinian, Turkish Angora + Captain),
// clean floating flat look (no background, border, or accessories), and organic eye blink.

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

const INNER_EAR_NEAR =
  'M 34.6 36.8 C 33.2 37.4, 32.5 39.6, 32.9 43.0 C 33.2 45.6, 34.4 47.4, 36.6 47.4 C 39.0 47.4, 41.0 45.6, 41.4 43.7 C 41.7 41.8, 38.0 35.6, 34.6 36.8 Z';
const INNER_EAR_FAR =
  'M 83.2 37.6 C 84.6 37.8, 85.6 39.8, 85.6 42.9 C 85.6 45.5, 84.5 47.2, 82.6 47.2 C 80.8 47.2, 79.3 45.7, 79.0 44.0 C 78.7 42.3, 81.0 37.3, 83.2 37.6 Z';

const NOSE_PATH =
  'M 66.2 75.2 C 66.2 74.3, 72.0 74.3, 72.0 75.2 C 72.0 76.5, 70.1 78.5, 69.1 78.5 C 68.1 78.5, 66.2 76.5, 66.2 75.2 Z';

type BreedPalette = {
  coat: string;
  ear: string;
  eye: string;
  nose: string;
};

const PALETTES: Record<string, BreedPalette> = {
  'british-shorthair': { coat: '#8E9BB0', ear: '#C7BAC3', eye: '#231E1B', nose: '#4E586B' },
  calico: { coat: '#FFFBF4', ear: '#F3B7B2', eye: '#231E1B', nose: '#E899A1' },
  'maine-coon': { coat: '#A37C58', ear: '#EFE1CA', eye: '#231E1B', nose: '#593B28' },
  'orange-tabby': { coat: '#F39B4A', ear: '#FCD8B0', eye: '#231E1B', nose: '#E0867E' },
  siamese: { coat: '#F6EDE0', ear: '#8C7266', eye: '#231E1B', nose: '#3C2D25' },
  tuxedo: { coat: '#FCFAF6', ear: '#C99DA2', eye: '#231E1B', nose: '#E89CA4' },
  bombay: { coat: '#2E3037', ear: '#585562', eye: '#F7CA57', nose: '#55505C' },
  ragdoll: { coat: '#FBF9F5', ear: '#E9C3C7', eye: '#231E1B', nose: '#E8A2AA' },
  'silver-tabby': { coat: '#CFD6DE', ear: '#E8C4C8', eye: '#231E1B', nose: '#D48A8F' },
  bengal: { coat: '#E3A94D', ear: '#F5D8A8', eye: '#231E1B', nose: '#7D482A' },
  abyssinian: { coat: '#CC724C', ear: '#F2CEAC', eye: '#231E1B', nose: '#733520' },
  'snow-white': { coat: '#FFFFFF', ear: '#F5B7C0', eye: '#231E1B', nose: '#EC99A6' },
  captain: { coat: '#9A9FA8', ear: '#DFB8C0', eye: '#231E1B', nose: '#6F646B' },
};

function BreedMarkings({ id }: { id: AvatarId }) {
  switch (id) {
    case 'british-shorthair':
      return <ellipse cx="66" cy="82" rx="20" ry="12" fill="#A3AFC3" opacity="0.45" />;
    case 'calico':
      return (
        <>
          <path d="M 16 24 L 58 24 C 56 40, 51 50, 42 56 C 33 61, 24 59, 16 55 Z" fill="#EB893D" />
          <path d="M 70 24 L 104 24 L 104 60 C 96 58, 90 54, 85 48 C 79 42, 74 35, 70 24 Z" fill="#393432" />
          <ellipse cx="28" cy="79" rx="12" ry="10" fill="#EB893D" />
          <ellipse cx="93" cy="86" rx="8.5" ry="6.5" fill="#393432" />
        </>
      );
    case 'maine-coon':
      return (
        <>
          <path d="M 20 24 L 44 24 L 40 39 C 34 37.5, 27 39, 20 41 Z" fill="#543A26" />
          <path d="M 74 24 L 98 24 L 98 41 C 91 39, 84 37.5, 78 39 Z" fill="#543A26" />
          <rect x="65.2" y="42" width="4.0" height="11.5" rx="2.0" fill="#593D27" />
          <path d="M 56.8 44.5 Q 58.6 49.8 59.6 53.0" stroke="#593D27" strokeWidth="3.6" strokeLinecap="round" fill="none" />
          <path d="M 77.8 44.5 Q 76.0 49.8 75.0 53.0" stroke="#593D27" strokeWidth="3.6" strokeLinecap="round" fill="none" />
          <path d="M 20 66 Q 29 66.5 37.5 68.5 M 21 74.2 Q 29.5 74.6 37.5 75.2" stroke="#593D27" strokeWidth="3.6" strokeLinecap="round" fill="none" />
          <ellipse cx="68" cy="84.5" rx="20.5" ry="12.5" fill="#F5EBD9" />
        </>
      );
    case 'orange-tabby':
      return (
        <>
          <rect x="65.2" y="40.5" width="4.0" height="11.5" rx="2.0" fill="#D46B21" />
          <path d="M 56.8 43.0 Q 58.6 48.2 59.6 51.5" stroke="#D46B21" strokeWidth="3.5" strokeLinecap="round" fill="none" />
          <path d="M 77.8 43.0 Q 76.0 48.2 75.0 51.5" stroke="#D46B21" strokeWidth="3.5" strokeLinecap="round" fill="none" />
          <path d="M 20 66 Q 29 66.5 37.5 68.5 M 21 74.2 Q 29.5 74.6 37.5 75.2" stroke="#D46B21" strokeWidth="3.6" strokeLinecap="round" fill="none" />
          <ellipse cx="68" cy="85" rx="20" ry="12.5" fill="#FFF0DA" />
        </>
      );
    case 'siamese':
      return (
        <>
          <path d="M 18 24 L 49 24 L 46 46 C 37 49, 29 52, 20 55 Z" fill="#5A4438" />
          <path d="M 69 24 L 100 24 L 98 55 C 89 52, 81 49, 72 46 Z" fill="#5A4438" />
          <ellipse cx="68.5" cy="75.5" rx="24.5" ry="14.5" fill="#B79E8D" opacity="0.5" />
          <ellipse cx="69.0" cy="76.2" rx="19" ry="11.5" fill="#8B6F5F" />
        </>
      );
    case 'tuxedo':
      return (
        <path d="M 16 24 L 104 24 L 104 62 C 96 61, 90 56, 85 52 C 78 48, 71 51, 66.5 56.5 C 58.5 50, 47.5 50, 40 57.5 C 33.5 64, 27 71, 16 72 Z" fill="#32353C" />
      );
    case 'bombay':
      return <ellipse cx="66" cy="82" rx="20.5" ry="11.5" fill="#3B3E48" opacity="0.58" />;
    case 'ragdoll':
      return (
        <>
          <path d="M 16 24 L 56 24 C 52 39, 46 49, 37 58 C 29 64, 23 67, 16 68 Z" fill="#B5A399" />
          <path d="M 16 24 L 47 24 L 42 45 C 33 46, 25 48, 16 51 Z" fill="#89776D" />
          <path d="M 70 24 L 104 24 L 104 60 C 96 58, 90 54, 85 48 C 78 42, 73 35, 70 24 Z" fill="#B5A399" />
          <path d="M 74 24 L 104 24 L 104 49 C 95 46, 88 44, 80 43 Z" fill="#89776D" />
        </>
      );
    case 'silver-tabby':
      return (
        <>
          <rect x="65.2" y="40.5" width="4.0" height="11.5" rx="2.0" fill="#5B6370" />
          <path d="M 56.8 43.0 Q 58.6 48.2 59.6 51.5" stroke="#5B6370" strokeWidth="3.5" strokeLinecap="round" fill="none" />
          <path d="M 77.8 43.0 Q 76.0 48.2 75.0 51.5" stroke="#5B6370" strokeWidth="3.5" strokeLinecap="round" fill="none" />
          <path d="M 20 66 Q 29 66.5 37.5 68.5 M 21 74.2 Q 29.5 74.6 37.5 75.2" stroke="#5B6370" strokeWidth="3.6" strokeLinecap="round" fill="none" />
          <ellipse cx="68" cy="85" rx="20" ry="12.5" fill="#F5F7FA" />
        </>
      );
    case 'bengal':
      return (
        <>
          <ellipse cx="66" cy="49.0" rx="4.8" ry="3.6" fill="#73461E" />
          <ellipse cx="66" cy="49.0" rx="2.1" ry="1.5" fill="#C27C2E" />
          <ellipse cx="52.5" cy="52.5" rx="3.6" ry="2.5" transform="rotate(-14 52.5 52.5)" fill="#73461E" />
          <ellipse cx="78.5" cy="52.5" rx="3.4" ry="2.4" transform="rotate(14 78.5 52.5)" fill="#73461E" />
          <ellipse cx="32.5" cy="65.5" rx="4.8" ry="3.6" fill="#73461E" />
          <ellipse cx="33.0" cy="65.5" rx="2.1" ry="1.5" fill="#C27C2E" />
          <ellipse cx="31.5" cy="77.5" rx="4.0" ry="3.0" fill="#73461E" />
          <ellipse cx="43.0" cy="84.5" rx="3.4" ry="2.3" fill="#73461E" />
          <ellipse cx="68" cy="85.5" rx="19.5" ry="12.2" fill="#FDF4E4" />
        </>
      );
    case 'abyssinian':
      return (
        <>
          <path d="M 20 24 L 44 24 L 40 38 C 34 37, 27 38, 20 40 Z" fill="#853B20" />
          <path d="M 74 24 L 98 24 L 98 40 C 91 38, 84 37, 78 38 Z" fill="#853B20" />
          <ellipse cx="68" cy="82.5" rx="23.5" ry="15" fill="#E9BA91" />
          <ellipse cx="68.5" cy="89.5" rx="14.5" ry="8.5" fill="#F9EBD9" />
        </>
      );
    case 'captain':
      return (
        <>
          <rect x="65.2" y="40.5" width="4.0" height="11.5" rx="2.0" fill="#4F545E" />
          <path d="M 56.8 43.0 Q 58.6 48.2 59.6 51.5" stroke="#4F545E" strokeWidth="3.5" strokeLinecap="round" fill="none" />
          <path d="M 77.8 43.0 Q 76.0 48.2 75.0 51.5" stroke="#4F545E" strokeWidth="3.5" strokeLinecap="round" fill="none" />
          <path d="M 20 66 Q 29 66.5 37.5 68.5 M 21 74.2 Q 29.5 74.6 37.5 75.2" stroke="#4F545E" strokeWidth="3.6" strokeLinecap="round" fill="none" />
          <ellipse cx="68" cy="85" rx="20" ry="12.5" fill="#E8EBF0" />
        </>
      );
    default:
      return null;
  }
}

/** The 86-unit square centred on the tilted head (ios CatAvatar.swift uses the same origin). */
export const CAT_VIEWBOX = "16.67 20.71 86 86";

export function CatSvg({ id, noBlink }: { id: AvatarId; accessory?: AvatarAccessoryId; noBlink?: boolean }) {
  const clipId = useId();
  const pal = PALETTES[id] || PALETTES['british-shorthair'];
  const eyeClass = noBlink ? undefined : 'cat-eye';

  return (
    <svg className="avatar-svg" viewBox={CAT_VIEWBOX} xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <path d={HEAD_PATH} />
        </clipPath>
      </defs>
      <g transform="rotate(-3.2 60 66)">
        <g clipPath={`url(#${clipId})`}>
          <rect width="120" height="120" fill={pal.coat} />
          <BreedMarkings id={id} />
        </g>
        <path d={INNER_EAR_NEAR} fill={pal.ear} />
        <path d={INNER_EAR_FAR} fill={pal.ear} />
        <rect className={eyeClass} x="54.2" y="63.0" width="7.2" height="13.8" rx="3.6" fill={pal.eye} />
        <rect className={eyeClass} x="76.0" y="63.0" width="6.6" height="13.6" rx="3.3" fill={pal.eye} />
        <path d={NOSE_PATH} fill={pal.nose} />
      </g>
    </svg>
  );
}
