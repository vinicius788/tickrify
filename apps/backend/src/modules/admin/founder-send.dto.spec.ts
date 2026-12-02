import { ValidationPipe } from '@nestjs/common';
import { FounderQueueDto, FounderReminderDto, FounderSendDto } from './dto/founder-send.dto';

const PIPE_CONFIG = { whitelist: true, transform: true, forbidNonWhitelisted: true };
const META = { type: 'body' as const, metatype: FounderSendDto };

describe('FounderSendDto contra o ValidationPipe real', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);

  it('lista de e-mails validos; confirm opcional e so "SEND"; nada alem disso', async () => {
    await expect(pipe.transform({ emails: ['a@x.com'] }, META)).resolves.toBeDefined();
    await expect(pipe.transform({ confirm: 'SEND', emails: ['a@x.com', 'b@y.org'] }, META)).resolves.toBeDefined();
    await expect(pipe.transform({ confirm: 'yes', emails: ['a@x.com'] }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ confirm: 'SEND' }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ confirm: 'SEND', emails: [] }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ confirm: 'SEND', emails: ['not-an-email'] }, META)).rejects.toBeDefined();
    await expect(pipe.transform({ confirm: 'SEND', emails: ['a@x.com'], extra: 1 }, META)).rejects.toBeDefined();
  });

  it('no maximo 40 por disparo', async () => {
    const forty = Array.from({ length: 40 }, (_, i) => `p${i}@x.com`);
    await expect(pipe.transform({ emails: forty }, META)).resolves.toBeDefined();
    await expect(pipe.transform({ emails: [...forty, 'extra@x.com'] }, META)).rejects.toBeDefined();
  });
});

describe('FounderReminderDto contra o ValidationPipe real', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);
  const meta = { type: 'body' as const, metatype: FounderReminderDto };

  it('etapa reminder ou last_call; confirm opcional e so "SEND"; nada alem disso', async () => {
    await expect(pipe.transform({ stage: 'reminder' }, meta)).resolves.toBeDefined();
    await expect(pipe.transform({ stage: 'last_call', confirm: 'SEND' }, meta)).resolves.toBeDefined();
    await expect(pipe.transform({ stage: 'other' }, meta)).rejects.toBeDefined();
    await expect(pipe.transform({}, meta)).rejects.toBeDefined();
    await expect(pipe.transform({ stage: 'reminder', confirm: 'yes' }, meta)).rejects.toBeDefined();
    await expect(pipe.transform({ stage: 'reminder', extra: 1 }, meta)).rejects.toBeDefined();
  });
});

describe('FounderQueueDto contra o ValidationPipe real', () => {
  const pipe = new ValidationPipe(PIPE_CONFIG);
  const meta = { type: 'body' as const, metatype: FounderQueueDto };

  it('1 a 200 e-mails validos, nada alem disso', async () => {
    const many = Array.from({ length: 200 }, (_, i) => `p${i}@x.com`);
    await expect(pipe.transform({ emails: many }, meta)).resolves.toBeDefined();
    await expect(pipe.transform({ emails: [...many, 'x@y.com'] }, meta)).rejects.toBeDefined();
    await expect(pipe.transform({ emails: [] }, meta)).rejects.toBeDefined();
    await expect(pipe.transform({ emails: ['nope'] }, meta)).rejects.toBeDefined();
    await expect(pipe.transform({ emails: ['a@x.com'], confirm: 'SEND' }, meta)).rejects.toBeDefined();
  });
});
