import { describe, expect, it } from 'vitest';
import {
  MAX_RECORDING_ATTEMPTS, afterFailedAttempt, audioTypeOf, recordingStateOf, trustedRecordingUrl,
} from './call-recording-rules.js';

describe('повтор скачивания записи', () => {
  const now = new Date('2026-11-23T10:00:00.000Z');

  it('откладывает следующую попытку всё дальше', () => {
    const first = afterFailedAttempt(0, now);
    const second = afterFailedAttempt(1, now);
    expect(first.status).toBe('pending');
    expect(first.attempts).toBe(1);
    expect(Date.parse(second.nextAttemptAt!) - now.getTime()).toBeGreaterThan(Date.parse(first.nextAttemptAt!) - now.getTime());
  });

  it('после предела попыток запись считается неполученной, а не ожидающей', () => {
    const last = afterFailedAttempt(MAX_RECORDING_ATTEMPTS - 1, now);
    expect(last).toEqual({ status: 'failed', attempts: MAX_RECORDING_ATTEMPTS, nextAttemptAt: null });
  });
});

describe('состояние записи для ленты', () => {
  it('не подменяет «запись не велась» ожиданием', () => {
    expect(recordingStateOf(false, null)).toBe('none');
    expect(recordingStateOf(true, null)).toBe('pending');
    expect(recordingStateOf(true, 'pending')).toBe('pending');
    expect(recordingStateOf(true, 'failed')).toBe('failed');
    expect(recordingStateOf(false, 'stored')).toBe('stored');
    expect(recordingStateOf(false, 'expired')).toBe('expired');
    expect(recordingStateOf(true, 'expired')).toBe('expired');
    expect(recordingStateOf(true, 'мусор')).toBe('pending');
  });
});

describe('ссылка на запись от АТС', () => {
  it('принимает только https на хостах Ростелекома', () => {
    expect(trustedRecordingUrl('https://api.cloudpbx.rt.ru/records_new_scheme/record/download/abc/1.mp3')?.hostname).toBe('api.cloudpbx.rt.ru');
    expect(trustedRecordingUrl('https://rec.cloudpbx.rt.ru/x')).not.toBeNull();
  });

  it.each([
    'http://api.cloudpbx.rt.ru/x',
    'https://evil.example/x',
    'https://cloudpbx.rt.ru.evil.example/x',
    'https://user:pass@api.cloudpbx.rt.ru/x',
    'https://127.0.0.1/x',
    'https://api.cloudpbx.rt.ru:8443/x',
    'file:///etc/passwd',
    'не ссылка',
    '',
  ])('отклоняет %s', (url) => {
    expect(trustedRecordingUrl(url)).toBeNull();
  });
});

describe('тип аудио по содержимому', () => {
  it('узнаёт mp3 и wav по первым байтам, а не по заголовку ответа', () => {
    expect(audioTypeOf(Buffer.from([0x49, 0x44, 0x33, 4, 0, 0]))).toBe('audio/mpeg');
    expect(audioTypeOf(Buffer.from([0xff, 0xfb, 0x90, 0x00]))).toBe('audio/mpeg');
    expect(audioTypeOf(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')]))).toBe('audio/wav');
    expect(audioTypeOf(Buffer.from('OggS\0\0'))).toBe('audio/ogg');
  });

  it('страницу ошибки за аудио не принимает', () => {
    expect(audioTypeOf(Buffer.from('<html><body>403</body></html>'))).toBeNull();
    expect(audioTypeOf(Buffer.alloc(0))).toBeNull();
  });
});
