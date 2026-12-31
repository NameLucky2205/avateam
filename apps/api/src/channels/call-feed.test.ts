import { describe, expect, it } from 'vitest';
import { callFeedFields } from './call-feed.js';

describe('звонок в ленте', () => {
  const call = { type: 'call', userId: null, callRecordingAvailable: 'true', callRecordingStatus: 'stored', callInitiatedBy: { id: 5, name: 'Анна' } };
  it('сотрудник видит состояние записи и того, кто начал звонок', () => {
    expect(callFeedFields(call, true)).toEqual({ recording: 'stored', userId: 5, userName: 'Анна' });
  });
  it('клиенту личного кабинета состояние записи не отдаётся', () => {
    expect(callFeedFields(call, false)).toEqual({ userId: 5, userName: 'Анна' });
  });
  it('запись не велась — это не «ожидание»', () => {
    expect(callFeedFields({ type: 'call', userId: null, callRecordingAvailable: 'false', callRecordingStatus: null, callInitiatedBy: null }, true)).toEqual({ recording: 'none' });
  });
  it('удалённая по сроку хранения запись (expired) отдаёт состояние expired независимо от recordingAvailable (#498)', () => {
    expect(callFeedFields({ type: 'call', userId: null, callRecordingAvailable: 'false', callRecordingStatus: 'expired', callInitiatedBy: null }, true)).toEqual({ recording: 'expired' });
    expect(callFeedFields({ type: 'call', userId: null, callRecordingAvailable: 'true', callRecordingStatus: 'expired', callInitiatedBy: null }, true)).toEqual({ recording: 'expired' });
  });
  it('не звонок полей не получает, автор действия не подменяется', () => {
    expect(callFeedFields({ ...call, type: 'message' }, true)).toEqual({});
    expect(callFeedFields({ ...call, userId: 9 }, true)).toEqual({ recording: 'stored' });
  });
});
