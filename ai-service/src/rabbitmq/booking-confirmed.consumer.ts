import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import amqp, { type Channel, type ChannelModel, type ConsumeMessage } from 'amqplib';
import { APP_CONFIG, type AppConfig } from '../config/app-config.js';
import { backoffDelay, sleep } from '../common/retry.js';
import { BookingNotFoundError, BriefingService, bookingConfirmedEventSchema } from './briefing.service.js';

/**
 * Event-driven choreography: consumes booking.confirmed from smarttrip.booking.confirmed.
 *
 *   smarttrip.events (topic) --booking.confirmed--> smarttrip.booking.confirmed
 *                                                    | x-dead-letter-exchange    = smarttrip.dlx
 *                                                    | x-dead-letter-routing-key = booking.confirmed.dead
 *   smarttrip.dlx (direct) --booking.confirmed.dead--> smarttrip.dlq
 *
 * Manual acks: success/duplicate -> ack; malformed message or processing failure after in-process
 * retries -> nack(requeue=false), which RabbitMQ dead-letters to smarttrip.dlq.
 * The connection is established in the background with exponential backoff so the HTTP API
 * starts even while RabbitMQ is still booting, and it reconnects automatically if it drops.
 */
@Injectable()
export class BookingConfirmedConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(BookingConfirmedConsumer.name);
  private connection: ChannelModel | null = null;
  private channel: Channel | null = null;
  private shuttingDown = false;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly briefing: BriefingService,
  ) {}

  get isConnected(): boolean {
    return this.channel !== null;
  }

  onModuleInit(): void {
    void this.connectWithBackoff();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    await this.channel?.close().catch(() => undefined);
    await this.connection?.close().catch(() => undefined);
  }

  private async connectWithBackoff(): Promise<void> {
    for (let attempt = 1; !this.shuttingDown; attempt++) {
      try {
        await this.connect();
        return;
      } catch (error) {
        const delay = backoffDelay(Math.min(attempt, 6), 1000, 30_000);
        this.logger.warn(
          `RabbitMQ connection attempt ${attempt} failed (${error instanceof Error ? error.message : error}); retrying in ${delay}ms`,
        );
        await sleep(delay);
      }
    }
  }

  private async connect(): Promise<void> {
    const mq = this.config.rabbitmq;
    const connection = await amqp.connect(mq.url, { clientProperties: { connection_name: 'smarttrip-ai-service' } });
    connection.on('error', (err) => this.logger.error(`RabbitMQ connection error: ${err.message}`));
    connection.on('close', () => {
      this.connection = null;
      this.channel = null;
      if (!this.shuttingDown) {
        this.logger.warn('RabbitMQ connection closed; reconnecting');
        void this.connectWithBackoff();
      }
    });

    try {
      const channel = await connection.createChannel();
      channel.on('error', (err) => this.logger.error(`RabbitMQ channel error: ${err.message}`));

      // Same topology and queue arguments as booking-service RabbitMqConfig (declarations are idempotent).
      await channel.assertExchange(mq.exchange, 'topic', { durable: true });
      await channel.assertExchange(mq.deadLetterExchange, 'direct', { durable: true });
      await channel.assertQueue(mq.deadLetterQueue, { durable: true });
      await channel.bindQueue(mq.deadLetterQueue, mq.deadLetterExchange, mq.deadLetterRoutingKey);
      await channel.assertQueue(mq.queue, {
        durable: true,
        deadLetterExchange: mq.deadLetterExchange,
        deadLetterRoutingKey: mq.deadLetterRoutingKey,
      });
      await channel.bindQueue(mq.queue, mq.exchange, mq.routingKey);
      await channel.prefetch(mq.prefetch);
      await channel.consume(mq.queue, (msg) => void this.onMessage(channel, msg), { noAck: false });

      this.connection = connection;
      this.channel = channel;
      this.logger.log(`Consuming ${mq.queue} (DLQ: ${mq.deadLetterQueue}, prefetch ${mq.prefetch})`);
    } catch (error) {
      await connection.close().catch(() => undefined);
      throw error;
    }
  }

  private async onMessage(channel: Channel, msg: ConsumeMessage | null): Promise<void> {
    if (!msg) {
      this.logger.warn('Consumer cancelled by broker');
      return;
    }
    const messageId = msg.properties.messageId ?? '?';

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
      const outcome = await this.briefing.process(event);
      channel.ack(msg);
      this.logger.log(
        `booking.confirmed eventId=${event.eventId} bookingRef=${event.bookingRef}: ${outcome} in ${Date.now() - started}ms`,
      );
    } catch (error) {
      const reason = error instanceof BookingNotFoundError ? 'booking not found' : 'processing failed';
      this.logger.error(
        `booking.confirmed eventId=${event.eventId} bookingRef=${event.bookingRef}: ${reason} ` +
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
