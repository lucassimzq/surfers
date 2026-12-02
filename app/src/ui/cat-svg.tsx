import { useId, type CSSProperties } from 'react';
import { AVATAR_IDS, defaultAccessoryOf, type AvatarAccessoryId, type AvatarId } from '../shared/avatars';

// Standard composable 2D surfer cat SVG (viewBox 16 17 86 86):
// Fixed 3/4-right round mochi cat silhouette, fixed vertical pill eyes + tiny nose,
// clean floating flat look (no background or border), organic staggered eye blink, and mix-and-match surfer accessories.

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

const INNER_EAR_NEAR =
  'M 34.6 36.8 C 33.2 37.4, 32.5 39.6, 32.9 43.0 C 33.2 45.6, 34.4 47.4, 36.6 47.4 C 39.0 47.4, 41.0 45.6, 41.4 43.7 C 41.7 41.8, 38.0 35.6, 34.6 36.8 Z';
const INNER_EAR_FAR =
  'M 83.2 37.6 C 84.6 37.8, 85.6 39.8, 85.6 42.9 C 85.6 45.5, 84.5 47.2, 82.6 47.2 C 80.8 47.2, 79.3 45.7, 79.0 44.0 C 78.7 42.3, 81.0 37.3, 83.2 37.6 Z';

const NOSE_PATH =
  'M 66.2 75.2 C 66.2 74.3, 72.0 74.3, 72.0 75.2 C 72.0 76.5, 70.1 78.5, 69.1 78.5 C 68.1 78.5, 66.2 76.5, 66.2 75.2 Z';

type BreedPalette = {
  coat: string;
  ear: string;
  earOuterNear: string;
  earOuterFar: string;
  eye: string;
  nose: string;
};

const PALETTES: Record<string, BreedPalette> = {
  'british-shorthair': { coat: '#8E9BB0', ear: '#C7BAC3', earOuterNear: '#8E9BB0', earOuterFar: '#8E9BB0', eye: '#231E1B', nose: '#4E586B' },
  calico: { coat: '#FFFBF4', ear: '#F3B7B2', earOuterNear: '#EB893D', earOuterFar: '#393432', eye: '#231E1B', nose: '#E899A1' },
  'maine-coon': { coat: '#A37C58', ear: '#EFE1CA', earOuterNear: '#543A26', earOuterFar: '#543A26', eye: '#231E1B', nose: '#593B28' },
  'orange-tabby': { coat: '#F39B4A', ear: '#FCD8B0', earOuterNear: '#F39B4A', earOuterFar: '#F39B4A', eye: '#231E1B', nose: '#E0867E' },
  siamese: { coat: '#F6EDE0', ear: '#8C7266', earOuterNear: '#5A4438', earOuterFar: '#5A4438', eye: '#231E1B', nose: '#3C2D25' },
  tuxedo: { coat: '#FCFAF6', ear: '#C99DA2', earOuterNear: '#32353C', earOuterFar: '#32353C', eye: '#231E1B', nose: '#E89CA4' },
  bombay: { coat: '#2E3037', ear: '#585562', earOuterNear: '#2E3037', earOuterFar: '#2E3037', eye: '#F7CA57', nose: '#55505C' },
  ragdoll: { coat: '#FBF9F5', ear: '#E9C3C7', earOuterNear: '#89776D', earOuterFar: '#89776D', eye: '#231E1B', nose: '#E8A2AA' },
  'silver-tabby': { coat: '#CFD6DE', ear: '#E8C4C8', earOuterNear: '#CFD6DE', earOuterFar: '#CFD6DE', eye: '#231E1B', nose: '#D48A8F' },
  bengal: { coat: '#E3A94D', ear: '#F5D8A8', earOuterNear: '#E3A94D', earOuterFar: '#E3A94D', eye: '#231E1B', nose: '#7D482A' },
  abyssinian: { coat: '#CC724C', ear: '#F2CEAC', earOuterNear: '#853B20', earOuterFar: '#853B20', eye: '#231E1B', nose: '#733520' },
  'snow-white': { coat: '#FFFFFF', ear: '#F5B7C0', earOuterNear: '#FFFFFF', earOuterFar: '#FFFFFF', eye: '#231E1B', nose: '#EC99A6' },
  captain: { coat: '#9A9FA8', ear: '#DFB8C0', earOuterNear: '#9A9FA8', earOuterFar: '#9A9FA8', eye: '#231E1B', nose: '#6F646B' },
};

