import { z } from 'zod';
import { childAgesSchema as childAges, estimateSchema, hotelPartyShape as hotelParty, priceOriginSchema, roomGuestAssignmentsSchema, roomOccupancySchema } from './booking-cost';
import type { ApiPolicy, ApiRun } from './api-usage';
import { recoverBudgetEstimates } from './budget-estimates';
import { hotelDecisionSchema } from './hotel-decision-schema';
import { dateNumber, validStayDates } from './dates';
import { bookingRuleObservationSchema } from './booking-rule-schema';
import type { WeatherForecast } from './weather-evidence';

const fixedDate = z.string().refine(value => Number.isFinite(dateNumber(value)));
const fixedClock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const fixedKey = { id: z.string().min(1).max(100), date: fixedDate };
export const fixedCommitmentSchema = z.discriminatedUnion('kind', [
  z.object({ ...fixedKey, kind: z.literal('event'), title: z.string().trim().min(1).max(120), city: z.string().trim().max(100), location: z.string().trim().max(160), startTime: fixedClock, endTime: fixedClock }),
  z.object({ ...fixedKey, kind: z.literal('no_sightseeing') }),
]);
export type FixedCommitment = z.infer<typeof fixedCommitmentSchema>;

export const dietRestrictionsSchema = z.object({ avoid: z.string().max(300).optional(), allergens: z.string().max(300).optional(), style: z.enum(['vegetarian', 'vegan']).optional() }).strict();
export const maxWalkingMeters = 100_000;
export const mobilitySchema = z.object({
  maxWalkingMeters: z.number().int().min(1).max(maxWalkingMeters).optional(),
  stepFree: z.boolean().optional(),
}).strict();

// Freeze only the selected travel hints. Never copy conversation, evidence or undo history into a trip.
export const draftSchema = z.object({
  preferences: z.array(z.object({
    key: z.string().optional(), text: z.string().max(90), category: z.string().max(30),
    tier: z.enum(['hard','preference']).optional(),
    field: z.enum(['origin','startTime','pace','transport','diet','hotel']).optional(),
    applied: z.string().optional(), before: z.string().optional(),
  })).max(31).optional(),
  origin: z.string().max(100), destination: z.string().max(160),
  waypoints: z.array(z.string().max(160)).default([]),
  startDate: z.string(), endDate: z.string(), startTime: z.string(), endTime: z.string(),
  budget: z.number().finite().min(0).max(10000000), budgetType: z.enum(['person', 'total']),
  budgetHardLimit: z.boolean().optional(),
  includeTransport: z.boolean(), travelers: z.number().int().min(1).max(30),
  childAges: childAges.optional(),
  roomAssignments: roomGuestAssignmentsSchema.optional(),
  roomCount: z.number().int().min(1).max(30).optional(),
  hotelBudgetStrict: z.boolean().optional(),
  hotelNightlyBudget: z.number().finite().positive().max(10000000).nullable().optional(),
  companions: z.string(), pace: z.enum(['relaxed', 'balanced', 'packed']),
  interests: z.array(z.string()).max(20), transport: z.string(), hotel: z.string(),
  diet: z.string().max(1000), dietRestrictions: dietRestrictionsSchema.optional(), mustVisit: z.string().max(1000), notes: z.string().max(3000),
  description: z.string().max(5000),
  // Optional, bounded, derived guidance. Never append third-party text to the user's notes.
  travelResearch: z.array(z.object({
    city:z.string().min(1).max(80), place:z.string().max(80),
    topic:z.enum(['route','stay','food','ticket','alternative']),
    kind:z.enum(['正文','评论']), stance:z.enum(['推荐','提醒','劝退','中性']),
    excerpt:z.string().min(1).max(160),
    url:z.string().regex(/^https:\/\/www\.xiaohongshu\.com\/explore\/[a-zA-Z0-9]{12,40}$/),
  })).max(60).optional(),
  spotResearch: z.array(z.object({
    city:z.string().max(80),name:z.string().max(80),duration:z.string().max(40),
    suburb:z.literal(true).optional(),advice:z.string().max(180),sourceCount:z.number().int().nonnegative(),
  })).max(32).optional(),
  fixedCommitments: z.array(fixedCommitmentSchema).max(30).optional(),
  mobility: mobilitySchema.optional(),
});
export type TripDraft = z.infer<typeof draftSchema>;

const amount = z.number().finite().nonnegative().nullable().default(null);
const partyFareLineSchema = z.object({ label: z.string().min(1).max(80), unitPrice: z.number().finite().nonnegative(), quantity: z.number().int().min(1).max(30),
  sourceId: z.string().min(1).max(100), quote: z.string().min(1).max(1200) });
