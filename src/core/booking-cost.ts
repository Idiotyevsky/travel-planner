import { z } from 'zod';

export const childAgeSchema = z.number().int().min(0).max(17);
export const childAgesSchema = z.array(childAgeSchema.nullable()).max(29);
export const roomGuestAssignmentsSchema = z.array(z.object({
  adults: z.number().int().min(0).max(30),
  children: z.array(z.number().int().min(0).max(28)).max(29),
})).min(1).max(30);
export const roomOccupancySchema = z.array(z.object({ adults: z.number().int().min(0).max(30), childAges: childAgesSchema })).min(1).max(30);
export const hotelPartyShape = {
  adults: z.number().int().min(1).max(30), rooms: z.number().int().min(1).max(30),
  childAges: childAgesSchema.optional(), partyUnconfirmed: z.literal(true).optional(),
  roomOccupancy: roomOccupancySchema.optional(),
};

export const estimateSchema = z.object({
  amount: z.number().finite().positive(), low: z.number().finite().positive(), high: z.number().finite().positive(),
  currency: z.literal('CNY'), basis: z.enum(['room_night','bed_night','person','total']),
  method: z.enum(['same_property_reference','comparable_properties','published_reference']),
  scope: z.enum(['property','room']), reason: z.string().min(8).max(1500),
  checkIn: z.string(), checkOut: z.string(), ...hotelPartyShape,
  evidence: z.array(z.object({sourceId:z.string(),quote:z.string().min(6).max(1400),amount:z.number().finite().positive(),propertyId:z.string().optional()})).min(1).max(8),
  checkedAt:z.string(),
}).refine(value=>value.low<=value.amount && value.amount<=value.high,'估算必须在列出的范围内');
export const priceOriginSchema = z.object({
  amount:z.number().finite().nonnegative(),currency:z.enum(['CNY','MOP','HKD','USD','EUR']),
  sourceId:z.string(),quote:z.string().min(3),
  rateToCny:z.number().finite().positive(),rateBase:z.number().finite().positive().default(1),rateSourceId:z.string(),rateQuote:z.string(),observedAt:z.string(),
});
