import { Body, Controller, HttpCode, HttpStatus, Inject, Logger, Post, Res } from '@nestjs/common';
import { pipeUIMessageStreamToResponse } from 'ai';
import type { Response } from 'express';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { LLM_PROVIDER, type LLMProviderStrategy } from '../llm/llm-provider.strategy.js';
import { ChatService, chatRequestSchema, type ChatRequest } from './chat.service.js';
import { itineraryRequestSchema, type Itinerary, type ItineraryRequest } from './itinerary.schema.js';
import { ItineraryService } from './itinerary.service.js';

@Controller()
export class AiController {
  private readonly logger = new Logger(AiController.name);

  constructor(
    private readonly chat: ChatService,
    private readonly itinerary: ItineraryService,
    @Inject(LLM_PROVIDER) private readonly llm: LLMProviderStrategy,
  ) {}

  /**
   * POST /api/ai/chat
   * Streams a Vercel AI SDK UI message stream (SSE, header x-vercel-ai-ui-message-stream: v1),
   * consumable by @ai-sdk/angular Chat / DefaultChatTransport.
   */
  @Post('chat')
  async streamChat(
    @Body(new ZodValidationPipe(chatRequestSchema)) body: ChatRequest,
    @Res() res: Response,
  ): Promise<void> {
    const stream = await this.chat.streamChat(body);
    pipeUIMessageStreamToResponse({
      response: res,
      stream,
      headers: { 'X-Accel-Buffering': 'no', 'X-LLM-Provider': this.llm.name },
    });
    res.on('error', (err) => this.logger.error(`Chat stream error: ${err.message}`));
  }

  /** POST /api/ai/itinerary: typed JSON itinerary, validated against the strict Zod contract. */
  @Post('itinerary')
  @HttpCode(HttpStatus.OK)
  generateItinerary(
    @Body(new ZodValidationPipe(itineraryRequestSchema)) body: ItineraryRequest,
  ): Promise<Itinerary> {
    return this.itinerary.generate(body);
  }
}