export type PartyFareLine = z.infer<typeof partyFareLineSchema>;
export const expenseLineSchema = z.object({ costId: z.string().optional(), label: z.string(), unitPrice: z.number().finite().nonnegative(), quantity: z.number().finite().positive(), priceType: z.enum(['estimate', 'reference']).optional(), basis: z.string().max(1500).optional(), chargeType: z.enum(['expense', 'refundable_deposit']).optional(), inclusion: z.enum(['required', 'optional', 'included']).optional(), selected: z.boolean().optional(),
  partyFare: z.array(partyFareLineSchema).min(2).max(30).optional() }).refine(line => !line.partyFare || line.quantity === 1 &&
    Math.round(line.unitPrice * 100) === line.partyFare.reduce((sum, part) => sum + Math.round(part.unitPrice * 100) * part.quantity, 0));
export type ExpenseLine = z.infer<typeof expenseLineSchema>;
export const isRefundableDeposit = (item: ExpenseLine) => item.chargeType === 'refundable_deposit' || item.chargeType === undefined && /(?:可退|全额退还|退还).{0,8}押金|押金.{0,8}(?:可退|全额退还)/.test(item.label);
export const expenseTotal = (items: ExpenseLine[]) => Math.round(items.filter(item => !isRefundableDeposit(item)).reduce((sum, item) => sum + item.unitPrice * item.quantity, 0) * 100) / 100;
export const budgetKnownAmount = (row: { amount: number | null; items?: ExpenseLine[] }) => row.amount ?? expenseTotal(row.items || []);
export const budgetRowSchema = z.preprocess(value => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const row = { ...value } as Record<string, unknown>;
  if (!Array.isArray(row.items)) return recoverBudgetEstimates(row);
  const priced: unknown[] = [], unpriced: { label: string; quantity: number }[] = [];
  for (const item of row.items) {
    if (item && typeof item === 'object' && item.unitPrice === null && typeof item.label === 'string' && typeof item.quantity === 'number' && Number.isFinite(item.quantity) && item.quantity > 0) unpriced.push({ label: item.label, quantity: item.quantity });
    else priced.push(item);
  }
  row.items = priced;
  if (unpriced.length) row.unpricedItems = [...(Array.isArray(row.unpricedItems) ? row.unpricedItems : []), ...unpriced];
  // Known line items can be only a subtotal (e.g. outbound fare, with return unknown).
  if (unpriced.length || row.amount === null && priced.length && row.incomplete !== false) row.incomplete = true;
  return recoverBudgetEstimates(row);
}, z.object({
  category: z.string(), amount, note: z.string(), items: z.array(expenseLineSchema).max(30).optional(),
  incomplete: z.boolean().optional(),
  quoteChecks: z.array(z.string().max(1500)).max(60).optional(),
  unpricedItems: z.array(z.object({ costId: z.string().optional(), label: z.string(), quantity: z.number().finite().positive() })).max(30).optional(),
}).transform(row => ({ ...row, amount: row.incomplete || row.unpricedItems?.length ? null : row.items?.length ? expenseTotal(row.items) : row.amount })));
export const pageImageSchema = z.object({ id: z.string().max(30), url: z.string().max(8192), caption: z.string().max(200).default(''), kind: z.enum(['photo', 'map']).default('photo'), width: z.number().nonnegative().optional(), height: z.number().nonnegative().optional() });
export type PageImage = z.infer<typeof pageImageSchema>;
export const placeSchema = z.object({ id: z.string(), name: z.string(), longitude: z.number().min(-180).max(180), latitude: z.number().min(-85).max(85), address: z.string().default(''), provider: z.literal('amap'), coordinateSystem: z.literal('gcj02'), precision: z.enum(['poi', 'city']).optional(), city: z.string().optional(), district: z.string().optional(), type: z.string().optional(), adcode: z.string().optional() });
export type Place = z.infer<typeof placeSchema>;
export const mealDealSchema = z.object({
  title:z.string().min(2).max(100), price:z.number().positive().max(99999),
});
export const dianpingEvidenceSchema = z.object({
  status:z.enum(['matched','listed']), label:z.string().max(120),
  shopPath:z.string().regex(/^\/shop\/[a-z0-9]+\/?$/i).optional(),
  reviews:z.number().int().positive().nullable().optional(),
  rating:z.number().min(1).max(5).nullable().optional(),
  price:z.number().positive().max(99999).nullable().optional(),
  hours:z.string().max(100).optional(), dishes:z.array(z.string().max(30)).max(5).optional(),
  highlights:z.array(z.string().max(40)).max(4).optional(),
  deals:z.array(mealDealSchema).max(6).optional(),
});
export type DianpingEvidence = z.infer<typeof dianpingEvidenceSchema>;
export const diningSchema = z.object({
  checkedAt: z.string().datetime(), anchor: z.string().max(200), anchorPlace: placeSchema.optional(), location: z.string(), originalTitle: z.string().optional(),
  automatic:z.boolean().optional(), reviewNote:z.string().max(160).optional(),
  selectedId: z.string().optional(),
  options: z.array(z.object({
    place: placeSchema, meters: z.number().nonnegative(),
    publicMenu:z.object({url:z.string().max(1500).regex(/^https:\/\//),price:z.number().positive().optional(),
      hours:z.string().max(60).optional(),dishes:z.array(z.string().max(20)).max(4),checkedAt:z.string().datetime()}).optional(),
    localFood:z.object({name:z.string().max(12),source:z.string().max(1500)}).optional(),
    baseScore:z.number().finite().optional(), reason:z.string().max(240).optional(),
    review:dianpingEvidenceSchema.extend({checkedAt:z.string().datetime()}).optional(),
    deal:mealDealSchema.extend({perPerson:z.number().positive(),note:z.string().max(140)}).optional(),
    dealNote:z.string().max(140).optional(), hours: z.string().max(300),
    price: z.number().positive().nullable(), rating: z.number().min(0).max(5).nullable(),
    tags: z.array(z.string().max(25)).max(4).optional(), hoursMatch: z.boolean(), cuisine: z.string().max(100),
  })).min(1).max(3),
});
export type Dining = z.infer<typeof diningSchema>;
export const placeLookupSchema = z.object({
  checkedAt: z.string().datetime(), candidates: z.array(placeSchema).max(10), selectedId: z.string().optional(),
  resolverVersion: z.number().optional(), selection: z.enum(['automatic', 'manual']).optional(),
  queryCity: z.string().max(160).optional(),
  queryStatus: z.enum(['success', 'error']).optional(), queryError: z.string().max(1500).optional(),
  decision: z.object({ kind: z.enum(['exact', 'specific', 'area', 'unresolved']), reason: z.string().max(1200), evidenceUrls: z.array(z.string().max(8192)).max(8).default([]) }).optional(),
});
export type PlaceLookup = z.infer<typeof placeLookupSchema>;
export const routeModeSchema = z.enum(['driving', 'walking', 'transit']);
export type RouteMode = z.infer<typeof routeModeSchema>;
export const directionStepSchema = z.object({
  kind: z.enum(['walk', 'subway', 'bus', 'rail', 'drive', 'taxi']),
  label: z.string().max(120),
  fromStop: z.string().max(100).optional(),
  toStop: z.string().max(100).optional(),
  viaStops: z.number().int().nonnegative().optional(),
  distance: z.number().nonnegative().optional(),
  duration: z.number().nonnegative().optional(),
});
export type DirectionStep = z.infer<typeof directionStepSchema>;
export const routeStopGuideSchema = z.object({
  order: z.number().int().positive(),
  label: z.string().max(24),
  tag: z.string().max(18).optional(),
});
export type RouteStopGuide = z.infer<typeof routeStopGuideSchema>;
export const routeLegGuideSchema = z.object({
  from: z.string().max(120),
  to: z.string().max(120),
  mode: z.string().max(40),
  pill: z.string().max(32).optional(),
  summary: z.string().max(260),
  tip: z.string().max(160).optional(),
  steps: z.array(directionStepSchema).max(20).optional(),
});
export type RouteLegGuide = z.infer<typeof routeLegGuideSchema>;
export const dayRouteGuideSchema = z.object({
  date: z.string().max(40),
  headline: z.string().max(120),
  paceSummary: z.string().max(200),
  generatedAt: z.string().datetime(),
  source: z.enum(['agent', 'amap']),
  stops: z.array(routeStopGuideSchema).max(24).optional(),
  legs: z.array(routeLegGuideSchema).max(20),
});
export type DayRouteGuide = z.infer<typeof dayRouteGuideSchema>;
export const directionSchema = z.object({
  mode: routeModeSchema, status: z.enum(['ready', 'partial', 'error']), queriedAt: z.string().datetime(),
  distance: z.number().nonnegative().nullable(), duration: z.number().nonnegative().nullable(), message: z.string(),
  fare: z.number().finite().nonnegative().nullable().optional(),
  walkingDistance: z.number().finite().nonnegative().optional(),
  steps: z.array(directionStepSchema).max(40).optional(),
  parts: z.array(z.object({ kind: z.enum(['driving', 'walking', 'transit']), name: z.string(), path: z.array(z.tuple([z.number().min(-180).max(180), z.number().min(-85).max(85)])).min(2).max(30000) })).max(2000),
});
export type Direction = z.infer<typeof directionSchema>;
const imageRefs = z.array(z.string().max(80)).max(12).optional();
export const budgetStrategySchema = z.object({
  target: z.number(), buffer: z.number(), available: z.number(), rooms: z.number(), nights: z.number(),
  estimatedFloor: z.number(), assumptions: z.array(z.string()),
  allocations: z.array(z.object({ category: z.string(), label: z.string(), initialTarget: z.number(), target: z.number(), selected: z.number(), remaining: z.number(), unitLimit: z.number(), unit: z.string() })),
  decisions: z.array(z.object({ category: z.string(), label: z.string(), amount: z.number(), accepted: z.boolean(), reason: z.string() })),
});
export type BudgetStrategy = z.infer<typeof budgetStrategySchema>;
const bookingOptionBaseSchema = z.object({
  name: z.string(), detail: z.string().default(''), price: amount,
  costId: z.string().optional(), estimate: estimateSchema.optional(), priceOrigin: priceOriginSchema.optional(),
  priceIssue: z.enum(['product_mismatch', 'currency_unverified', 'quote_conflict']).optional(),
  priceText: z.string().default(''), priceType: z.enum(['page', 'estimate', 'unknown']).default('unknown'),
  priceScope: z.enum(['page_reference', 'stale_reference', 'trip_quote']).optional(),
  hotelQuote: z.object({ propertyId: z.string().optional(), checkIn: z.string(), checkOut: z.string(), ...hotelParty, taxInclusive: z.boolean(), sourceId: z.string(), taxQuote: z.string().optional(), cancellationQuote: z.string(), checkedAt: z.string() }).optional(),
  observedPrice: z.object({ estimate:estimateSchema.optional(), price: z.number().positive(), basis: z.enum(['room_night', 'bed_night', 'total']), kind: z.enum(['reference', 'estimate', 'trip_quote']), sourceId: z.string(), quote: z.string(), checkedAt: z.string(), note: z.string(), taxQuote: z.string().default(''), cancellationQuote: z.string().default('') }).optional(),
  policyObservation: z.object({ sourceId: z.string(), quote: z.string(), scope: z.enum(['room', 'property']), checkedAt: z.string(), dateBound: z.boolean(), stayScope: z.object({ checkIn: z.string(), checkOut: z.string(), ...hotelParty }).optional() }).optional(),
  appliesTo: z.string().default(''), cancellation: z.string().default(''),
  conditions: z.string().default(''), url: z.string().default(''),
  sourceIds: z.array(z.string()).default([]), evidence: z.string().default(''),
  imageRefs,
  selected: z.boolean().default(false),
  priceBasis: z.enum(['room_night', 'bed_night', 'person', 'total', 'unknown']).default('unknown'),
  extras: z.array(expenseLineSchema).max(10).optional(),
  comparison: z.object({
    area: z.string().default(''), commute: z.string().default(''),
    breakfast: z.enum(['included', 'extra', 'unknown']).default('unknown'),
    cancellationType: z.enum(['free', 'limited', 'non_refundable', 'unknown']).default('unknown'),
    highlights: z.array(z.string()).max(4).default([]), tradeoffs: z.array(z.string()).max(3).default([]),
  }).optional(),
});

/** Prices are scoped to an actual stay, never shared implicitly across dates. */
export const hotelStayPriceSchema = bookingOptionBaseSchema.pick({ price: true, estimate: true, priceOrigin: true, priceIssue: true, priceText: true, priceType: true, priceScope: true, hotelQuote: true, observedPrice: true, policyObservation: true, appliesTo: true, cancellation: true, sourceIds: true, evidence: true, priceBasis: true, extras: true, comparison: true }).extend({
  checkIn: z.string(), checkOut: z.string(), ...hotelParty,
});
export type HotelStayPrice = z.infer<typeof hotelStayPriceSchema>;
const serviceEndpointSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  station: z.string().trim().min(2).max(60),
});
export const scheduledTransportModeSchema = z.enum(['rail', 'air', 'coach', 'ferry']);
export const activityTransportModeSchema = z.enum(['rail', 'air', 'coach', 'ferry', 'shuttle', 'special_bus', 'driving', 'walking', 'transit']);
export type ActivityTransportMode = z.infer<typeof activityTransportModeSchema>;
const flightSegmentSchema = z.object({
  operator: z.string().trim().min(2).max(80),
  serviceId: z.string().trim().regex(/^(?:[A-Z][A-Z0-9]|\d[A-Z])\d{3,4}$/i),
  departure: serviceEndpointSchema,
  arrival: serviceEndpointSchema,
  quote: z.string().trim().min(12).max(450),
});
export const transportServiceSchema = z.object({
  mode: scheduledTransportModeSchema,
  operator: z.string().trim().min(2).max(80).optional(),
  serviceId: z.string().trim().min(2).max(12),
  fareClass: z.string().trim().min(2).max(24),
  departure: serviceEndpointSchema,
  arrival: serviceEndpointSchema,
  sourceId: z.string().min(1).max(100),
  quote: z.string().trim().min(12).max(1200),
  segments: z.tuple([flightSegmentSchema, flightSegmentSchema]).optional(),
}).refine(service => service.segments ? service.mode === 'air' : service.quote.length <= 650);
export type TransportService = z.infer<typeof transportServiceSchema>;
export const transportSelectionSchema = z.object({
  bookingId: z.string().min(1).max(200),
  serviceKey: z.string().min(1).max(1200),
});
export type TransportSelection = z.infer<typeof transportSelectionSchema>;
export const ticketAdmissionSchema = z.object({
  date: fixedDate, kind: z.enum(['entry', 'visit']), start: fixedClock, end: fixedClock,
}).refine(window => window.start < window.end);
export type TicketAdmission = z.infer<typeof ticketAdmissionSchema>;
export const ticketSelectionSchema = z.object({
  bookingId: z.string().min(1).max(200), optionKey: z.string().min(1).max(900),
  admission: ticketAdmissionSchema,
});
export type TicketSelection = z.infer<typeof ticketSelectionSchema>;
export type BookingSelection = TransportSelection | TicketSelection;
export const bookingOptionSchema = bookingOptionBaseSchema.extend({
  stayPrices: z.array(hotelStayPriceSchema).max(56).optional(),
  transportService: transportServiceSchema.optional(),
});

