import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Channel, ConsumeMessage } from 'amqplib';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { AmqpConnection } from './amqp-connection.service.js';
import { BriefingService, bookingConfirmedEventSchema } from './briefing.service.js';

/**
 * Event-driven choreography: consumes booking.confirmed from smarttrip.booking.confirmed.
 *
 *   smarttrip.events (topic) --booking.confirmed--> smarttrip.booking.confirmed
 *                                                    | x-dead-letter-exchange    = smarttrip.dlx
 *                                                    | x-dead-letter-routing-key = booking.confirmed.dead
 *   smarttrip.dlx (direct) --booking.confirmed.dead--> smarttrip.dlq
 *
 * Manual acks: success/duplicate -> ack; malformed message or processing failure after in-process
 * retries -> nack(requeue=false), which RabbitMQ dead-letters to smarttrip.dlq. Never requeue=true.
 * Connection, backoff and reconnects are handled by AmqpConnection.
 */
@Injectable()
export class BookingConfirmedConsumer {
  private readonly logger = new Logger(BookingConfirmedConsumer.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly briefing: BriefingService,
    amqp: AmqpConnection,
  ) {
    amqp.register(async (channel) => {
      const route = this.config.rabbitmq.bookingConfirmed;
      await amqp.assertEventQueue(channel, route);
      await channel.prefetch(this.config.rabbitmq.prefetch);
      await channel.consume(route.queue, (msg) => void this.onMessage(channel, msg), { noAck: false });
      this.logger.log(`Consuming ${route.queue} (DLQ: ${this.config.rabbitmq.deadLetterQueue}, prefetch ${this.config.rabbitmq.prefetch})`);
    });
  }

  async onMessage(channel: Pick<Channel, 'ack' | 'nack'>, msg: ConsumeMessage | null): Promise<void> {
    if (!msg) {
      this.logger.warn('Consumer cancelled by broker');
      return;
    }
    const messageId = msg.properties.messageId ?? '?';
    const rawRequestId = msg.properties.headers?.['x-request-id'];
    const requestId = typeof rawRequestId === 'string' ? rawRequestId : undefined;

    let payload: unknown;
    try {
      payload = JSON.parse(msg.content.toString('utf8'));
    } catch {
      this.logger.error(`Malformed JSON (messageId=${messageId}); dead-lettering`);
      channel.nack(msg, false, false);
      return;
    }

    const parsed = bookingConfirmedEventSchema.safeParse(payload);
    if (!parsed.success) {
      this.logger.error(`Invalid BookingConfirmedEvent (messageId=${messageId}): ${parsed.error.message}; dead-lettering`);
      channel.nack(msg, false, false);
      return;
    }

    const event = parsed.data;
    const started = Date.now();
    try {
      const outcome = await this.briefing.process(event, requestId);
      channel.ack(msg);
      this.logger.log(
        `booking.confirmed eventId=${event.eventId} bookingRef=${event.bookingRef}: ${outcome} in ${Date.now() - started}ms`,
      );
    } catch (error) {
      this.logger.error(
        `booking.confirmed eventId=${event.eventId} bookingRef=${event.bookingRef}: processing failed ` +
          `(${error instanceof Error ? error.message : error}); dead-lettering to ${this.config.rabbitmq.deadLetterQueue}`,
      );
      try {
        channel.nack(msg, false, false);
      } catch (nackError) {
        // Channel already closed: the broker will redeliver the unacked message after reconnect.
        this.logger.warn(`nack failed: ${nackError instanceof Error ? nackError.message : nackError}`);
      }
    }
  }
}
