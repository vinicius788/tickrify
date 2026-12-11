import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AnalysisQuestions, { ASK_ANALYSIS_EVENT } from '@/components/dashboard/AnalysisQuestions';
import { LanguageProvider } from '@/lib/i18n/LanguageContext';
import { getTranslations } from '@/lib/i18n';
import { APIError } from '@/lib/api';

const listQuestions = vi.fn();
const askQuestion = vi.fn();
const track = vi.fn();

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  useAPIClient: () => ({ listQuestions, askQuestion }),
}));
vi.mock('@/lib/analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/analytics')>()),
  track: (...args: unknown[]) => track(...args),
}));

const en = getTranslations('en').askAnalysis;

function renderBox(signalState: 'WATCH' | 'NO_TRADE' | 'ENTER_NOW' | 'ARMED' = 'WATCH') {
  window.localStorage.setItem('tickrify-language', 'en');
  return render(
    <LanguageProvider>
      <AnalysisQuestions analysisId="a1" signalState={signalState} />
    </LanguageProvider>,
  );
}

/**
 * Espera a lista de perguntas CHEGAR ao componente, nao so ser pedida: o timer do
 * convite so nasce depois que `remaining` e gravado. Esperar so a chamada deixava
 * o `advanceTimersByTime` correr antes do timer existir (falhava com a maquina carregada).
 */
async function listLoaded() {
  await waitFor(() => expect(listQuestions).toHaveBeenCalled());
  await act(async () => { await listQuestions.mock.results[0]?.value; });
}

/** Abre o chat pelo botao do resultado (evento) e espera o painel. */
async function openBox(signalState: 'WATCH' | 'NO_TRADE' | 'ENTER_NOW' | 'ARMED' = 'WATCH') {
  const view = renderBox(signalState);
  await waitFor(() => expect(listQuestions).toHaveBeenCalled());
  act(() => { window.dispatchEvent(new Event(ASK_ANALYSIS_EVENT)); });
  await screen.findByRole('heading', { name: en.title });
  return view;
}

/** Igual ao translate-safety.test.tsx: troca cada no de texto por <font>. */
function simulateGoogleTranslate(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.nodeValue?.trim()) nodes.push(node);
  }
  for (const node of nodes) {
    const font = document.createElement('font');
    font.textContent = `(pt) ${node.nodeValue}`;
    node.parentNode?.replaceChild(font, node);
  }
}

