// HTTP-маршруты поставок релизов заказчику и обещаний (GitLab #418, #449).
import { z } from 'zod';
import { viewerOf } from '../auth/middleware.js';
import {
  createCustomerDelivery,
  createCustomerPromise,
  deleteCustomerDelivery,
  deleteCustomerPromise,
  DELIVERY_CHECKLIST_PHASES,
  DELIVERY_COMPOSITION_KINDS,
  DELIVERY_STATUSES,
  getCustomerDeliverySummary,
  listCustomerDeliveries,
  listCustomerPromises,
  MAX_CHECKLIST_ITEMS,
  MAX_COMPOSITION_ITEMS,
  MAX_ENVIRONMENT_LEN,
  MAX_INSTRUCTIONS_LEN,
  MAX_KNOWN_ISSUES_LEN,
  MAX_PROMISE_NOTES_LEN,
  MAX_PROMISE_TITLE_LEN,
  MAX_VERSION_LABEL_LEN,
  prefillDeliveryFromRelease,
  PROMISE_STATUSES,
  toggleDeliveryChecklistItem,
  updateCustomerDelivery,
  updateCustomerPromise,
} from '../dev/deliveries.js';
import { createApiRouter, recordIdSchema, wrap } from './shared.js';

export const devDeliveriesRouter = createApiRouter();

const compositionItemSchema = z.object({
  recordId: recordIdSchema.nullable().optional(),
  key: z.string().trim().max(40).nullable().optional(),
  title: z.string().trim().min(1).max(300),
  kind: z.enum(DELIVERY_COMPOSITION_KINDS).optional(),
}).strict();

const checklistItemSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  text: z.string().trim().min(1).max(500),
  done: z.boolean().optional(),
  phase: z.enum(DELIVERY_CHECKLIST_PHASES).optional(),
}).strict();

const deliveriesQuerySchema = z.object({
  projectId: recordIdSchema.optional(),
  customerRecordId: recordIdSchema.optional(),
  contractRecordId: recordIdSchema.optional(),
  releaseId: recordIdSchema.optional(),
  status: z.enum(DELIVERY_STATUSES).optional(),
});

const createDeliverySchema = z.object({
  projectId: recordIdSchema,
  customerRecordId: recordIdSchema.nullable().optional(),
  contractRecordId: recordIdSchema.nullable().optional(),
  releaseId: recordIdSchema.nullable().optional(),
  versionLabel: z.string().trim().max(MAX_VERSION_LABEL_LEN).optional(),
  environment: z.string().trim().min(1).max(MAX_ENVIRONMENT_LEN).optional(),
  deliveredAt: z.string().datetime({ offset: true }).nullable().optional(),
  status: z.enum(DELIVERY_STATUSES).optional(),
  composition: z.array(compositionItemSchema).max(MAX_COMPOSITION_ITEMS).optional(),
  checklist: z.array(checklistItemSchema).max(MAX_CHECKLIST_ITEMS).optional(),
  instructions: z.string().max(MAX_INSTRUCTIONS_LEN).optional(),
  knownIssues: z.string().max(MAX_KNOWN_ISSUES_LEN).optional(),
  autoFillFromRelease: z.boolean().optional(),
}).strict();

