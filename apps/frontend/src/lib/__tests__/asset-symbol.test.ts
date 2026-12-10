import { describe, expect, it } from 'vitest';
import { assetMark } from '@/lib/asset-symbol';

describe('simbolo do ativo (compartilhar e linhas)', () => {
  it('forex: as duas bandeiras do par, com sufixo de corretora', () => {
    expect(assetMark('GBPJPY')).toEqual({ kind: 'pair', icons: ['/asset-icons/flags/gb.svg', '/asset-icons/flags/jp.svg'], label: 'GBP/JPY' });
    expect(assetMark('OANDA:EURUSD.pro')).toMatchObject({ kind: 'pair', icons: ['/asset-icons/flags/eu.svg', '/asset-icons/flags/us.svg'] });
  });

  it('cripto: logo da moeda base; USDT/USDC nao viram forex', () => {
    expect(assetMark('BTCUSDT')).toMatchObject({ kind: 'icon', icons: ['/asset-icons/crypto/btc.svg'] });
    expect(assetMark('BINANCE:ETHUSDT')).toMatchObject({ icons: ['/asset-icons/crypto/eth.svg'] });
    expect(assetMark('SOLUSD')).toMatchObject({ icons: ['/asset-icons/crypto/sol.svg'] });
  });

  it('ouro e prata: barra desenhada por nos', () => {
    expect(assetMark('XAUUSD')).toMatchObject({ icons: ['/asset-icons/metal/gold.svg'] });
    expect(assetMark('XAGUSD')).toMatchObject({ icons: ['/asset-icons/metal/silver.svg'] });
  });

  it('indices: bandeira do pais', () => {
    expect(assetMark('NAS100')).toMatchObject({ icons: ['/asset-icons/flags/us.svg'] });
    expect(assetMark('US500.cash')).toMatchObject({ icons: ['/asset-icons/flags/us.svg'] });
    expect(assetMark('US30')).toMatchObject({ icons: ['/asset-icons/flags/us.svg'] });
    expect(assetMark('GER40')).toMatchObject({ icons: ['/asset-icons/flags/de.svg'] });
    expect(assetMark('UK100')).toMatchObject({ icons: ['/asset-icons/flags/gb.svg'] });
    expect(assetMark('JP225')).toMatchObject({ icons: ['/asset-icons/flags/jp.svg'] });
  });

  it('desconhecido: iniciais', () => {
    expect(assetMark('AAPL')).toEqual({ kind: 'initials', text: 'AAP' });
    expect(assetMark('PEPEUSDT')).toEqual({ kind: 'initials', text: 'PEP' });
    expect(assetMark(null)).toEqual({ kind: 'initials', text: 'T' });
  });
});
