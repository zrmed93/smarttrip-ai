package com.smarttrip.booking.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Binding;
import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.DirectExchange;
import org.springframework.amqp.core.ExchangeBuilder;
import org.springframework.amqp.core.Queue;
import org.springframework.amqp.core.QueueBuilder;
import org.springframework.amqp.core.TopicExchange;
import org.springframework.amqp.rabbit.connection.ConnectionFactory;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.amqp.support.converter.JacksonJsonMessageConverter;
import org.springframework.amqp.support.converter.MessageConverter;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import tools.jackson.databind.json.JsonMapper;

/**
 * RabbitMQ topology (declared by RabbitAdmin on first connection):
 *
 *   smarttrip.events (topic) --booking.confirmed--> smarttrip.booking.confirmed   (booking -> ai-service)
 *                            --booking.briefed---->  smarttrip.booking.briefed     (ai-service -> booking)
 *                                                    | x-queue-type           = quorum
 *                                                    | x-delivery-limit       = 10
 *                                                    | x-dead-letter-exchange = smarttrip.dlx
 *   smarttrip.dlx (direct)  --booking.confirmed.dead--> smarttrip.dlq             (x-queue-type = quorum)
 *                           --booking.briefed.dead---->  smarttrip.dlq
 *
 * Every queue is a quorum queue: its messages are replicated with Raft to a majority of the cluster nodes
 * before the publisher confirm, so a confirmed event survives the loss of a minority of nodes (k8s runs
 * three). On a single node (docker compose) they behave like durable queues with one replica.
 *
 * NOTE: ai-service declares all three queues too, with exactly the same arguments; any difference makes
 * RabbitMQ reject the declaration with PRECONDITION_FAILED. An existing classic queue of the same name
 * cannot be redeclared as quorum: delete it first (README, "Quorum queues").
 */
@Configuration
public class RabbitMqConfig {

    private static final Logger log = LoggerFactory.getLogger(RabbitMqConfig.class);

    @Bean
    TopicExchange eventsExchange(MessagingProperties p) {
        return ExchangeBuilder.topicExchange(p.exchange()).durable(true).build();
    }

    @Bean
    DirectExchange deadLetterExchange(MessagingProperties p) {
        return ExchangeBuilder.directExchange(p.deadLetterExchange()).durable(true).build();
    }

    @Bean
    Queue bookingConfirmedQueue(MessagingProperties p) {
        return QueueBuilder.durable(p.bookingConfirmedQueue())
                .quorum()
                .deliveryLimit(p.deliveryLimit())
                .deadLetterExchange(p.deadLetterExchange())
                .deadLetterRoutingKey(p.deadLetterRoutingKey())
                .build();
    }

    @Bean
    Queue bookingBriefedQueue(MessagingProperties p) {
        return QueueBuilder.durable(p.bookingBriefedQueue())
                .quorum()
                .deliveryLimit(p.deliveryLimit())
                .deadLetterExchange(p.deadLetterExchange())
                .deadLetterRoutingKey(p.bookingBriefedDeadLetterRoutingKey())
                .build();
    }

    @Bean
    Queue deadLetterQueue(MessagingProperties p) {
        // No delivery limit and no dead-letter exchange: the DLQ is the end of the line.
        return QueueBuilder.durable(p.deadLetterQueue()).quorum().build();
    }

    @Bean
    Binding bookingConfirmedBinding(Queue bookingConfirmedQueue, TopicExchange eventsExchange, MessagingProperties p) {
        return BindingBuilder.bind(bookingConfirmedQueue).to(eventsExchange).with(p.bookingConfirmedRoutingKey());
    }

    @Bean
    Binding bookingBriefedBinding(Queue bookingBriefedQueue, TopicExchange eventsExchange, MessagingProperties p) {
        return BindingBuilder.bind(bookingBriefedQueue).to(eventsExchange).with(p.bookingBriefedRoutingKey());
    }

    @Bean
    Binding bookingBriefedDeadLetterBinding(Queue deadLetterQueue, DirectExchange deadLetterExchange, MessagingProperties p) {
        return BindingBuilder.bind(deadLetterQueue).to(deadLetterExchange).with(p.bookingBriefedDeadLetterRoutingKey());
    }

    @Bean
    Binding deadLetterBinding(Queue deadLetterQueue, DirectExchange deadLetterExchange, MessagingProperties p) {
        return BindingBuilder.bind(deadLetterQueue).to(deadLetterExchange).with(p.deadLetterRoutingKey());
    }

    @Bean
    MessageConverter jsonMessageConverter(JsonMapper jsonMapper) {
        // Jackson 3 with Spring Boot's mapper: ISO-8601 dates, the same JSON as the zod schemas expect.
        // Outbound events do not go through it: OutboxRelay sends the JSON stored in outbox_events as-is.
        JacksonJsonMessageConverter converter = new JacksonJsonMessageConverter(jsonMapper);
        converter.setCreateMessageIds(false);
        return converter;
    }

    @Bean
    RabbitTemplate rabbitTemplate(ConnectionFactory connectionFactory, MessageConverter jsonMessageConverter) {
        RabbitTemplate template = new RabbitTemplate(connectionFactory);
        template.setMessageConverter(jsonMessageConverter);
        template.setMandatory(true);
        template.setConfirmCallback((correlation, ack, cause) -> {
            String id = correlation != null ? correlation.getId() : "?";
            if (ack) {
                log.debug("Broker confirmed event {}", id);
            } else {
                log.error("Broker NACKed event {}: {}", id, cause);
            }
        });
        template.setReturnsCallback(returned -> log.error(
                "Event unroutable (exchange={}, key={}): {} {}", returned.getExchange(), returned.getRoutingKey(),
                returned.getReplyCode(), returned.getReplyText()));
        return template;
    }
}