const updateDeliverySchema = z.object({
  customerRecordId: recordIdSchema.nullable().optional(),
  contractRecordId: recordIdSchema.nullable().optional(),
  releaseId: recordIdSchema.nullable().optional(),
  versionLabel: z.string().trim().min(1).max(MAX_VERSION_LABEL_LEN).optional(),
  environment: z.string().trim().min(1).max(MAX_ENVIRONMENT_LEN).optional(),
  deliveredAt: z.string().datetime({ offset: true }).nullable().optional(),
  status: z.enum(DELIVERY_STATUSES).optional(),
  composition: z.array(compositionItemSchema).max(MAX_COMPOSITION_ITEMS).optional(),
  checklist: z.array(checklistItemSchema).max(MAX_CHECKLIST_ITEMS).optional(),
  instructions: z.string().max(MAX_INSTRUCTIONS_LEN).optional(),
  knownIssues: z.string().max(MAX_KNOWN_ISSUES_LEN).optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

const toggleChecklistSchema = z.object({
  done: z.boolean(),
}).strict();

const promisesQuerySchema = z.object({
  projectId: recordIdSchema.optional(),
  customerRecordId: recordIdSchema.optional(),
  contractRecordId: recordIdSchema.optional(),
  releaseId: recordIdSchema.optional(),
  status: z.enum(PROMISE_STATUSES).optional(),
});

const dateOnlySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Укажите дату в формате ГГГГ-ММ-ДД');

const createPromiseSchema = z.object({
  projectId: recordIdSchema,
  customerRecordId: recordIdSchema.nullable().optional(),
  contractRecordId: recordIdSchema.nullable().optional(),
  releaseId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1, 'Укажите суть обещания').max(MAX_PROMISE_TITLE_LEN),
  promisedDate: dateOnlySchema.nullable().optional(),
  status: z.enum(PROMISE_STATUSES).optional(),
  notes: z.string().max(MAX_PROMISE_NOTES_LEN).optional(),
}).strict();

const updatePromiseSchema = z.object({
  customerRecordId: recordIdSchema.nullable().optional(),
  contractRecordId: recordIdSchema.nullable().optional(),
  releaseId: recordIdSchema.nullable().optional(),
  title: z.string().trim().min(1).max(MAX_PROMISE_TITLE_LEN).optional(),
  promisedDate: dateOnlySchema.nullable().optional(),
  status: z.enum(PROMISE_STATUSES).optional(),
  notes: z.string().max(MAX_PROMISE_NOTES_LEN).optional(),
}).strict().refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Нечего менять' });

// Статические и префиксные маршруты — строго до параметрического /dev/deliveries/:id.
devDeliveriesRouter.get('/dev/deliveries/release-prefill/:releaseId', wrap(async (req, res) => {
  const releaseId = recordIdSchema.parse(req.params.releaseId);
  res.json(await prefillDeliveryFromRelease(releaseId, viewerOf(req)));
}));

devDeliveriesRouter.get('/dev/deliveries/by-customer/:customerId', wrap(async (req, res) => {
  const customerId = recordIdSchema.parse(req.params.customerId);
  res.json(await getCustomerDeliverySummary(customerId, viewerOf(req)));
}));

devDeliveriesRouter.get('/dev/deliveries', wrap(async (req, res) => {
  const q = deliveriesQuerySchema.parse(req.query);
  res.json(await listCustomerDeliveries(viewerOf(req), q));
}));

devDeliveriesRouter.post('/dev/deliveries', wrap(async (req, res) => {
  const body = createDeliverySchema.parse(req.body ?? {});
  res.status(201).json(await createCustomerDelivery(body, viewerOf(req)));
}));

devDeliveriesRouter.patch('/dev/deliveries/:id/checklist/:itemId', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const itemId = z.string().trim().min(1).max(64).parse(req.params.itemId);
  const { done } = toggleChecklistSchema.parse(req.body ?? {});
  res.json(await toggleDeliveryChecklistItem(id, itemId, done, viewerOf(req)));
}));

devDeliveriesRouter.patch('/dev/deliveries/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = updateDeliverySchema.parse(req.body ?? {});
  res.json(await updateCustomerDelivery(id, body, viewerOf(req)));
}));

devDeliveriesRouter.delete('/dev/deliveries/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await deleteCustomerDelivery(id, viewerOf(req)));
}));

// Обещания заказчикам (#418).
devDeliveriesRouter.get('/dev/promises', wrap(async (req, res) => {
  const q = promisesQuerySchema.parse(req.query);
  res.json(await listCustomerPromises(viewerOf(req), q));
}));

devDeliveriesRouter.post('/dev/promises', wrap(async (req, res) => {
  const body = createPromiseSchema.parse(req.body ?? {});
  res.status(201).json(await createCustomerPromise(body, viewerOf(req)));
}));

devDeliveriesRouter.patch('/dev/promises/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  const body = updatePromiseSchema.parse(req.body ?? {});
  res.json(await updateCustomerPromise(id, body, viewerOf(req)));
}));

devDeliveriesRouter.delete('/dev/promises/:id', wrap(async (req, res) => {
  const id = recordIdSchema.parse(req.params.id);
  res.json(await deleteCustomerPromise(id, viewerOf(req)));
}));
