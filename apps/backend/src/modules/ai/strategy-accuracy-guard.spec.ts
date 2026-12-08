/**
 * TRAVA 2 — varre o FONTE e quebra o CI se alguma query publica deixar de
 * excluir analises com perfil de estrategia.
 *
 * Existe porque a separacao entre dado do motor e dado do usuario ja se perdeu
 * uma vez neste projeto (outcome vs userVerdict, 27/07) e custou uma sprint.
 * Mesmo padrao do route-access.spec.ts.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const SRC = readFileSync(join(__dirname, 'ai.controller.ts'), 'utf8');

/** Toda query que alimenta numero ou vitrine publica. */
const PUBLIC_QUERY_MARKERS = [
  'a."outcome" IN (${Prisma.join([...AUTOMATIC_OUTCOMES])})',
  "FILTER (WHERE a.\"recommendation\" IN ('WAIT', 'HOLD', 'AGUARDAR'))",
  'LEFT JOIN "tickrify"."AnalysisTrack" t',
];

describe('TRAVA 2 — estrategia fora da amostra publica', () => {
  it('toda ocorrencia de isDemo: false numa query publica vem com strategyHash: null', () => {
    const wheres = SRC.split('where:').slice(1);
    // Desde 07/12/2026 o controller nao tem mais query Prisma publica (a vitrine
    // /public-analyses saiu); a regra vale para qualquer uma que voltar.
    const publicWheres = wheres.filter((w) => w.slice(0, 200).includes('isDemo: false'));
    for (const w of publicWheres) {
      expect(w.slice(0, 200)).toContain('strategyHash: null');
    }
  });

  it('toda consulta em SQL sobre "Analysis" (a /accuracy, 04/11/2026) exige strategyHash IS NULL', () => {
    const sqlFroms = SRC.split('FROM "tickrify"."Analysis" a').slice(1);
    expect(sqlFroms.length).toBeGreaterThanOrEqual(3);
    for (const w of sqlFroms) {
      expect(w.slice(0, 700)).toContain('a."strategyHash" IS NULL');
    }
  });

  it('os marcadores conhecidos das queries publicas continuam presentes', () => {
    // Se um destes sumir, a query foi reescrita e este teste precisa ser
    // revisto junto, em vez de ficar passando sobre codigo que nao existe mais.
    for (const marker of PUBLIC_QUERY_MARKERS) {
      expect(SRC).toContain(marker.split(', isDemo')[0]);
    }
  });
});
