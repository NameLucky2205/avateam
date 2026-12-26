// HTTP-маршруты личного экрана «Моя работа» раздела «Разработка» (GitLab #388).
import { viewerOf } from '../auth/middleware.js';
import { upcomingMeetings } from '../calendar/model.js';
import { readMyWork } from '../dev/my-work.js';
import { createApiRouter, wrap } from './shared.js';

export const devMyWorkRouter = createApiRouter();

devMyWorkRouter.get('/dev/my-work', wrap(async (req, res) => {
  res.json(await readMyWork(viewerOf(req)));
}));

// Отдельно от работы: сбой календаря не должен прятать задачи.
devMyWorkRouter.get('/dev/my-work/meetings', wrap(async (req, res) => {
  res.json({ items: await upcomingMeetings(viewerOf(req)) });
}));