const emptyToUndefined = (value: unknown) => (value === null || value === '' ? undefined : value);
const optionalString = () => z.preprocess(emptyToUndefined, z.string().optional());
const optionalBoundedString = (max: number) => z.preprocess(emptyToUndefined, z.string().max(max).optional());
const optionalNonNegInt = () => z.preprocess(emptyToUndefined, z.number().int().nonnegative().optional());
const stringOrEmpty = () => z.preprocess(value => (value === null || value === undefined ? '' : value), z.string());
const optionalTransportMode = () => z.preprocess(
  value => (value === null || value === '' ? undefined : value === 'taxi' ? 'driving' : value),
  activityTransportModeSchema.optional(),
);

export const planSchema = z.object({
  fixedEvents:z.array(z.object({date:z.string(),title:z.string(),city:z.string(),location:z.string(),sourceText:z.string().min(6),noSightseeing:z.boolean().default(false)})).max(30).optional(),
  title: z.string().min(1).max(120), summary: z.string().max(1500),
  nightAssignments: z.array(z.object({ date: z.string(), kind: z.enum(['hotel', 'transport', 'self_arranged', 'unresolved']), city: z.string(), bookingId: optionalString(), note: z.string().max(1000).default('') })).max(14).optional(),
  days: z.array(z.object({
    date: z.string(), theme: z.string(), city: optionalBoundedString(160), timeZone: optionalBoundedString(100),
    scheduleEdited: z.preprocess(emptyToUndefined, z.literal('cross_day').optional()),
    items: z.array(z.object({
      start: z.string(), end: z.string(), title: z.string(),
      category: z.enum(['transport', 'sight', 'meal', 'rest', 'hotel']),
      description: stringOrEmpty(), location: stringOrEmpty(), transport: stringOrEmpty(), transportMode: optionalTransportMode(),
      bookingId: optionalString(), optionIndex: optionalNonNegInt(),
      costId: optionalString(), costIncludedAt: optionalString(),
      cost: amount, sourceIds: z.preprocess(v => (v == null ? [] : v), z.array(z.string()).default([])),
      scheduleEdited: z.preprocess(emptyToUndefined, z.enum(['explicit', 'flexible']).optional()),
      ticketAdmission: z.preprocess(emptyToUndefined, ticketAdmissionSchema.optional()),
      imageRefs: z.preprocess(v => (v === null ? undefined : v), imageRefs),
    })).min(1).max(20),
  })).min(1).max(14),
  budget: z.array(budgetRowSchema).min(1).max(15),
  bookings: z.array(z.object({
    id: z.string(), title: z.string(), city: optionalBoundedString(160), category: z.enum(['transport', 'hotel', 'ticket']),
    priority: z.enum(['high', 'medium', 'low']), strategy: z.string(), when: z.string(),
    channel: z.string(), url: z.string(), alternative: z.string(), sourceIds: z.preprocess(v => (v == null ? [] : v), z.array(z.string()).default([])),
    imageRefs: z.preprocess(v => (v === null ? undefined : v), imageRefs),
    ruleObservations: z.preprocess(emptyToUndefined, z.array(bookingRuleObservationSchema).max(60).optional()),
    options: z.preprocess(v => (v == null ? [] : v), z.array(bookingOptionSchema).max(8).default([])),
  })).max(30),
  stay: z.object({ area: z.string(), reason: z.string(), nightlyBudget: amount, nights: z.preprocess(emptyToUndefined, z.number().int().min(0).max(14).optional()), segments: z.preprocess(emptyToUndefined, z.array(z.object({ checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), city: z.string().min(1), bookingId: optionalString(), optionIndex: z.preprocess(emptyToUndefined, z.number().int().min(0).max(7).optional()), selectionPending: z.preprocess(emptyToUndefined, z.literal(true).optional()) })).max(14).optional()) }),
  packing: z.preprocess(v => (v == null ? [] : v), z.array(z.string()).max(30)), tips: z.preprocess(v => (v == null ? [] : v), z.array(z.string()).max(30)),
  budgetActions: z.array(z.object({ title: z.string(), saving: amount, tradeoff: z.string(), instruction: z.string() })).max(8).default([]),
  budgetStrategy: budgetStrategySchema.optional(),
  hotelDecision: hotelDecisionSchema.optional(),
  hotelDecisions: z.array(hotelDecisionSchema).max(14).optional(),
});
export type TravelPlan = z.infer<typeof planSchema>;
export const localScheduleEditSchema = z.object({
  date: fixedDate,
  targetDate: fixedDate.optional(),
  activity: planSchema.shape.days.element.shape.items.element,
  start: fixedClock,
  end: fixedClock,
});
export type LocalScheduleEdit = z.infer<typeof localScheduleEditSchema>;
export type Source = {
  id: string; title: string; url: string; excerpt: string; queriedAt: string; kind: 'web' | 'map' | 'weather';
  state?: 'discovered' | 'read' | 'blocked'; content?: string; engine?: string;
  images?: PageImage[]; places?: Place[]; guideLinks?: { title: string; url: string }[];
  hotelContext?: HotelPageContext;
  weatherForecast?: WeatherForecast;
};
export const hotelQuerySchema = z.object({ propertyId: z.string().regex(/^\d+$/), checkIn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), checkOut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), ...hotelParty }).refine(value => validStayDates(value.checkIn, value.checkOut), '入住/退房日期无效或顺序不正确');
export const hotelPageContextSchema = z.object({ requested: hotelQuerySchema, observed: z.object({ checkIn: z.string().optional(), checkOut: z.string().optional(), displayedCheckIn: z.string().max(40).optional(), displayedCheckOut: z.string().max(40).optional(), adults: z.number().int().positive().optional(), rooms: z.number().int().positive().optional(), children: z.number().int().min(0).max(29).optional(), childAges: childAges.optional(), roomOccupancy: roomOccupancySchema.optional() }), matched: z.boolean() });
export type HotelQuery = z.infer<typeof hotelQuerySchema>;
export type HotelPageContext = z.infer<typeof hotelPageContextSchema>;
export const researchEventSchema = z.object({
  id: z.string(), tool: z.string(), title: z.string(), detail: z.string(),
  status: z.enum(['running', 'success', 'error']), startedAt: z.string(), finishedAt: z.string().optional(),
  url: z.string().optional(), result: z.string().optional(), initiatedBy: z.enum(['agent', 'system']),
});
export type ResearchEvent = z.infer<typeof researchEventSchema>;
export type Check = { severity: 'error' | 'warning' | 'info'; message: string; code?: string; scope?: string };
export const adjustmentRequestSchema = z.object({ instruction: z.string(), title: z.string().optional(), tradeoff: z.string().optional(), operation: z.enum(['itinerary', 'hotel_evidence', 'booking_evidence']).optional(), category: z.enum(['ticket', 'transport']).optional(), bookingIds: z.array(z.string()).optional() });
export type AdjustmentRequest = z.infer<typeof adjustmentRequestSchema>;
export const adjustmentRecordSchema = z.object({
  title: z.string(), instruction: z.string(), requestedAt: z.string().datetime(),
  status: z.enum(['applied', 'partial', 'unchanged']),
  beforeTotal: z.number(), afterTotal: z.number(), changes: z.array(z.string()), issues: z.array(z.string()),
  operation: z.enum(['itinerary', 'hotel_evidence', 'booking_evidence']).optional(),
  disposition: z.enum(['committed', 'rejected']).optional(),
  bookingIds: z.array(z.string()).optional(),
});
export type AdjustmentRecord = z.infer<typeof adjustmentRecordSchema>;
export const localChangeSchema = z.object({
  id: z.string(), kind: z.literal('hotel_selection'), baseUpdatedAt: z.string(), committedAt: z.string(),
  bookingId: z.string(), optionIndex: z.number().int().nonnegative(),
  affectedDays: z.array(z.string()), checks: z.array(z.string()),
  connectionStays: z.array(z.string()).optional(),
  pending: z.array(z.enum(['map_connections', 'travel_times'])),
});
export const maxBookingPaymentMinor = 1_000_000_000;
export const bookingLedgerSchemaVersion = 3;
export const bookingRuleHistorySchemaVersion = 4;
export const transportServiceSchemaVersion = 5;
export const bookingFareSchemaVersion = 6;
export const transportPartyFareSchemaVersion = 7;
export const flightConnectionSchemaVersion = 8;
export const roomGuestSchemaVersion = 9;
export const tripSchemaVersion = roomGuestSchemaVersion;
export const bookingLedgerEntrySchema = z.object({
  id: z.string().min(1).max(100), kind: z.enum(['refund', 'credit']),
  amountMinor: z.number().int().positive().max(maxBookingPaymentMinor),
  basis: z.string().trim().min(1).max(500), recordedAt: z.string().datetime(),
});
export type BookingLedgerEntry = z.infer<typeof bookingLedgerEntrySchema>;
export const bookingPaymentSchema = z.object({
  key: z.string().min(1).max(16000), bookingId: z.string().min(1), title: z.string().min(1).max(500),
  detail: z.string().max(1200).optional(),
  category: z.enum(['hotel', 'ticket', 'transport']),
  amountMinor: z.number().int().nonnegative().max(maxBookingPaymentMinor), recordedAt: z.string().datetime(),
  entries: z.array(bookingLedgerEntrySchema).min(1).max(50).optional(),
  creditBaseMinor: z.number().int().positive().max(maxBookingPaymentMinor).optional(),
}).refine(record => {
  const entries = record.entries || [];
  const refunds = entries.filter(entry => entry.kind === 'refund').reduce((sum, entry) => sum + entry.amountMinor, 0);
  const credits = entries.filter(entry => entry.kind === 'credit').reduce((sum, entry) => sum + entry.amountMinor, 0);
  return new Set(entries.map(entry => entry.id)).size === entries.length && refunds <= record.amountMinor
    && (record.amountMinor > 0 || credits > 0) && (credits > 0 ? credits <= (record.creditBaseMinor || 0) : record.creditBaseMinor === undefined);
});
export type BookingPayment = z.infer<typeof bookingPaymentSchema>;
export function requiredTripSchemaVersion(trip: Pick<SavedTrip, 'plan' | 'bookingPayments' | 'draft' | 'sources'>) {
  const hasRoomOccupancy = (rate: Pick<TravelPlan['bookings'][number]['options'][number], 'hotelQuote' | 'estimate' | 'policyObservation' | 'observedPrice'>) =>
    rate.hotelQuote?.roomOccupancy || rate.estimate?.roomOccupancy || rate.policyObservation?.stayScope?.roomOccupancy || rate.observedPrice?.estimate?.roomOccupancy;
  if (trip.draft.roomAssignments || trip.sources.some(source => source.hotelContext?.requested.roomOccupancy || source.hotelContext?.observed.roomOccupancy) ||
    trip.plan.bookings.some(booking => booking.options.some(option => hasRoomOccupancy(option) ||
      option.stayPrices?.some(rate => rate.roomOccupancy || hasRoomOccupancy(rate))))) return roomGuestSchemaVersion;
  if (trip.plan.bookings.some(booking => booking.options.some(option => option.transportService?.segments))) return flightConnectionSchemaVersion;
  const hasPartyFare = (lines?: ExpenseLine[]) => lines?.some(line => line.partyFare);
  if (trip.plan.budget.some(row => hasPartyFare(row.items)) || trip.plan.bookings.some(booking => booking.options.some(option =>
    hasPartyFare(option.extras) || option.stayPrices?.some(stay => hasPartyFare(stay.extras))))) return transportPartyFareSchemaVersion;
  if (trip.plan.bookings.some(booking => booking.options.some(option => option.priceIssue === 'quote_conflict' || option.stayPrices?.some(price => price.priceIssue === 'quote_conflict')))) return bookingFareSchemaVersion;
  if (trip.plan.days.some(day => day.items.some(item => item.transportMode)) || trip.plan.bookings.some(booking => booking.options.some(({ transportService }) =>
    transportService && (transportService.operator || transportService.mode === 'coach' || transportService.mode === 'ferry')))) return transportServiceSchemaVersion;
  if (trip.plan.bookings.some(booking => booking.ruleObservations?.some(rule => rule.binding))) return bookingRuleHistorySchemaVersion;
  return trip.bookingPayments?.some(record => record.entries?.length) ? bookingLedgerSchemaVersion : 1;
}
export type SavedTrip = {
  schemaVersion?: number; generatorVersion?: string;
  id: string; draft: TripDraft; plan: TravelPlan; sources: Source[]; checks: Check[];
  createdAt: string; updatedAt: string; kind: 'demo' | 'ai'; bookedIds: string[]; packedItems?: string[];
  research?: ResearchEvent[]; rawResponse?: string; status?: 'complete' | 'needs_review' | 'research_only';
  bookingPayments?: BookingPayment[];
  planReview?: { fingerprint:string; changes:string[]; suggestions?:string[]; proposals?:{issue:string;text:string}[] };
  routeNeedsReview?: boolean;
  lastAdjustment?: AdjustmentRecord;
  localChange?: z.infer<typeof localChangeSchema>;
  mediaLookups?: Record<string, { checkedAt: string; message: string }>;
  placeLookups?: Record<string, PlaceLookup>;
  directions?: Record<string, Direction>;
  dining?: Record<string, Dining>;
  routeGuides?: Record<string, DayRouteGuide>;
  mapPreparation?: { preparedAt: string; status: 'ready' | 'partial'; missingPlaces: string[]; missingRoutes: number; message: string };
  hotelMapPreparation?: { preparedAt: string; missingPlaces: string[]; message: string };
  apiRuns?: ApiRun[];
};
export type Settings = {
  model: string;
  provider?: import('./providers').LlmProviderId;
  baseUrl?: string;
  providerModels?: Record<string, string>;
  fastEnabled?: boolean;
  fastProvider?: import('./providers').LlmProviderId;
  fastBaseUrl?: string;
  fastModel?: string;
  searchEnabled: boolean;
  searchProvider?: import('./providers').SearchProviderId;
  apiPolicy?: ApiPolicy;
  editorialStyle?: import('./editorial-voice').EditorialStyle;
  editorialStyleNote?: string;
  hasKey: boolean;
  savedProviderKeys?: string[];
  hasFastKey?: boolean;
  hasBochaKey?: boolean;
  hasTavilyKey?: boolean;
  hasAmapKey: boolean;
  hasAmapJsKey?: boolean;
  hasAmapJsSecurity?: boolean;
};
export type Operation = 'chat' | 'models' | 'search' | 'read_page' | 'load_image' | 'map_tile' | 'amap_poi' | 'amap_nearby' | 'amap_geocode' | 'amap_weather' | 'open_meteo' | 'amap_route' | 'amap_route_detail';
export type Progress = { text: string; detail?: string; event?: ResearchEvent; sources?: Source[]; budget?: BudgetStrategy; requirements?: TripDraft; usage?: ApiRun; phase?: 'research' | 'planning' | 'checking' };

export function localDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}
export function emptyDraft(): TripDraft {
  return { origin: '', destination: '', waypoints: [], startDate: '', endDate: '', startTime: '09:00', endTime: '21:00',
    budget: 0, budgetType: 'total', includeTransport: true, travelers: 1, companions: '独自旅行',
    pace: 'balanced', interests: [], transport: '灵活选择', hotel: '灵活选择', hotelNightlyBudget: null,
    diet: '', mustVisit: '', notes: '', description: '' };
}
