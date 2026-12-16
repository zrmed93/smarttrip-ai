import { Inject, Injectable } from '@nestjs/common';
import { convertToModelMessages, type ModelMessage, type UIMessage, type UIMessageChunk } from 'ai';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { BookingClientService } from '../booking-client/booking-client.service.js';
import { DocumentsService } from '../documents/documents.service.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from '../llm/llm-provider.strategy.js';
import { createTravelTools } from './travel-tools.js';

/**
 * Accepts either Vercel AI SDK UI messages ({ id, role, parts }, as sent by @ai-sdk/angular Chat)
 * or plain { role, content } messages (curl / requests.http friendly).
 */
const simpleMessage = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1),
});
const uiMessage = z.looseObject({
  id: z.string().optional(),
  role: z.enum(['user', 'assistant', 'system']),
  parts: z.array(z.looseObject({ type: z.string() })),
});

export const chatRequestSchema = z.object({
  messages: z.array(z.union([simpleMessage, uiMessage])).min(1).max(100),
  userId: z.number().int().positive().optional(),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

@Injectable()
export class ChatService {
  constructor(
    @Inject(LLM_PROVIDER) private readonly llm: LLMProviderStrategy,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly documents: DocumentsService,
    private readonly bookingClient: BookingClientService,
  ) {}

  async streamChat(request: ChatRequest): Promise<ReadableStream<UIMessageChunk>> {
    const userId = request.userId ?? this.config.demoUserId;
    const tools = createTravelTools({
      documents: this.documents,
      bookingClient: this.bookingClient,
      defaultUserId: userId,
    });

    return this.llm.streamChat({
      instructions: buildInstructions(userId),
      messages: await toModelMessages(request.messages),
      tools,
      maxSteps: 5,
    });
  }
}

async function toModelMessages(messages: ChatRequest['messages']): Promise<ModelMessage[]> {
  const isUi = messages.some((m) => 'parts' in m);
  if (isUi) {
    // System messages from the client are dropped: instructions are owned by the server.
    const ui = messages.filter((m): m is z.infer<typeof uiMessage> => 'parts' in m && m.role !== 'system');
    return convertToModelMessages(ui as unknown as UIMessage[], { ignoreIncompleteToolCalls: true });
  }
  return (messages as Array<z.infer<typeof simpleMessage>>).map((m) => ({ role: m.role, content: m.content }));
}

function buildInstructions(userId: number): string {
  const today = new Date().toISOString().slice(0, 10);
  return [
    'You are SmartTrip AI, a friendly travel & expense concierge for business and leisure trips in Tunisia.',
    `Today is ${today}. The signed-in user is userId ${userId} (demo user). All amounts are in Tunisian dinars (TND).`,
    '',
    'Rules:',
    '- Use the tools instead of guessing: searchHotels for availability/prices, getWalletBalance for budget,',
    '  searchTravelPolicy for anything the company travel policy might regulate.',
    '- Call only the tools the question needs (a balance question needs only getWalletBalance; small talk needs none).',
    '  Do not repeat a tool call whose result is already in this conversation.',
    '- When you need several tools, call them all in the same step (in parallel), not one after another.',
    '- When recommending a hotel, also check the wallet balance and the travel policy (same step as searchHotels),',
    '  and say clearly whether the stay (price_per_night x nights) fits the balance and complies with the policy.',
    '  Cite the policy excerpt.',
    '- If no policy document has been uploaded, say so and suggest uploading one.',
    '- Never invent hotels, prices or balances. Be concise; use short markdown lists.',
    '- To book, tell the user to click "Generate Official Itinerary" and then "Confirm & Pay with Wallet".',
  ].join('\n');
}
