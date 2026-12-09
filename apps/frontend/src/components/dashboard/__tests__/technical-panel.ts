import { fireEvent, screen, within } from '@testing-library/react';

/** Painel tecnico (09/12/2026): sempre aberto, secoes recolhiveis fechadas menos a primeira. Abre todas para o teste ler. */
export function openTechnicalPanel(): void {
  const panel = screen.getByTestId('technical-panel');
  within(panel).queryAllByRole('button', { expanded: false }).forEach((button) => fireEvent.click(button));
}
