import { tool } from 'ai';
import { z } from 'zod';
import { CircuitOpenError } from '../common/circuit-breaker.js';
import { HttpError } from '../common/retry.js';
import type { BookingClientService } from '../booking-client/booking-client.service.js';
import type { DocumentsService } from '../documents/documents.service.js';

/**
 * The three tools the chat model may call. Tool failures are returned as
 * { error } objects (not thrown) so the model can explain the problem to the user.
 * When a dependency's circuit breaker is OPEN the tool answers at once with
 * { error, temporarilyUnavailable: true } instead of waiting for timeouts and retries.
 */
export function createTravelTools(deps: {
  documents: DocumentsService;
  bookingClient: BookingClientService;
  defaultUserId: number;
}) {
  const { documents, bookingClient, defaultUserId } = deps;

  return {
    searchTravelPolicy: tool({
      description:
        'Semantic search over the uploaded company travel-policy PDFs. Use it for any question about ' +
        'allowed spend, nightly hotel caps, star ratings, cancellation rules, per-diem or approvals.',
      inputSchema: z.object({
        query: z.string().min(2).describe('Natural-language question or keywords to look up in the policy'),
      }),
      execute: async ({ query }) => {
        try {
          const matches = await documents.searchPolicy(query, 4);
          if (matches.length === 0) {
            return { matches: [], note: 'No travel policy has been uploaded yet.' };
          }
          return { matches };
        } catch (error) {
          return toolError('Policy search failed', error);
        }
      },
    }),

    searchHotels: tool({
      description:
        'Search the SmartTrip hotel catalogue (Tunisia: Tunis, Hammamet, Sousse, Djerba). ' +
        'Prices are in TND per night.',
      inputSchema: z.object({
        city: z.string().optional().describe('City name, e.g. "Hammamet". Omit to search all cities.'),
        maxPrice: z.number().positive().optional().describe('Maximum price per night in TND'),
      }),
      execute: async ({ city, maxPrice }) => {
        try {
          const hotels = await bookingClient.searchHotels({ city, maxPrice });
          return { count: hotels.length, hotels };
        } catch (error) {
          return toolError('Hotel search failed', error);
        }
      },
    }),

    getWalletBalance: tool({
      description: `Get the travel wallet (balance in TND) of a user. The current demo user is userId ${defaultUserId}.`,
      inputSchema: z.object({
        userId: z.number().int().positive().optional().describe(`User id; defaults to ${defaultUserId}`),
      }),
      execute: async ({ userId }) => {
        try {
          return await bookingClient.getWallet(userId ?? defaultUserId);
        } catch (error) {
          if (error instanceof HttpError && error.status === 404) return { error: `No wallet for user ${userId}` };
          return toolError('Wallet lookup failed', error);
        }
      },
    }),
  };
}

export type TravelTools = ReturnType<typeof createTravelTools>;

export function toolError(prefix: string, error: unknown): { error: string; temporarilyUnavailable?: true } {
  if (error instanceof CircuitOpenError) {
    return {
      error: `${error.dependency} is temporarily unavailable, so this information cannot be fetched right now. Please try again in a moment.`,
      temporarilyUnavailable: true,
    };
  }
  return { error: `${prefix}: ${error instanceof Error ? error.message : String(error)}` };
}
