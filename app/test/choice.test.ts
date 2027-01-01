import { describe, expect, it } from 'vitest';
import { chooseAnswers } from '../src/shared/choice';

describe('the answers a notification offers', () => {
  it('reads one card as the chat does', () => {
    expect(chooseAnswers('Three ways.\n\n> [!CHOOSE] Which?\n> - A · **Drag** only: No button.\n> - B · Both (recommended)\n\nTell me.')).toEqual(['A · Drag only', 'B · Both']);
    // Plain lines, a list with no quote, numbers, a second line under an option.
    expect(chooseAnswers('> [!CHOICE] Which?\n> Kyoto\n> Osaka')).toEqual(['Kyoto', 'Osaka']);
    expect(chooseAnswers('[!CHOOSE] Which?\n- Kyoto\n- Osaka\n\nBoth are fine.')).toEqual(['Kyoto', 'Osaka']);
    expect(chooseAnswers('> [!CHOOSE] Which?\n> 1. Kyoto\n>    by train\n> 2. Osaka')).toEqual(['Kyoto', 'Osaka']);
  });

  it('offers none when one button could not answer it', () => {
    expect(chooseAnswers('No card here.\n\n- A\n- B')).toEqual([]);
    expect(chooseAnswers('> [!CHOOSE] When?\n> - May\n> - June\n\n> [!CHOOSE] Where?\n> - Kyoto\n> - Osaka')).toEqual([]);
    expect(chooseAnswers('> [!CHOOSE] Which?')).toEqual([]);
    expect(chooseAnswers('> [!CHOOSE] Which?\n' + [1, 2, 3, 4, 5, 6, 7].map((n) => `> - Way ${n}`).join('\n'))).toHaveLength(5);
  });
});
