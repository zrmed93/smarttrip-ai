import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AMQP_REQUEST_ID_HEADER } from '../common/request-context.js';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { MetricsService } from '../metrics/metrics.service.js';
import { AmqpConnection } from './amqp-connection.service.js';

/**
 * Contract of BookingBriefedEvent (booking-service event/BookingBriefedEvent.java):
 * exchange smarttrip.events, routing key booking.briefed, queue smarttrip.booking.briefed.
 * The Java record and this schema are the two halves of one contract: change both together.
 */
export const bookingBriefedEventSchema = z.object({
  eventId: z.uuid(),
  bookingRef: z.uuid(),
  briefing: z.string().min(1),
  /** eventId of the BookingConfirmedEvent that caused this one (tracing). */
  sourceEventId: z.uuid().nullish(),
});
export type BookingBriefedEvent = z.infer<typeof bookingBriefedEventSchema>;

/** Publishes ai-service's integration events (with publisher confirms, persistent, mandatory). */
@Injectable()
export class BookingEventsPublisher {
  private readonly logger = new Logger(BookingEventsPublisher.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly amqp: AmqpConnection,
    private readonly metrics: MetricsService,
  ) {
    // The producer declares the consumer's queue too (same arguments as booking-service), so an
    // event published before booking-service has ever started is queued instead of returned.
    this.amqp.register((channel) => this.amqp.assertEventQueue(channel, this.config.rabbitmq.bookingBriefed));
  }

  async publishBookingBriefed(
    data: { bookingRef: string; briefing: string; sourceEventId?: string | null },
    requestId?: string,
  ): Promise<BookingBriefedEvent> {
    const event = bookingBriefedEventSchema.parse({ eventId: randomUUID(), ...data });
    await this.amqp.publish(this.config.rabbitmq.bookingBriefed.routingKey, event, {
      messageId: event.eventId,
      eventType: 'BookingBriefed',
      headers: requestId ? { [AMQP_REQUEST_ID_HEADER]: requestId } : undefined,
    });
    this.metrics.observeEventPublished(this.config.rabbitmq.bookingBriefed.routingKey);
    this.logger.log(
      `Published ${this.config.rabbitmq.bookingBriefed.routingKey} eventId=${event.eventId} bookingRef=${event.bookingRef} sourceEventId=${event.sourceEventId ?? '-'}`,
    );
    return event;
  }
}
