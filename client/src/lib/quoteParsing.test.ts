import { describe, expect, it } from 'vitest';
import { parseBrazilianNumber } from './quoteParsing';

describe('parseBrazilianNumber', () => {
  it('aceita vírgula e ponto como separador decimal', () => {
    expect(parseBrazilianNumber('12,50')).toBe(12.5);
    expect(parseBrazilianNumber('12.50')).toBe(12.5);
  });

  it('aceita valor brasileiro com separador de milhar', () => {
    expect(parseBrazilianNumber('1.234,56')).toBe(1234.56);
  });

  it('rejeita entrada que não representa um número completo', () => {
    expect(parseBrazilianNumber(',')).toBeUndefined();
    expect(parseBrazilianNumber('12,3,4')).toBeUndefined();
  });
});
