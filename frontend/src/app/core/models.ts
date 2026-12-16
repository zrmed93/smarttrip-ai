/*
 * TypeScript mirrors of the backend contracts (see DESIGN.md §4).
 * booking-service: Java records in booking-service/src/main/java/.../dto
 * ai-service:      zod schemas in ai-service/src/ai/itinerary.schema.ts and documents.service.ts
 * Money is a JSON number with 2 decimals (BigDecimal on the server), always TND.
 */

// ---- booking-service (/api/core) --------------------------------------------

export interface Wallet {
  userId: number;
  fullName: string;
  balance: number;
  currency: 'TND';
}

export interface Hotel {
  id: number;
  name: string;
  city: string;
  stars: number;
  pricePerNight: number;
  freeCancellation: boolean;
}

export type BookingStatus = 'CONFIRMED' | 'CANCELLED';

export interface Booking {
  id: number;
  bookingRef: string;
  userId: number;
  hotelId: number;
  hotelName: string;
  city: string;
  nights: number;
  totalCost: number;
  status: BookingStatus;
  /** null until ai-service has consumed booking.confirmed and written the briefing. */
  aiBriefing: string | null;
  aiBriefingReady: boolean;
  createdAt: string;
}

export interface BookingRequest {
  userId: number;
  hotelId: number;
  nights: number;
}

export interface BookingConfirmation {
  booking: Booking;
  remainingBalance: number;
}

// ---- ai-service (/api/ai) ---------------------------------------------------

export interface UploadResult {
  filename: string;
  pages: number;
  characters: number;
  chunks: number;
  replacedChunks: number;
  embeddingProvider: string;
  vectorStore: string;
}

export interface PolicyDocument {
  filename: string;
  chunks: number;
}

export interface ItineraryRequest {
  destination: string;
  nights: number;
  budgetTND?: number;
  preferences?: string;
  userId?: number;
}

export interface ItineraryDay {
  day: number;
  title: string;
  activities: string[];
  /** Activities, meals and transport for the day, excluding the hotel. */
  estimatedCost: number;
}

export interface Itinerary {
  destination: string;
  hotelId: number;
  hotelName: string;
  nights: number;
  /** Hotel cost = pricePerNight x nights, enforced server-side. */
  totalCostTND: number;
  withinBudget: boolean;
  /** null when the trip complies with the travel policy and the budget. */
  policyViolationReason: string | null;
  days: ItineraryDay[];
}

export interface AiHealth {
  status: string;
  llmProvider: string;
  database: 'up' | 'down';
  vectorStore: { provider: string; status: 'up' | 'down' };
  rabbitmq: 'up' | 'connecting';
}