describe('Ask about this analysis (chat flutuante)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem('tk.askInviteSeen', '1');
    listQuestions.mockReset().mockResolvedValue({ items: [], remaining: 3, perAnalysis: 3 });
    askQuestion.mockReset();
    track.mockReset();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('fechado: nada flutuante; abre pelo botao do resultado e fecha no X', async () => {
    const first = renderBox('WATCH');
    await waitFor(() => expect(listQuestions).toHaveBeenCalled());
    expect(screen.queryByTestId('analysis-questions')).toBeNull();
    expect(first.container.querySelector('.tk-ask-dock')).toBeNull();
    act(() => { window.dispatchEvent(new Event(ASK_ANALYSIS_EVENT)); });
    expect(await screen.findByTestId('analysis-questions')).toBeTruthy();
    expect(track).toHaveBeenCalledWith('analysis_questions_opened', { surface: 'chart' });
    fireEvent.click(screen.getAllByRole('button', { name: en.close }).at(-1)!);
    expect(screen.queryByTestId('analysis-questions')).toBeNull();
    act(() => { window.dispatchEvent(new Event(ASK_ANALYSIS_EVENT)); });
    expect(screen.getByTestId('analysis-questions')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('analysis-questions')).toBeNull();
  });

  it.each([
    ['WATCH', ['Why wait instead of entering?', 'What has to happen to enter?']],
    ['ARMED', ['Why wait instead of entering?', 'What has to happen to enter?']],
    ['NO_TRADE', ['Why no trade here?', 'What would change this?']],
    ['ENTER_NOW', ['Why enter now?', 'What invalidates this trade?']],
  ] as const)('sugestoes pelo estado %s, contador, introducao e aviso fixo', async (state, expected) => {
    await openBox(state);
    for (const s of expected) expect(screen.getByRole('button', { name: s })).toBeTruthy();
    expect(screen.getByText(en.intro)).toBeTruthy();
    expect(screen.getByTestId('questions-left').textContent).toBe('3 questions left');
    expect(screen.getByText(en.disclaimer)).toBeTruthy();
    expect(screen.getByRole('textbox').className).toContain('text-base');
  });

  it('pergunta pronta: mostra a pergunta e o digitando, depois a resposta; sugestoes se renovam', async () => {
    let resolve: (v: unknown) => void = () => undefined;
    askQuestion.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    await openBox('WATCH');
    fireEvent.click(screen.getByRole('button', { name: 'Why wait instead of entering?' }));
    expect(screen.getByTestId('analysis-questions-typing')).toBeTruthy();
    expect(screen.getByTestId('analysis-questions-thread').textContent).toContain('Why wait instead of entering?');
    await act(async () => {
      resolve({ item: { id: 'q1', question: 'Why wait instead of entering?', answer: 'Price is stretched above the range.', createdAt: '2026-11-25T10:00:00Z' }, remaining: 2, perAnalysis: 3 });
    });
    expect(screen.queryByTestId('analysis-questions-typing')).toBeNull();
    expect(screen.getByText('Price is stretched above the range.')).toBeTruthy();
    expect(askQuestion).toHaveBeenCalledWith('a1', 'Why wait instead of entering?');
    expect(track).toHaveBeenCalledWith('analysis_question_clicked', { suggestion: true, followUp: false });
    expect(screen.getByTestId('questions-left').textContent).toBe('2 questions left');
    // A pergunta feita sai; entra a primeira de seguimento.
    expect(screen.queryByRole('button', { name: 'Why wait instead of entering?' })).toBeNull();
    expect(screen.getByRole('button', { name: en.followUps.WATCH[0] })).toBeTruthy();
    expect(screen.queryByText(en.intro)).toBeNull();
  });

  it('pergunta digitada: Enter envia, curta nao sai, falha devolve o texto ao campo', async () => {
    askQuestion.mockRejectedValueOnce(new APIError("Couldn't answer right now, try again", 503, 'question_failed'));
    await openBox('ENTER_NOW');
    const input = screen.getByRole('textbox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ab' } });
    fireEvent.submit(input.form!);
    expect(await screen.findByText(en.tooShort)).toBeTruthy();
    expect(askQuestion).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Is the stop far?' } });
    fireEvent.submit(input.form!);
    expect(await screen.findByText(en.error)).toBeTruthy();
    expect(input.value).toBe('Is the stop far?');
    expect(screen.getByTestId('questions-left').textContent).toBe('3 questions left');
    expect(track).toHaveBeenCalledWith('analysis_question_clicked', { suggestion: false, followUp: false });
  });

  it('limite do dia fecha o campo; sem perguntas mostra o historico; 402 esconde tudo', async () => {
    askQuestion.mockRejectedValueOnce(new APIError('Question limit reached', 429, 'question_limit', undefined, { scope: 'day' }));
    await openBox('NO_TRADE');
    fireEvent.click(screen.getByRole('button', { name: 'Why no trade here?' }));
    expect(await screen.findByText(en.noneDay)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    cleanup();
    listQuestions.mockResolvedValueOnce({ items: [{ id: 'q1', question: 'Why wait?', answer: 'Stretched.', createdAt: '2026-11-25T10:00:00Z' }], remaining: 0, perAnalysis: 3 });
    await openBox('WATCH');
    expect(screen.getByText('Stretched.')).toBeTruthy();
    expect(screen.getByText(en.noneAnalysis)).toBeTruthy();
    cleanup();
    listQuestions.mockRejectedValueOnce(new APIError('locked', 402, 'free_quota_exhausted'));
    const { container } = renderBox('WATCH');
    await waitFor(() => expect(listQuestions).toHaveBeenCalledTimes(3));
    act(() => { window.dispatchEvent(new Event(ASK_ANALYSIS_EVENT)); });
    expect(container.querySelector('[data-testid="analysis-questions"]')).toBeNull();
  });

  it('convite: aparece uma vez para quem nunca perguntou e pergunta ao clicar', async () => {
    window.localStorage.removeItem('tk.askInviteSeen');
    askQuestion.mockResolvedValue({ item: { id: 'q1', question: 'Why enter now?', answer: 'Breakout confirmed.', createdAt: '2026-11-25T10:00:00Z' }, remaining: 2, perAnalysis: 3 });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderBox('ENTER_NOW');
    await listLoaded();
    expect(screen.queryByTestId('analysis-questions-invite')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(4100); });
    expect(screen.getByTestId('analysis-questions-invite')).toBeTruthy();
    expect(window.localStorage.getItem('tk.askInviteSeen')).toBe('1');
    expect(track).toHaveBeenCalledWith('analysis_questions_invite_viewed', { signalState: 'ENTER_NOW' });
    fireEvent.click(screen.getByTestId('analysis-questions-invite-ask'));
    expect(track).toHaveBeenCalledWith('analysis_questions_invite_clicked', { signalState: 'ENTER_NOW' });
    expect(track).toHaveBeenCalledWith('analysis_questions_opened', { surface: 'invite' });
    expect(askQuestion).toHaveBeenCalledWith('a1', 'Why enter now?');
    vi.useRealTimers();
    expect(await screen.findByText('Breakout confirmed.')).toBeTruthy();
  });

  it('convite ja visto neste aparelho nao volta', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderBox('WATCH');
    await listLoaded();
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByTestId('analysis-questions-invite')).toBeNull();
  });

  it('com a pagina traduzida pelo navegador, perguntar e responder nao derruba a tela', async () => {
    let resolve: (v: unknown) => void = () => undefined;
    askQuestion.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const { container } = await openBox('WATCH');
    simulateGoogleTranslate(container);
    fireEvent.click(screen.getByRole('button', { name: /Why wait instead of entering\?/ }));
    await act(async () => {
      resolve({ item: { id: 'q1', question: 'Why wait?', answer: 'Stretched.', createdAt: '2026-11-25T10:00:00Z' }, remaining: 0, perAnalysis: 3 });
    });
    expect(container.textContent).toContain('Stretched.');
    expect(container.textContent).toContain(en.noneAnalysis);
  });
});
