import { describe, expect, it } from 'vitest';
import {
  AVATAR_ACCESSORY_IDS,
  AVATAR_IDS,
  APP_AVATAR,
  accessoryOf,
  avatarOf,
  defaultAccessoryOf,
  giveFaces,
  isAvatarAccessoryId,
  suggestAvatar,
} from '../src/shared/avatars';

describe('Surfers cat avatars', () => {
  it('has 12 single-color cats, Cobalt (british-shorthair) first, and 13 accessory options defaulting to none', () => {
    expect(AVATAR_IDS).toHaveLength(12);
    expect(AVATAR_IDS[0]).toBe(APP_AVATAR);
    expect(APP_AVATAR).toBe('british-shorthair');
    expect(AVATAR_ACCESSORY_IDS).toHaveLength(13);
    expect(AVATAR_ACCESSORY_IDS[0]).toBe('none');
    expect(defaultAccessoryOf('british-shorthair')).toBe('none');
  });

  it('guesses a cat breed from the name, Maine Coon when nothing matches', () => {
    expect(suggestAvatar('Job search')).toBe('silver-tabby');
    expect(suggestAvatar('Inbox digest')).toBe('siamese');
    expect(suggestAvatar('Morning brief')).toBe('orange-tabby');
    expect(suggestAvatar('Price watch')).toBe('tuxedo');
    expect(suggestAvatar('Fix the API')).toBe('british-shorthair');
    expect(suggestAvatar('Zzz')).toBe('maine-coon');
  });

  it('picks a cat from the id for an old shape, the same sum as the phone', () => {
    expect(avatarOf({ id: 'p_1', avatar: 'bombay' })).toBe('bombay');
    // "ab": 97*31 + 98 = 3105, 3105 % 12 = 9
    expect(avatarOf({ id: 'ab', avatar: 'penguin' })).toBe(AVATAR_IDS[9]);
    expect(avatarOf({ id: 'ab' })).toBe(AVATAR_IDS[9]);
  });

  it('resolves mix-and-match accessories, defaulting to none unless explicitly picked', () => {
    expect(isAvatarAccessoryId('hibiscus')).toBe(true);
    expect(isAvatarAccessoryId('none')).toBe(true);
    expect(isAvatarAccessoryId('cape')).toBe(false);
    expect(accessoryOf({ id: 'p_1', avatar: 'calico' })).toBe('none');
    expect(accessoryOf({ id: 'p_1', avatar: 'calico', avatarAccessory: 'surfboard' })).toBe('surfboard');
    expect(accessoryOf({ id: 'p_1', avatar: 'calico', avatarAccessory: 'none' })).toBe('none');
    expect(accessoryOf({ id: 'p_1', avatar: 'calico', avatarAccessory: 'unknown' })).toBe('none');
  });

  it('gives old projects the least used cats, so a dozen never repeat', () => {
    const old = Array.from({ length: 11 }, (_, i) => ({ id: 'p_' + i, avatar: i % 2 ? 'penguin' : undefined }));
    const kept = { id: 'p_kept', avatar: 'tuxedo' };
    giveFaces([kept, ...old]);
    expect(kept.avatar).toBe('tuxedo');
    const faces = old.map((p) => p.avatar);
    expect(new Set(faces).size).toBe(11);
    expect(faces).not.toContain('tuxedo');
    expect(faces.every((f) => AVATAR_IDS.includes(f!))).toBe(true);
  });
});
