import { usableDay } from './planning-context';
import { z } from 'zod';
import { diningSchema, adjustmentRecordSchema, bookingPaymentSchema, dayRouteGuideSchema, requiredTripSchemaVersion, tripSchemaVersion, hotelPageContextSchema, localChangeSchema, directionSchema, draftSchema, pageImageSchema, placeSchema, placeLookupSchema, planSchema, researchEventSchema, type SavedTrip } from './types';
import { checkPlan, safeUrl } from './validation';
import { observedImages, verifyMediaReferences } from './media';
import { apiRunSchema } from './api-usage';
import { bindHotelLocationEvidence } from './hotel-location';
import { refreshHotelAssurances } from './hotel-quotes';
import { revalidateTrip } from './trip-validation';
import { weatherForecastSchema } from './weather-evidence';

export const savedTripSchema = z.object({
  schemaVersion: z.number().int().positive().optional(), generatorVersion: z.string().optional(),
  id: z.string().min(1), draft: draftSchema, plan: planSchema,
  checks: z.array(z.object({ severity: z.enum(['warning', 'error', 'info']), message: z.string(), code: z.string().optional(), scope: z.string().optional() })).default([]),
  sources: z.array(z.object({ id: z.string(), title: z.string(), url: z.string(), excerpt: z.string(), queriedAt: z.string().datetime(), kind: z.enum(['web', 'map', 'weather']), state: z.enum(['discovered', 'read', 'blocked']).optional(), content: z.string().max(40000).optional(), engine: z.string().optional(), hotelContext: hotelPageContextSchema.optional(), weatherForecast: weatherForecastSchema.optional().catch(undefined), images: z.array(pageImageSchema).max(36).optional(), places: z.array(placeSchema).max(10).optional(), guideLinks: z.array(z.object({ title: z.string().max(100), url: z.string().max(8192) })).max(8).optional() })).max(200),
  createdAt: z.string().datetime(), updatedAt: z.string().datetime(), kind: z.enum(['demo', 'ai']), bookedIds: z.array(z.string()), packedItems: z.array(z.string().max(1000)).max(30).optional(),
  // Several bounded sub-agents share one trip; their combined event count can exceed 100.
  // Validate each event without rejecting an otherwise valid saved result or dropping evidence.
  research: z.array(researchEventSchema).optional(), rawResponse: z.string().max(1000000).optional(), status: z.enum(['complete', 'needs_review', 'research_only']).optional(),
  planReview: z.object({fingerprint:z.string().max(100),changes:z.array(z.string().max(180)).max(100),suggestions:z.array(z.string().max(180)).max(4).optional(),proposals:z.array(z.object({issue:z.string().max(500),text:z.string().max(150)})).max(4).optional()}).optional(),
  routeNeedsReview: z.boolean().optional(),
  bookingPayments: z.array(bookingPaymentSchema).max(200).refine(records => new Set(records.map(record => record.key)).size === records.length).optional(),
  lastAdjustment: adjustmentRecordSchema.optional(),
  localChange: localChangeSchema.optional(),
  mediaLookups: z.record(z.object({ checkedAt: z.string().datetime(), message: z.string() })).optional(),
  placeLookups: z.record(placeLookupSchema).optional(),
  directions: z.record(directionSchema).optional(),
  dining: z.record(diningSchema).optional(),
  routeGuides: z.record(dayRouteGuideSchema).optional(),
  mapPreparation: z.object({ preparedAt: z.string().datetime(), status: z.enum(['ready', 'partial']), missingPlaces: z.array(z.string()).max(1000), missingRoutes: z.number().int().nonnegative(), message: z.string() }).optional(),
  hotelMapPreparation: z.object({ preparedAt: z.string().datetime(), missingPlaces: z.array(z.string()).max(1000), message: z.string() }).optional(),
  apiRuns: z.array(apiRunSchema).max(50).optional(),
});
export function parseSavedTrip(value: unknown): SavedTrip {
  const parsed = savedTripSchema.safeParse(value);
  if (!parsed.success) throw new Error('备份格式不正确，请选择由拾途导出的 JSON 行程文件');
  const trip = parsed.data;
  if ((trip.schemaVersion || 1) > tripSchemaVersion) throw new Error('该行程来自更高数据版本，请使用相应新版应用；原始记录已保留。');
  const requiredVersion = requiredTripSchemaVersion(trip);
  if (requiredVersion > (trip.schemaVersion || 1)) trip.schemaVersion = requiredVersion;
  if (trip.packedItems) trip.packedItems = [...new Set(trip.packedItems)].filter(item => trip.plan.packing.includes(item));
  trip.sources = trip.sources.filter(source => safeUrl(source.url));
  trip.sources.forEach(source => { if (source.images) source.images = observedImages(source.images); if (source.guideLinks) source.guideLinks = source.guideLinks.filter(link => safeUrl(link.url)); });
  Object.values(trip.placeLookups || {}).forEach(lookup => { if (lookup.decision) lookup.decision.evidenceUrls = lookup.decision.evidenceUrls.filter(url => !!safeUrl(url)); });
  verifyMediaReferences(trip.plan, trip.sources);
  const allowedIds = new Set(trip.sources.map(source => source.id));
  trip.plan.days.forEach(day => day.items.forEach(item => { item.sourceIds = item.sourceIds.filter(id => allowedIds.has(id)); }));
  trip.plan.bookings.forEach(item => { item.url = safeUrl(item.url) || ''; item.sourceIds = item.sourceIds.filter(id => allowedIds.has(id)); });
  trip.bookedIds = [...new Set(trip.bookedIds)].filter(id => trip.plan.bookings.some(item => item.id === id));
  refreshHotelAssurances(trip.plan, trip.sources, trip.draft);
  const storedChecks = trip.checks;
  const checks = checkPlan(trip.plan, trip.draft);
  for (const check of storedChecks) if ((check.code === 'published_planning_reuse' || check.code === 'research_goal_pending' || check.code?.startsWith('external_') || /网页|查询|资料|模型|待完善|已保留|本次调整/.test(check.message)) && !checks.some(item => item.message === check.message)) checks.push(check);
  bindHotelLocationEvidence(trip);
  const checked = revalidateTrip({ ...trip, checks, status: !trip.plan.days.some(usableDay) ? 'research_only' : trip.status === 'research_only' ? trip.status : checks.some(check => check.severity === 'error') ? 'needs_review' : trip.status });
  const version = requiredTripSchemaVersion(checked);
  if (version > (checked.schemaVersion || 1)) checked.schemaVersion = version;
  return checked;
}
