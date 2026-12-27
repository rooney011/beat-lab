import { describe, expect, it } from 'vitest';
import { placeWord } from '../../src/render/layers/hits';

describe('placeWord', () => {
  it('leaves a word alone when it fits', () => {
    expect(placeWord(700, 300, 1365)).toEqual({ x: 700, scale: 1 });
  });

  it('pulls a word in from either side', () => {
    expect(placeWord(1100, 370, 1365).x + 370).toBeLessThan(1365);
    expect(placeWord(200, 370, 1365).x - 370).toBeGreaterThan(0);
  });

  it('shrinks a word that is wider than a phone', () => {
    const { x, scale } = placeWord(195, 260, 390);
    expect(scale).toBeLessThan(1);
    expect(x - 260 * scale).toBeGreaterThan(0);
    expect(x + 260 * scale).toBeLessThan(390);
  });
});