const BLINK_TIMINGS = [
  { cls: 'b1', dur: '5.2s', delay: '-0.8s' },
  { cls: 'b2', dur: '6.4s', delay: '-2.6s' },
  { cls: 'b1', dur: '4.9s', delay: '-3.9s' },
  { cls: 'b1', dur: '5.8s', delay: '-1.5s' },
  { cls: 'b2', dur: '6.8s', delay: '-4.7s' },
  { cls: 'b1', dur: '5.1s', delay: '-0.3s' },
  { cls: 'b2', dur: '5.9s', delay: '-3.1s' },
  { cls: 'b1', dur: '6.3s', delay: '-2.0s' },
  { cls: 'b1', dur: '5.5s', delay: '-4.2s' },
  { cls: 'b2', dur: '6.1s', delay: '-1.1s' },
  { cls: 'b1', dur: '5.0s', delay: '-3.4s' },
  { cls: 'b2', dur: '6.6s', delay: '-0.6s' },
];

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

function AccessoryBehind({ id }: { id: AvatarAccessoryId }) {
  if (id !== 'surfboard') return null;
  return (
    <g transform="translate(26, 64) rotate(-17)">
      <path d="M 0 -29 C 8.8 -18, 10.2 2, 7.6 18 C 6.2 23.5, 3.2 26.5, 0 26.5 C -3.2 26.5, -6.2 23.5, -7.6 18 C -10.2 2, -8.8 -18, 0 -29 Z" fill="#FFF6E6" stroke="rgba(35,30,27,0.12)" strokeWidth="1.2" />
      <path d="M 0 -28 C 2.6 -17, 3.0 4, 2.2 26.0 L -2.2 26.0 C -3.0 4, -2.6 -17, 0 -28 Z" fill="#EF6C47" />
      <path d="M -5.0 -14 C -6.2 -2, -6.0 11, -4.6 22" stroke="#3DA59B" strokeWidth="1.5" strokeLinecap="round" fill="none" />
      <path d="M 5.0 -14 C 6.2 -2, 6.0 11, 4.6 22" stroke="#3DA59B" strokeWidth="1.5" strokeLinecap="round" fill="none" />
    </g>
  );
}

function AccessoryClipped({ id }: { id: AvatarAccessoryId }) {
  switch (id) {
    case 'sunglasses':
      return (
        <>
          <path d="M 46 49.0 L 26 53.0" stroke="#226E66" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M 81 49.0 L 94 51.5" stroke="#226E66" strokeWidth="2.4" strokeLinecap="round" />
        </>
      );
    case 'goggles':
      return (
        <>
          <path d="M 22 55.5 Q 32 50.5 44 49.0" stroke="#2B7D78" strokeWidth="3.6" strokeLinecap="round" fill="none" />
          <path d="M 81 49.0 Q 89 50.5 96 54.0" stroke="#2B7D78" strokeWidth="3.6" strokeLinecap="round" fill="none" />
        </>
      );
    case 'bandana':
      return (
        <>
          <path d="M 22 55.0 C 40 46.8, 76 46.8, 96 54.0 L 96 47.5 C 76 40.5, 40 40.5, 22 48.8 Z" fill="#E85D4A" />
          <path d="M 23 51.8 C 40.5 44.2, 75.5 44.2, 95 50.8" stroke="#FFF4EA" strokeWidth="1.7" strokeDasharray="5 4" strokeLinecap="round" fill="none" opacity="0.85" />
        </>
      );
    default:
      return null;
  }
}

