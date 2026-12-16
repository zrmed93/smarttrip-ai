import { Module } from '@nestjs/common';
import { BookingConfirmedConsumer } from './booking-confirmed.consumer.js';
import { BriefingService } from './briefing.service.js';

@Module({
  providers: [BriefingService, BookingConfirmedConsumer],
  exports: [BookingConfirmedConsumer],
})
export class RabbitMqModule {}
