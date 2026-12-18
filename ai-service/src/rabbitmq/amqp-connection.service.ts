import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SpanKind } from '@opentelemetry/api';
import amqp, { type Channel, type ChannelModel, type ConfirmChannel } from 'amqplib';
import { APP_CONFIG, type AppConfig, type EventRoute } from '../config/app-config.js';
import { backoffDelay, sleep } from '../common/retry.js';
import { injectTraceHeaders, withSpan } from '../tracing/spans.js';

/** Runs on every (re)connection, e.g. to declare a queue and start consuming. */
export type ChannelSetup = (channel: Channel) => Promise<void>;

export interface PublishOptions {
  /** Becomes the AMQP message-id (the consumer's idempotency key). */
  messageId: string;
  /** AMQP header eventType, e.g. BookingBriefed. */
  eventType: string;
  /** Extra headers, e.g. x-request-id for correlation. */
  headers?: Record<string, string>;
}

/**
 * One RabbitMQ connection for the whole service, with:
 *  - background connect with exponential backoff, so the HTTP API starts while RabbitMQ is down
 *  - auto-reconnect, replaying every registered ChannelSetup (consumers) on the new connection
 *  - a confirm channel for publishing: publish() resolves only after the broker has the message
 *    (publisher confirms) and uses mandatory=true so unroutable events fail loudly.
 */
@Injectable()
export class AmqpConnection implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AmqpConnection.name);
  private readonly setups: ChannelSetup[] = [];
  private connection: ChannelModel | null = null;
  private confirmChannel: ConfirmChannel | null = null;
  private shuttingDown = false;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  get isConnected(): boolean {
    return this.confirmChannel !== null;
  }

  /** Register from a constructor: every setup must be known before the first connection. */
  register(setup: ChannelSetup): void {
    this.setups.push(setup);
  }

  onModuleInit(): void {
    // Not awaited: a broker outage must not block the HTTP API from starting.
    setImmediate(() => void this.connectWithBackoff());
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    await this.connection?.close().catch(() => undefined);
  }

  /**
   * Publishes inside a PRODUCER span "publish <routingKey>" and writes its W3C traceparent into the
   * message headers, so the consumer's span continues this trace. The span ends with the publisher
   * confirm (ERROR on nack / timeout) and carries ids only, never the payload.
   */
  async publish(routingKey: string, payload: unknown, options: PublishOptions): Promise<void> {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const attributes = {
      'messaging.system': 'rabbitmq',
      'messaging.operation.type': 'send',
      'messaging.operation.name': 'publish',
      'messaging.destination.name': this.config.rabbitmq.exchange,
      'messaging.rabbitmq.destination.routing_key': routingKey,
      'messaging.message.id': options.messageId,
      'messaging.message.body.size': body.length,
    };
    await withSpan(`publish ${routingKey}`, { kind: SpanKind.PRODUCER, attributes }, () => {
      const channel = this.confirmChannel;
      if (!channel) throw new Error('RabbitMQ is not connected');
      // Trace headers last: a caller cannot override them.
      const headers = injectTraceHeaders({ eventType: options.eventType, ...options.headers });
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Publisher confirm timeout after ${this.config.rabbitmq.publishTimeoutMs}ms`)),
          this.config.rabbitmq.publishTimeoutMs,
        );
        channel.publish(
          this.config.rabbitmq.exchange,
          routingKey,
          body,
          {
            persistent: true,
            mandatory: true,
            contentType: 'application/json',
            contentEncoding: 'utf-8',
            messageId: options.messageId,
            timestamp: Math.floor(Date.now() / 1000),
            appId: 'ai-service',
            headers,
          },
          (err) => {
            clearTimeout(timer);
            if (err) reject(err instanceof Error ? err : new Error(`Broker NACKed message ${options.messageId}`));
            else resolve();
          },
        );
      });
    });
  }

  /**
   * Declare the shared exchanges, the DLQ and one event queue with the SAME arguments as booking-service
   * (RabbitMqConfig). All queues are quorum queues, replicated across the cluster nodes.
   */
  async assertEventQueue(channel: Channel, route: EventRoute): Promise<void> {
    const mq = this.config.rabbitmq;
    await channel.assertExchange(mq.exchange, 'topic', { durable: true });
    await channel.assertExchange(mq.deadLetterExchange, 'direct', { durable: true });
    await channel.assertQueue(mq.deadLetterQueue, { durable: true, arguments: { 'x-queue-type': 'quorum' } });
    await channel.bindQueue(mq.deadLetterQueue, mq.deadLetterExchange, route.deadLetterRoutingKey);
    await channel.assertQueue(route.queue, {
      durable: true,
      arguments: { 'x-queue-type': 'quorum', 'x-delivery-limit': mq.deliveryLimit },
      deadLetterExchange: mq.deadLetterExchange,
      deadLetterRoutingKey: route.deadLetterRoutingKey,
    });
    await channel.bindQueue(route.queue, mq.exchange, route.routingKey);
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
    const connection = await amqp.connect(this.config.rabbitmq.url, {
      clientProperties: { connection_name: 'smarttrip-ai-service' },
    });
    connection.on('error', (err) => this.logger.error(`RabbitMQ connection error: ${err.message}`));
    connection.on('close', () => {
      this.connection = null;
      this.confirmChannel = null;
      if (!this.shuttingDown) {
        this.logger.warn('RabbitMQ connection closed; reconnecting');
        void this.connectWithBackoff();
      }
    });

    try {
      const confirmChannel = await connection.createConfirmChannel();
      confirmChannel.on('error', (err) => this.logger.error(`RabbitMQ publish channel error: ${err.message}`));
      confirmChannel.on('return', (msg) =>
        this.logger.error(
          `Unroutable event returned by broker (routingKey=${msg.fields.routingKey}, messageId=${msg.properties.messageId})`,
        ),
      );

      for (const setup of this.setups) {
        const channel = await connection.createChannel();
        channel.on('error', (err) => this.logger.error(`RabbitMQ channel error: ${err.message}`));
        await setup(channel);
      }

      this.connection = connection;
      this.confirmChannel = confirmChannel;
      this.logger.log(`Connected to RabbitMQ (${this.setups.length} consumer(s), publisher confirms on)`);
    } catch (error) {
      await connection.close().catch(() => undefined);
      throw error;
    }
  }
}
