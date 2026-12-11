import { describe, expect, it } from 'vitest';
import { toSimplified } from '../src/media/han-simplified';

describe('traditional characters fold into simplified ones', () => {
  it.each([
    ['後青春期的詩', '后青春期的诗'],
    ['心太軟', '心太软'],
    ['任賢齊', '任贤齐'],
    ['張栢芝', '张柏芝'],
    ['飛兒樂團', '飞儿乐团'],
  ])('folds %s', (traditional, simplified) => {
    expect(toSimplified(traditional)).toBe(simplified);
  });

  it.each([
    ['開', '开'],
    ['買', '买'],
    ['畫', '画'],
    ['麼', '么'],
    ['線', '线'],
    ['於', '于'],
  ])('folds %s, which an incomplete table used to miss', (traditional, simplified) => {
    expect(toSimplified(traditional)).toBe(simplified);
  });

  it('leaves simplified text alone and folds no other script', () => {
    expect(toSimplified('后青春期的诗')).toBe('后青春期的诗');
    expect(toSimplified('Pride and Prejudice')).toBe('Pride and Prejudice');
    expect(toSimplified('のタイトル')).toBe('のタイトル');
    expect(toSimplified('하늘의 노래')).toBe('하늘의 노래');
    expect(toSimplified('伝図訳圏')).toBe('伝図訳圏');
  });

  it('folds characters outside the basic plane as well', () => {
    expect(toSimplified('𠁞')).toBe('𠀾');
  });
});
