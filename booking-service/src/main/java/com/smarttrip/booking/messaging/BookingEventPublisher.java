package com.smarttrip.booking.messaging;

import com.smarttrip.booking.config.MessagingProperties;
import com.smarttrip.booking.event.BookingConfirmedEvent;
import org.springframework.stereotype.Component;

/**
 * Booking events -> Transactional Outbox. Called from inside the booking transaction: the event row is
 * committed atomically with the wallet debit and the booking insert (or rolled back with them).
 * Nothing touches RabbitMQ here; OutboxRelay publishes the row after commit, with confirms and retries.
 */
@Component
public class BookingEventPublisher {

    /** AMQP header eventType = &lt;Aggregate&gt;&lt;PastTenseVerb&gt; (CLAUDE.md messaging contract). */
    static final String BOOKING_CONFIRMED = "BookingConfirmed";

    private final OutboxWriter outbox;
    private final MessagingProperties props;

    public BookingEventPublisher(OutboxWriter outbox, MessagingProperties props) {
        this.outbox = outbox;
        this.props = props;
    }

    public void bookingConfirmed(BookingConfirmedEvent event) {
        outbox.append(event.eventId(), BOOKING_CONFIRMED, props.bookingConfirmedRoutingKey(),
                event.bookingRef().toString(), event);
    }
}
