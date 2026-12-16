package com.smarttrip.booking.messaging;

import com.smarttrip.booking.config.MessagingProperties;
import com.smarttrip.booking.event.BookingConfirmedEvent;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * Publishes BookingConfirmedEvent to RabbitMQ only AFTER the booking transaction commits,
 * so consumers never see an event for a booking that was rolled back.
 */
@Component
public class BookingEventPublisher {

    private static final Logger log = LoggerFactory.getLogger(BookingEventPublisher.class);

    private final RabbitTemplate rabbitTemplate;
    private final MessagingProperties props;

    public BookingEventPublisher(RabbitTemplate rabbitTemplate, MessagingProperties props) {
        this.rabbitTemplate = rabbitTemplate;
        this.props = props;
    }

    @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
    public void onBookingConfirmed(BookingConfirmedEvent event) {
        String eventId = event.eventId().toString();
        try {
            rabbitTemplate.convertAndSend(props.exchange(), props.bookingConfirmedRoutingKey(), event, message -> {
                message.getMessageProperties().setMessageId(eventId);
                message.getMessageProperties().setDeliveryMode(MessageDeliveryMode.PERSISTENT);
                message.getMessageProperties().setHeader("eventType", "BookingConfirmed");
                message.getMessageProperties().getHeaders().remove("__TypeId__");
                return message;
            }, new CorrelationData(eventId));
            log.info("Published booking.confirmed eventId={} bookingRef={}", eventId, event.bookingRef());
        } catch (Exception ex) {
            // The booking is already committed; the briefing is a non-critical enrichment.
            log.error("Failed to publish booking.confirmed eventId={} bookingRef={}", eventId, event.bookingRef(), ex);
        }
    }
}
