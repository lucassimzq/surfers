import { createContext, useContext, useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import {
  AVATAR_ACCESSORIES,
  AVATAR_IDS,
  accessoryOf,
  avatarName,
  avatarOf,
  avatarTone,
  type AvatarAccessoryId,
  type AvatarId,
} from '../shared/avatars';
import type { Project } from '../shared/types';
import { CatSvg } from './cat-svg';
import { LOGO_TILT, LOGO_VIEWBOX, logoPath } from '../shared/logo';

type Props = {
  id: AvatarId;
  accessory?: AvatarAccessoryId;
  size?: number;
  running?: boolean;
  label?: string;
  bump?: unknown;
  noBlink?: boolean;
};

/**
 * Faces inside a chat's feed (heads, task threads, reply lines) hold still: a long chat has hundreds of them, and two
 * blinking eyes each kept the window animating forever. The sidebar and the header still blink.
 */
const Still = createContext(false);
export function StillFaces({ children }: { children: ReactNode }) {
  return <Still.Provider value={true}>{children}</Still.Provider>;
}

/** One floating surfer cat sticker. Running shows a green dot on its bottom right; a new pick replays a small wobble. */
export function Avatar({ id, accessory, size = 40, running, label, bump, noBlink }: Props) {
  const still = useContext(Still);
  const ref = useRef<HTMLSpanElement>(null);
  // replay the wobble when bump changes (after a pick)
  const first = useRef(true);
  useEffect(() => {
    if (first.current) return void (first.current = false);
    const el = ref.current;
    if (!el) return;
    el.classList.remove('wob');
    void el.getBoundingClientRect();
    el.classList.add('wob');
  }, [bump]);
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true };
  return (
    <span ref={ref} className="avatar" style={{ width: size, height: size }} {...a11y}>
      <CatSvg id={id} accessory={accessory} noBlink={noBlink ?? still} />
      {running && <span className="avatar-run" />}
    </span>
  );
}

/** You, the captain, in a feed: a gray tabby cat in a captain's cap. Not one of the 12 bot cats, so bots can't pick it. */
export function CaptainAvatar({ size = 28 }: { size?: number }) {
  return <Avatar id="captain" accessory="sailor-cap" size={size} />;
}

/** The Surfers logo: the cat's head in solid ink (black in light mode, white in dark) with the eyes cut out. */
export function LogoMark({ size = 36, className }: { size?: number; className?: string }) {
  return (
    <svg className={className ? `logo-mark ${className}` : 'logo-mark'} width={size} height={size} viewBox={LOGO_VIEWBOX} aria-hidden="true">
      <path transform={LOGO_TILT} fill="currentColor" fillRule="evenodd" d={logoPath(size <= 32)} />
    </svg>
  );
}

/** The app's own face (tips, sign-in, the paddle while starting): the logo. */
export function AppAvatar({ size = 36 }: { size?: number }) {
  return (
    <span className="avatar app-avatar" style={{ width: size, height: size }}>
      <LogoMark size={size} />
    </span>
  );
}

/** A project's or bot's face. Lists pass running (projectRunning: its lead or any of its tasks is working) for the green dot. */
export function ProjectAvatar({
  project,
  size = 40,
  bump,
  running,
  noBlink,
}: {
  project: Pick<Project, 'id' | 'avatar' | 'avatarAccessory'>;
  size?: number;
  bump?: unknown;
  running?: boolean;
  noBlink?: boolean;
}) {
  return <Avatar id={avatarOf(project)} accessory={accessoryOf(project)} size={size} bump={bump} running={running} noBlink={noBlink} />;
}

/** Inline CSS variables for a crew chat's Grok-style color-toned owner bubbles and Send button. */
export function chatToneStyle(project: Pick<Project, 'id' | 'avatar'> | undefined): CSSProperties | undefined {
  if (!project) return undefined;
  const t = avatarTone(avatarOf(project));
  const style: Record<string, string> = {
    '--chat-bg-d': t.bubbleDark,
    '--chat-bg-l': t.bubbleLight,
    '--chat-fg-d': t.bubbleTextDark,
    '--chat-fg-l': t.bubbleTextLight,
  };
  if (t.mentionDark) style['--chat-mention-d'] = t.mentionDark;
  if (t.mentionLight) style['--chat-mention-l'] = t.mentionLight;
  return style as CSSProperties;
}

/** Every cat breed. */
export function AvatarGrid({
  value,
  accessory,
  onPick,
  labels = true,
  size = 48,
  cols = 6,
}: {
  value: AvatarId;
  accessory?: AvatarAccessoryId;
  onPick: (a: AvatarId) => void;
  labels?: boolean;
  size?: number;
  cols?: number;
}) {
  return (
    <div className="avatar-grid" role="radiogroup" aria-label="Cat breed" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {AVATAR_IDS.map((a) => (
        <button
          key={a}
          type="button"
          role="radio"
          aria-checked={a === value}
          className="avatar-opt"
          data-tip={labels ? undefined : avatarName(a)}
          aria-label={avatarName(a)}
          onClick={() => onPick(a)}
        >
          <Avatar id={a} accessory={accessory} size={size} noBlink />
          {labels && <span>{avatarName(a)}</span>}
        </button>
      ))}
    </div>
  );
}

/** Mix-and-match surfer accessory strip, previewed live on the chosen cat breed. */
export function AccessoryGrid({
  avatar,
  value,
  onPick,
}: {
  avatar: AvatarId;
  value: AvatarAccessoryId;
  onPick: (a: AvatarAccessoryId) => void;
}) {
  return (
    <div className="acc-strip" role="radiogroup" aria-label="Accessory">
      {AVATAR_ACCESSORIES.map((acc) => (
        <button
          key={acc.id}
          type="button"
          role="radio"
          aria-checked={acc.id === value}
          className={'acc-opt' + (acc.id === 'none' ? ' plain' : '')}
          aria-label={acc.name}
          onClick={() => onPick(acc.id)}
        >
          {acc.id !== 'none' && <Avatar id={avatar} accessory={acc.id} size={22} noBlink />}
          <span>{acc.name}</span>
        </button>
      ))}
    </div>
  );
}
