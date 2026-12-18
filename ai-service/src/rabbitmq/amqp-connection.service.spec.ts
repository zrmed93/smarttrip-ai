import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Channel } from 'amqplib';
import { loadConfig } from '../config/app-config.js';
import { AmqpConnection } from './amqp-connection.service.js';

/** Records assertQueue calls the way amqplib encodes them (inherited `arguments` keys included). */
function recordingChannel() {
  const queues = new Map<string, { durable: boolean; args: Record<string, unknown> }>();
  const channel = {
    assertExchange: async () => ({}),
    bindQueue: async () => ({}),
    assertQueue: async (name: string, options: Record<string, unknown> & { arguments?: Record<string, unknown> }) => {
      const args: Record<string, unknown> = { ...(options.arguments ?? {}) };
      if (options.deadLetterExchange) args['x-dead-letter-exchange'] = options.deadLetterExchange;
      if (options.deadLetterRoutingKey) args['x-dead-letter-routing-key'] = options.deadLetterRoutingKey;
      queues.set(name, { durable: options.durable === true, args });
      return { queue: name, messageCount: 0, consumerCount: 0 };
    },
  };
  return { channel: channel as unknown as Channel, queues };
}

// The same arguments are asserted in booking-service RabbitMqConfigTest: RabbitMQ refuses a second
// declaration whose arguments differ (PRECONDITION_FAILED), so both halves must change together.
describe('AmqpConnection.assertEventQueue', () => {
  const config = loadConfig({});
  const connection = new AmqpConnection(config);

  for (const [name, route, deadKey] of [
    ['booking.confirmed', config.rabbitmq.bookingConfirmed, 'booking.confirmed.dead'],
    ['booking.briefed', config.rabbitmq.bookingBriefed, 'booking.briefed.dead'],
  ] as const) {
    it(`declares the ${name} queue as a durable quorum queue with a delivery limit and the DLX`, async () => {
      const { channel, queues } = recordingChannel();
      await connection.assertEventQueue(channel, route);

      assert.deepEqual(queues.get(route.queue), {
        durable: true,
        args: {
          'x-queue-type': 'quorum',
          'x-delivery-limit': 10,
          'x-dead-letter-exchange': 'smarttrip.dlx',
          'x-dead-letter-routing-key': deadKey,
        },
      });
    });
  }

  it('declares the DLQ as a quorum queue with no delivery limit and no dead-letter exchange', async () => {
    const { channel, queues } = recordingChannel();
    await connection.assertEventQueue(channel, config.rabbitmq.bookingConfirmed);

    assert.deepEqual(queues.get('smarttrip.dlq'), { durable: true, args: { 'x-queue-type': 'quorum' } });
  });
});
