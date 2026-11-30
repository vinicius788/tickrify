import { describe, expect, it } from 'vitest';
import { isIos, pushSupport, vapidKeyBytes } from '@/lib/push';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

describe('notificacao no celular: suporte do aparelho', () => {
  it('reconhece iPhone e o iPad que se diz Mac', () => {
    expect(isIos({ userAgent: IPHONE })).toBe(true);
    expect(isIos({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(isIos({ userAgent: ANDROID })).toBe(false);
  });

  it('iPhone fora da Tela de Inicio ensina a instalar; instalado ou Android funciona', () => {
    expect(pushSupport({ nav: { userAgent: IPHONE }, standalone: false, hasPushApis: false })).toBe('install_ios');
    expect(pushSupport({ nav: { userAgent: IPHONE }, standalone: true, hasPushApis: true })).toBe('supported');
    expect(pushSupport({ nav: { userAgent: ANDROID }, standalone: false, hasPushApis: true })).toBe('supported');
    expect(pushSupport({ nav: { userAgent: ANDROID }, standalone: false, hasPushApis: false })).toBe('unsupported');
  });

  it('converte a chave publica base64url em bytes', () => {
    const key = 'BAEC_-8';
    expect(Array.from(vapidKeyBytes(key))).toEqual([4, 1, 2, 255, 239]);
  });
});