function AccessoryFront({ id }: { id: AvatarAccessoryId }) {
  switch (id) {
    case 'backwards-cap':
      return (
        <>
          <path d="M 44 40.5 C 36 40.2, 29 41.8, 26.8 44.6 C 26.4 46.2, 30.0 47.4, 36.8 46.2 C 41.0 45.4, 44.5 43.8, 47.5 42.2 Z" fill="#D45B24" />
          <path d="M 43 41.2 C 44.2 28.0, 53.5 23.4, 63.5 23.8 C 72.5 24.2, 77.8 30.6, 78.8 40.6 C 68.2 37.8, 52.8 38.0, 43 41.2 Z" fill="#EB743B" />
          <circle cx="61.5" cy="23.2" r="2.8" fill="#D45B24" />
          <path d="M 51.0 39.4 C 52.0 33.4, 57.5 32.6, 62.2 34.0 C 65.0 34.9, 66.0 37.4, 66.0 38.8 Z" fill="#FBF3E4" />
          <rect x="52.6" y="35.6" width="11.6" height="2.7" rx="1.35" fill="#463E3A" />
        </>
      );
    case 'hibiscus':
      return (
        <>
          <path d="M 25.5 49.5 C 20.5 49.5, 19.0 53.8, 22.8 56.6 C 25.8 56.0, 28.2 53.5, 29.0 50.6 Z" fill="#52A36E" />
          <g transform="translate(32.5, 44.5)">
            <ellipse cx="0" cy="-5.8" rx="4.4" ry="5.8" fill="#F26457" />
            <ellipse cx="5.5" cy="-1.8" rx="4.4" ry="5.8" transform="rotate(72 5.5 -1.8)" fill="#EE594C" />
            <ellipse cx="3.4" cy="4.7" rx="4.4" ry="5.8" transform="rotate(144 3.4 4.7)" fill="#F26457" />
            <ellipse cx="-3.4" cy="4.7" rx="4.4" ry="5.8" transform="rotate(216 -3.4 4.7)" fill="#E95346" />
            <ellipse cx="-5.5" cy="-1.8" rx="4.4" ry="5.8" transform="rotate(288 -5.5 -1.8)" fill="#F26457" />
            <circle cx="0" cy="0" r="3.3" fill="#FFD15C" />
            <circle cx="-0.9" cy="-0.7" r="0.95" fill="#FFF3C4" />
          </g>
        </>
      );
    case 'beanie':
      return (
        <>
          <circle cx="60.0" cy="21.5" r="4.0" fill="#F0B954" />
          <path d="M 44.0 40.2 C 45.0 28.0, 52.2 22.8, 60.5 23.0 C 69.2 23.3, 75.0 29.0, 76.0 40.2 Z" fill="#E3A23B" />
          <path d="M 52.8 25.2 C 52.0 30.0, 51.6 34.5, 51.6 38.8" stroke="#CC8928" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          <path d="M 60.4 24.0 C 60.4 29.2, 60.4 34.2, 60.4 38.5" stroke="#CC8928" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          <path d="M 68.0 25.6 C 68.8 30.0, 69.2 34.5, 69.2 38.8" stroke="#CC8928" strokeWidth="1.8" strokeLinecap="round" fill="none" />
          <path d="M 41.8 40.2 C 50.5 36.2, 69.0 36.2, 78.2 40.5 C 79.4 42.8, 77.8 45.4, 75.0 45.2 C 66.5 42.2, 51.8 42.2, 44.2 45.0 C 41.4 45.2, 40.5 42.6, 41.8 40.2 Z" fill="#CC8928" />
        </>
      );
    case 'sunglasses':
      return (
        <>
          <path d="M 61.2 48.6 Q 63.6 46.6 66.2 48.6" stroke="#226E66" strokeWidth="2.5" strokeLinecap="round" fill="none" />
          <circle cx="53.4" cy="49.0" r="7.8" fill="#5EC6BA" stroke="#226E66" strokeWidth="2.6" />
          <path d="M 49.6 46.2 L 54.0 43.8" stroke="#FFFFFF" strokeWidth="2.0" strokeLinecap="round" opacity="0.78" />
          <ellipse cx="73.6" cy="49.0" rx="7.2" ry="7.6" fill="#5EC6BA" stroke="#226E66" strokeWidth="2.6" />
          <path d="M 70.2 46.2 L 74.0 44.0" stroke="#FFFFFF" strokeWidth="2.0" strokeLinecap="round" opacity="0.78" />
        </>
      );
    case 'straw-hat':
      return (
        <g transform="rotate(-6 59 39)">
          <ellipse cx="59.5" cy="39.5" rx="25.5" ry="6.8" fill="#E3BA65" />
          <path d="M 45.0 38.6 C 46.2 26.8, 53.5 23.4, 61.5 23.8 C 69.2 24.2, 74.0 29.4, 74.8 38.2 Z" fill="#F4D896" />
          <path d="M 45.2 35.8 Q 59.8 33.4 74.6 35.8 L 74.9 39.0 Q 59.8 36.8 44.9 39.0 Z" fill="#2D4A6B" />
          <path d="M 45.8 38.0 L 38.2 42.4 L 41.0 44.4 L 46.8 39.6 Z" fill="#2D4A6B" />
        </g>
      );
    case 'bucket-hat':
      return (
        <g transform="rotate(-3 59 41)">
          <path d="M 41.5 41.0 L 45.2 26.8 C 52.5 24.0, 66.5 24.0, 73.8 27.0 L 77.2 41.0 Z" fill="#5D96C4" />
          <path d="M 42.4 36.4 Q 59.4 33.8 76.2 36.6 L 77.1 40.0 Q 59.4 37.4 41.5 40.0 Z" fill="#F7FAFC" />
          <path d="M 30.5 46.2 C 39.5 38.6, 78.5 38.6, 87.5 46.4 C 88.5 48.8, 84.5 49.8, 80.2 48.2 C 70.0 44.2, 48.5 44.2, 38.2 48.2 C 33.8 49.8, 29.5 48.6, 30.5 46.2 Z" fill="#4B83B0" />
        </g>
      );
    case 'goggles':
      return (
        <>
          <path d="M 45.5 42.4 C 52.0 40.6, 74.5 40.6, 80.8 42.8 C 84.0 44.0, 84.6 49.4, 82.0 52.8 C 78.8 55.6, 71.8 55.2, 66.8 52.6 C 64.5 51.4, 62.2 51.4, 59.8 52.6 C 54.8 55.2, 47.6 55.6, 44.2 52.8 C 41.5 49.4, 42.2 44.0, 45.5 42.4 Z" fill="#47C1B8" />
          <path d="M 47.8 44.5 C 53.0 43.2, 73.2 43.2, 78.6 44.8 C 81.0 45.5, 81.2 49.0, 79.2 51.2 C 76.8 53.0, 71.4 52.6, 66.8 50.3 C 64.5 49.1, 62.2 49.1, 59.8 50.3 C 55.2 52.6, 49.8 53.0, 47.2 51.2 C 45.2 49.0, 45.4 45.5, 47.8 44.5 Z" fill="#D9F8F5" />
          <path d="M 50.5 48.6 L 56.0 45.2" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" opacity="0.88" />
        </>
      );
    case 'seashell':
      return (
        <g transform="translate(33.5, 45.5) rotate(-18)">
          <path d="M 0 4.6 C -6.2 3.8, -8.8 -2.6, -6.6 -6.2 C -4.4 -8.4, -2.2 -7.0, 0 -8.4 C 2.2 -7.0, 4.4 -8.4, 6.6 -6.2 C 8.8 -2.6, 6.2 3.8, 0 4.6 Z" fill="#F5A48C" />
          <path d="M 0 3.6 L -3.5 -5.2 M 0 3.6 L 0 -6.6 M 0 3.6 L 3.5 -5.2" stroke="#DF8368" strokeWidth="1.4" strokeLinecap="round" />
          <circle cx="0" cy="4.4" r="2.3" fill="#FFFDF8" />
        </g>
      );
    case 'bandana':
      return (
        <>
          <circle cx="27.2" cy="52.6" r="3.4" fill="#D14937" />
          <path d="M 25.8 53.6 L 19.2 58.8 L 22.4 61.4 L 27.6 55.2 Z" fill="#E85D4A" />
          <path d="M 25.2 51.5 L 18.4 50.6 L 19.5 54.2 L 26.2 53.6 Z" fill="#D14937" />
        </>
      );
    case 'sailor-cap':
      return (
        <g transform="rotate(-5 60 37)">
          <path d="M 43.0 37.5 C 44.0 26.2, 53.0 23.2, 61.8 23.6 C 70.6 24.0, 76.2 28.2, 77.0 37.5 Z" fill="#FFFDF7" />
          <path d="M 43.4 36.8 Q 60.0 34.0 77.0 37.0 L 77.0 41.2 Q 60.0 38.2 43.4 41.2 Z" fill="#284263" />
          <path d="M 57.0 39.4 C 66.5 38.4, 77.8 39.4, 83.8 42.4 C 83.8 44.4, 79.0 45.2, 71.5 44.2 C 65.2 43.2, 59.2 41.8, 57.0 39.4 Z" fill="#1D314B" />
          <circle cx="61.5" cy="30.6" r="2.4" fill="#F2C14E" />
        </g>
      );
    case 'lei':
      return (
        <g>
          <path d="M 34.5 90.0 C 31.5 93.2, 34.0 96.8, 38.2 95.2 Z" fill="#52A36E" />
          <path d="M 85.5 90.0 C 88.5 93.2, 86.0 96.8, 81.8 95.2 Z" fill="#52A36E" />
          <circle cx="40.5" cy="92.2" r="4.5" fill="#F47B6A" />
          <circle cx="40.5" cy="92.2" r="1.6" fill="#FFE699" />
          <circle cx="50.0" cy="95.4" r="4.7" fill="#FBD266" />
          <circle cx="50.0" cy="95.4" r="1.6" fill="#FFFFFF" />
          <circle cx="60.0" cy="96.5" r="4.8" fill="#65C2AF" />
          <circle cx="60.0" cy="96.5" r="1.7" fill="#FFF8DC" />
          <circle cx="70.0" cy="95.4" r="4.7" fill="#F6A4B8" />
          <circle cx="70.0" cy="95.4" r="1.6" fill="#FFE699" />
          <circle cx="79.5" cy="92.2" r="4.5" fill="#F47B6A" />
          <circle cx="79.5" cy="92.2" r="1.6" fill="#FFE699" />
        </g>
      );
    default:
      return null;
  }
}

