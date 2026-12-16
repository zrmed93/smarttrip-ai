import { Module } from '@nestjs/common';
import { AmqpConnection } from './amqp-connection.service.js';
import { BookingConfirmedConsumer } from './booking-confirmed.consumer.js';
import { BookingEventsPublisher } from './booking-events.publisher.js';
import { BriefingService } from './briefing.service.js';
import { ProcessedEventsStore } from './processed-events.store.js';

@Module({
  providers: [AmqpConnection, BookingEventsPublisher, ProcessedEventsStore, BriefingService, BookingConfirmedConsumer],
  exports: [AmqpConnection],
})
export class RabbitMqModule {}
