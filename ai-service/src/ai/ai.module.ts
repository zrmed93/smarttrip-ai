import { Module } from '@nestjs/common';
import { BookingClientModule } from '../booking-client/booking-client.module.js';
import { DocumentsModule } from '../documents/documents.module.js';
import { AiController } from './ai.controller.js';
import { ChatService } from './chat.service.js';
import { ItineraryService } from './itinerary.service.js';

@Module({
  imports: [DocumentsModule, BookingClientModule],
  controllers: [AiController],
  providers: [ChatService, ItineraryService],
})
export class AiModule {}