export function CatSvg({ id, accessory, noBlink }: { id: AvatarId; accessory?: AvatarAccessoryId; noBlink?: boolean }) {
  const clipId = useId();
  const pal = PALETTES[id] || PALETTES['british-shorthair'];
  const acc = accessory ?? defaultAccessoryOf(id);
  const idx = AVATAR_IDS.indexOf(id);
  const bt = BLINK_TIMINGS[idx >= 0 ? idx : 0];
  const eyeStyle = noBlink ? undefined : ({ '--bd': bt.dur, '--bdelay': bt.delay } as CSSProperties);
  const eyeClass = noBlink ? undefined : `cat-eye ${bt.cls}`;

  return (
    <svg className="avatar-svg" viewBox="16 17 86 86" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <path d={HEAD_PATH} />
        </clipPath>
      </defs>
      <g transform="rotate(-3.2 60 66)">
        <AccessoryBehind id={acc} />
        <g clipPath={`url(#${clipId})`}>
          <rect width="120" height="120" fill={pal.coat} />
          <BreedMarkings id={id} />
          <AccessoryClipped id={acc} />
        </g>
        <path d={INNER_EAR_NEAR} fill={pal.ear} />
        <path d={INNER_EAR_FAR} fill={pal.ear} />
        <rect className={eyeClass} style={eyeStyle} x="54.2" y="63.0" width="7.2" height="13.8" rx="3.6" fill={pal.eye} />
        <rect className={eyeClass} style={eyeStyle} x="76.0" y="63.0" width="6.6" height="13.6" rx="3.3" fill={pal.eye} />
        <path d={NOSE_PATH} fill={pal.nose} />
        <AccessoryFront id={acc} />
        {acc === 'bucket-hat' && (
          <>
            <path d={EAR_NEAR_OUTER} fill={pal.earOuterNear} />
            <path d={EAR_FAR_OUTER} fill={pal.earOuterFar} />
            <path d={INNER_EAR_NEAR} fill={pal.ear} />
            <path d={INNER_EAR_FAR} fill={pal.ear} />
          </>
        )}
      </g>
    </svg>
  );
}
