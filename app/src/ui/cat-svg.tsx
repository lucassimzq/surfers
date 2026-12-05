import { useId, type CSSProperties } from 'react';
import type { AvatarAccessoryId, AvatarId } from '../shared/avatars';

// Natural ink & fur Surfers cat SVG (viewBox 16 17 86 86):
// Fixed 3/4-right round mochi silhouette, crisp blinking vertical pill eyes,
// calm editorial neutral fur tones (charcoal, ivory, oat, slate, espresso, muted terracotta),
// no pink ears, no colored noses, and no accessories.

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

type CoatPalette = {
  coat: string;
  coatLight?: string;
  eye: string;
};

const PALETTES: Record<string, CoatPalette> = {
  'british-shorthair': { coat: '#7E8694', eye: '#141518' },
  calico: { coat: '#EAE4DC', eye: '#141518' },
  'maine-coon': { coat: '#5E534B', eye: '#F3EFEA' },
  'orange-tabby': { coat: '#C7AE91', eye: '#141518' },
  siamese: { coat: '#E6DED2', eye: '#141518' },
  tuxedo: { coat: '#EAE6DF', eye: '#141518' },
  bombay: { coat: '#2C2E36', coatLight: '#22242A', eye: '#F3F3F5' },
  ragdoll: { coat: '#D5CBBF', eye: '#141518' },
  'silver-tabby': { coat: '#C4C8D0', eye: '#141518' },
  bengal: { coat: '#C2AA8A', eye: '#141518' },
  abyssinian: { coat: '#A67C65', eye: '#141518' },
  'snow-white': { coat: '#F0EDE7', coatLight: '#DCD9D2', eye: '#141518' },
  captain: { coat: '#8E94A0', eye: '#141518' },
};

function BreedMarkings({ id }: { id: AvatarId }) {
  switch (id) {
    case 'british-shorthair':
      return <ellipse cx="66" cy="83" rx="20" ry="11" fill="#959DAC" opacity="0.45" />;
    case 'calico':
      return (
        <>
          <path d="M 16 24 L 58 24 C 56 40, 51 50, 42 56 C 33 61, 24 59, 16 55 Z" fill="#C47D59" />
          <path d="M 70 24 L 104 24 L 104 60 C 96 58, 90 54, 85 48 C 79 42, 74 35, 70 24 Z" fill="#323338" />
        </>
      );
    case 'maine-coon':
      return <ellipse cx="68" cy="84" rx="19" ry="11" fill="#7D7066" opacity="0.48" />;
    case 'orange-tabby':
      return (
        <>
          <rect x="65.2" y="41.5" width="3.8" height="10.5" rx="1.9" fill="#8C6E4F" />
          <path d="M 56.8 44.0 Q 58.6 48.8 59.6 51.8" stroke="#8C6E4F" strokeWidth="3.2" strokeLinecap="round" fill="none" />
          <path d="M 77.8 44.0 Q 76.0 48.8 75.0 51.8" stroke="#8C6E4F" strokeWidth="3.2" strokeLinecap="round" fill="none" />
        </>
      );
    case 'siamese':
      return (
        <>
          <path d="M 18 24 L 49 24 L 46 46 C 37 49, 29 52, 20 55 Z" fill="#4D423B" />
          <path d="M 69 24 L 100 24 L 98 55 C 89 52, 81 49, 72 46 Z" fill="#4D423B" />
          <ellipse cx="69.0" cy="76.0" rx="18" ry="10.5" fill="#6E5F56" opacity="0.65" />
        </>
      );
    case 'tuxedo':
      return (
        <path d="M 16 24 L 104 24 L 104 60 C 96 59, 90 55, 85 51 C 78 47, 71 50, 66.5 55.5 C 58.5 49, 47.5 49, 40 56.5 C 33.5 63, 27 69, 16 70 Z" fill="#2A2C33" />
      );
    case 'bombay':
      return <ellipse cx="66" cy="83" rx="19" ry="10" fill="#3A3D47" opacity="0.5" />;
    case 'ragdoll':
      return (
        <>
          <path d="M 16 24 L 54 24 C 50 38, 44 48, 35 56 C 28 62, 22 65, 16 66 Z" fill="#9B8E82" opacity="0.72" />
          <path d="M 72 24 L 104 24 L 104 58 C 96 56, 90 52, 85 46 C 78 40, 74 34, 72 24 Z" fill="#9B8E82" opacity="0.72" />
        </>
      );
    case 'silver-tabby':
    case 'captain':
      return (
        <>
          <rect x="65.2" y="41.5" width="3.8" height="10.5" rx="1.9" fill="#5A606B" />
          <path d="M 56.8 44.0 Q 58.6 48.8 59.6 51.8" stroke="#5A606B" strokeWidth="3.2" strokeLinecap="round" fill="none" />
          <path d="M 77.8 44.0 Q 76.0 48.8 75.0 51.8" stroke="#5A606B" strokeWidth="3.2" strokeLinecap="round" fill="none" />
        </>
      );
    case 'bengal':
      return (
        <>
          <ellipse cx="66" cy="48.5" rx="4.2" ry="3.0" fill="#755E44" />
          <ellipse cx="52.5" cy="52.0" rx="3.2" ry="2.2" transform="rotate(-14 52.5 52.0)" fill="#755E44" />
          <ellipse cx="78.5" cy="52.0" rx="3.0" ry="2.1" transform="rotate(14 78.5 52.0)" fill="#755E44" />
          <ellipse cx="33.0" cy="65.5" rx="4.0" ry="2.8" fill="#755E44" />
        </>
      );
    case 'abyssinian':
      return (
        <>
          <path d="M 20 24 L 44 24 L 40 38 C 34 37, 27 38, 20 40 Z" fill="#664838" />
          <path d="M 74 24 L 98 24 L 98 40 C 91 38, 84 37, 78 38 Z" fill="#664838" />
        </>
      );
    default:
      return null;
  }
}

export function CatSvg({ id, noBlink }: { id: AvatarId; accessory?: AvatarAccessoryId; noBlink?: boolean }) {
  const clipId = useId();
  const pal = PALETTES[id] || PALETTES['british-shorthair'];
  const eyeClass = noBlink ? undefined : 'cat-eye';
  const fill = `var(--c-fill, ${pal.coat})`;
  const style = {
    '--c-fill-d': pal.coat,
    '--c-fill-l': pal.coatLight ?? pal.coat,
  } as CSSProperties;

  return (
    <svg className="avatar-svg" style={style} viewBox="16 17 86 86" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <path d={HEAD_PATH} />
        </clipPath>
      </defs>
      <g transform="rotate(-3.2 60 66)">
        <g clipPath={`url(#${clipId})`}>
          <rect width="120" height="120" fill={fill} />
          <BreedMarkings id={id} />
        </g>
        <rect className={eyeClass} x="53.8" y="62.5" width="7.8" height="14.4" rx="3.9" fill={pal.eye} />
        <rect className={eyeClass} x="75.6" y="62.5" width="7.2" height="14.2" rx="3.6" fill={pal.eye} />
      </g>
    </svg>
  );
}
