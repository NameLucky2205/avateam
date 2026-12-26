import { requireRole, viewerOf } from './auth/middleware.js';
import { createApiRouter, wrap } from './routes/shared.js';
import {
  holidayCalendarSchema, holidayOverrideSchema, holidayState, saveHolidayCalendar, saveHolidayOverride,
} from './holidays.js';

export const holidayRouter = createApiRouter();

holidayRouter.get('/holidays', wrap(async (req, res) => {
  res.json(await holidayState(viewerOf(req)));
}));

holidayRouter.put('/holidays', requireRole('owner', 'admin'), wrap(async (req, res) => {
  const viewer = viewerOf(req);
  await saveHolidayCalendar(viewer, holidayCalendarSchema.parse(req.body));
  res.json(await holidayState(viewer));
}));

holidayRouter.put('/holidays/me', wrap(async (req, res) => {
  const viewer = viewerOf(req);
  await saveHolidayOverride(viewer, holidayOverrideSchema.parse(req.body));
  res.json(await holidayState(viewer));
}));
