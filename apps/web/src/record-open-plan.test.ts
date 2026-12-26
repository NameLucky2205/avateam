import { describe, expect, it } from 'vitest';
import { recordOpenPlan } from './record-open-plan';

const ticket = { objectTypeKey: 'ticket', data: {}, locations: [] };
const devTask = { objectTypeKey: 'task', data: { _dev: true }, locations: [] };
const plainTask = { objectTypeKey: 'task', data: {}, locations: [] };

describe('какой карточкой открыть запись по номеру', () => {
  it('обращение по ссылке из «Разработки» открывается карточкой обращения, а не задачи разработки', () => {
    expect(recordOpenPlan({ inDevSection: true, devSectionOpen: true, record: ticket }))
      .toEqual({ panel: 'standard', typeKey: 'ticket', keepSection: false });
    expect(recordOpenPlan({ inDevSection: true, devSectionOpen: true, record: { objectTypeKey: 'contact' } }))
      .toEqual({ panel: 'standard', typeKey: 'contact', keepSection: false });
  });
  it('задача в «Разработке» остаётся в карточке разработки', () => {
    expect(recordOpenPlan({ inDevSection: true, devSectionOpen: true, record: devTask })).toEqual({ panel: 'dev-section' });
    expect(recordOpenPlan({ inDevSection: true, devSectionOpen: true, record: plainTask })).toEqual({ panel: 'dev-section' });
  });
  it('из другого раздела задача разработки открывается боковой карточкой, обычная — своей', () => {
    expect(recordOpenPlan({ inDevSection: false, devSectionOpen: true, record: devTask })).toEqual({ panel: 'development' });
    expect(recordOpenPlan({ inDevSection: false, devSectionOpen: true, record: { objectTypeKey: 'task', data: {}, locations: [{}] } })).toEqual({ panel: 'development' });
    expect(recordOpenPlan({ inDevSection: false, devSectionOpen: false, record: devTask })).toEqual({ panel: 'standard', typeKey: 'task', keepSection: false });
    expect(recordOpenPlan({ inDevSection: false, devSectionOpen: true, record: plainTask })).toEqual({ panel: 'standard', typeKey: 'task', keepSection: false });
  });
  it('запись не прочиталась — человек остаётся в своём разделе', () => {
    expect(recordOpenPlan({ inDevSection: true, devSectionOpen: true, record: null })).toEqual({ panel: 'dev-section' });
    expect(recordOpenPlan({ inDevSection: false, devSectionOpen: true, record: null })).toEqual({ panel: 'standard', typeKey: '', keepSection: true });
  });
});
