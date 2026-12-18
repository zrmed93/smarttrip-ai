package com.smarttrip.booking.messaging;

import com.rabbitmq.client.Channel;
import com.smarttrip.booking.event.BookingBriefedEvent;
import com.smarttrip.booking.exception.ResourceNotFoundException;
import com.smarttrip.booking.observability.RequestId;
import com.smarttrip.booking.observability.TestTracing;
import com.smarttrip.booking.service.BookingBriefingService.Outcome;
import com.smarttrip.booking.service.BookingBriefingService;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import io.micrometer.tracing.Span;
import io.micrometer.tracing.Tracer;
import io.opentelemetry.api.trace.StatusCode;
import io.opentelemetry.sdk.trace.data.SpanData;
import jakarta.validation.Validation;
import jakarta.validation.Validator;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.MDC;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.dao.QueryTimeoutException;
import tools.jackson.databind.json.JsonMapper;

import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class BookingBriefedListenerTest {

    private static final long TAG = 7L;
    private static final jakarta.validation.ValidatorFactory VALIDATORS = Validation.buildDefaultValidatorFactory();

    @Mock private BookingBriefingService briefingService;
    @Mock private Channel channel;

    private BookingBriefedListener listener;
    private SimpleMeterRegistry meterRegistry;

    @BeforeEach
    void setUp() {
        Validator validator = VALIDATORS.getValidator();
        meterRegistry = new SimpleMeterRegistry();
        listener = new BookingBriefedListener(briefingService, JsonMapper.builder().build(), validator, meterRegistry, Tracer.NOOP, 1);
    }

    @AfterAll
    static void closeValidators() {
        VALIDATORS.close();
    }

    @Test
    void storesBriefingAndAcks() throws Exception {
        UUID ref = UUID.randomUUID();
        when(briefingService.applyBriefing(any())).thenReturn(Outcome.UPDATED);

        listener.onMessage(message(validJson(ref)), channel);

        verify(briefingService).applyBriefing(new BookingBriefedEvent(
                UUID.fromString("11111111-1111-4111-8111-111111111111"), ref, "### Packing list\n- Sunscreen", null));
        verify(channel).basicAck(TAG, false);
        verify(channel, never()).basicReject(anyLong(), anyBoolean());
    }

    @Test
    void duplicateDeliveryIsAckedWithoutError() throws Exception {
        when(briefingService.applyBriefing(any())).thenReturn(Outcome.ALREADY_BRIEFED);

        listener.onMessage(message(validJson(UUID.randomUUID())), channel);

        verify(channel).basicAck(TAG, false);
    }

    @Test
    void malformedJsonIsDeadLettered() throws Exception {
        listener.onMessage(message("{not json"), channel);

        verifyNoInteractions(briefingService);
        verify(channel).basicReject(TAG, false);
    }

    @Test
    void schemaInvalidPayloadIsDeadLettered() throws Exception {
        // bookingRef missing, briefing blank
        listener.onMessage(message("{\"eventId\":\"11111111-1111-4111-8111-111111111111\",\"briefing\":\" \"}"), channel);

        verifyNoInteractions(briefingService);
        verify(channel).basicReject(TAG, false);
    }

    @Test
    void unknownBookingIsDeadLetteredWithoutRetry() throws Exception {
        when(briefingService.applyBriefing(any())).thenThrow(new ResourceNotFoundException("Booking", "x"));

        listener.onMessage(message(validJson(UUID.randomUUID())), channel);

        verify(briefingService, times(1)).applyBriefing(any());
        verify(channel).basicReject(TAG, false);
    }

    @Test
    void transientFailureIsRetriedThreeTimesThenDeadLettered() throws Exception {
        when(briefingService.applyBriefing(any())).thenThrow(new QueryTimeoutException("db slow"));

        listener.onMessage(message(validJson(UUID.randomUUID())), channel);

        verify(briefingService, times(BookingBriefedListener.MAX_ATTEMPTS)).applyBriefing(any());
        verify(channel).basicReject(TAG, false);
        verify(channel, never()).basicAck(anyLong(), anyBoolean());
    }

    @Test
    void transientFailureThatRecoversIsAcked() throws Exception {
        when(briefingService.applyBriefing(any()))
                .thenThrow(new QueryTimeoutException("db slow"))
                .thenReturn(Outcome.UPDATED);

        listener.onMessage(message(validJson(UUID.randomUUID())), channel);

        verify(briefingService, times(2)).applyBriefing(any());
        verify(channel).basicAck(TAG, false);
    }

    @Test
    void countsEachOutcomeInEventsConsumed() throws Exception {
        when(briefingService.applyBriefing(any()))
                .thenReturn(Outcome.UPDATED)
                .thenReturn(Outcome.ALREADY_BRIEFED)
                .thenThrow(new ResourceNotFoundException("Booking", "x"));

        listener.onMessage(message(validJson(UUID.randomUUID())), channel);
        listener.onMessage(message(validJson(UUID.randomUUID())), channel);
        listener.onMessage(message(validJson(UUID.randomUUID())), channel);
        listener.onMessage(message("{not json"), channel);

        assertThat(consumed("processed")).isEqualTo(1.0);
        assertThat(consumed("duplicate")).isEqualTo(1.0);
        assertThat(consumed("failed")).isEqualTo(1.0);
        assertThat(consumed("malformed")).isEqualTo(1.0);
    }

    @Test
    void processesInsideTheMessageRequestIdAndClearsItAfterwards() throws Exception {
        AtomicReference<String> seen = new AtomicReference<>();
        when(briefingService.applyBriefing(any())).thenAnswer(inv -> {
            seen.set(MDC.get(RequestId.MDC_KEY));
            return Outcome.UPDATED;
        });
        Message message = message(validJson(UUID.randomUUID()));
        message.getMessageProperties().setHeader(RequestId.AMQP_HEADER, "req-briefed-1");

        listener.onMessage(message, channel);

        assertThat(seen.get()).isEqualTo("req-briefed-1");
        assertThat(MDC.get(RequestId.MDC_KEY)).isNull();
    }

    @Test
    void unsafeRequestIdIsNotPutInTheLogContext() throws Exception {
        AtomicReference<String> seen = new AtomicReference<>("unset");
        when(briefingService.applyBriefing(any())).thenAnswer(inv -> {
            seen.set(MDC.get(RequestId.MDC_KEY));
            return Outcome.UPDATED;
        });
        Message message = message(validJson(UUID.randomUUID()));
        message.getMessageProperties().setHeader(RequestId.AMQP_HEADER, "x\nFORGED LOG LINE");

        listener.onMessage(message, channel);

        assertThat(seen.get()).isNull();
        verify(channel).basicAck(TAG, false);
    }

    @Test
    void tagsTheConsumerSpanWithIdsAndOutcomeButNotTheBriefing() throws Exception {
        TestTracing tracing = new TestTracing();
        BookingBriefedListener traced = new BookingBriefedListener(briefingService, JsonMapper.builder().build(),
                VALIDATORS.getValidator(), meterRegistry, tracing.tracer, 1);
        when(briefingService.applyBriefing(any())).thenReturn(Outcome.UPDATED);
        UUID ref = UUID.randomUUID();
        Message message = message(validJson(ref));
        message.getMessageProperties().setHeader(RequestId.AMQP_HEADER, "req-span-1");

        SpanData span = consumeInSpan(tracing, traced, message);

        String attributes = span.getAttributes().asMap().toString();
        assertThat(attributes).contains("smarttrip.outcome=processed", "smarttrip.booking_ref=" + ref,
                "smarttrip.event_id=11111111-1111-4111-8111-111111111111", "smarttrip.request_id=req-span-1");
        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.UNSET);
        assertThat(TestTracing.allText(java.util.List.of(span))).doesNotContain("Sunscreen", "Packing");
    }

    @Test
    void deadLetteredMessagesMarkTheConsumerSpanFailed() throws Exception {
        TestTracing tracing = new TestTracing();
        BookingBriefedListener traced = new BookingBriefedListener(briefingService, JsonMapper.builder().build(),
                VALIDATORS.getValidator(), meterRegistry, tracing.tracer, 1);

        SpanData span = consumeInSpan(tracing, traced, message("{\"briefing\":\"Ahmed's private note"));

        assertThat(span.getStatus().getStatusCode()).isEqualTo(StatusCode.ERROR);
        assertThat(span.getAttributes().asMap().toString()).contains("smarttrip.outcome=malformed", "error.type=MalformedJson");
        assertThat(TestTracing.allText(java.util.List.of(span))).doesNotContain("Ahmed");
    }

    /** Runs the listener inside a CONSUMER span, as the listener container's observation does. */
    private static SpanData consumeInSpan(TestTracing tracing, BookingBriefedListener listener, Message message) throws Exception {
        Span span = tracing.tracer.spanBuilder().name("smarttrip.booking.briefed receive").kind(Span.Kind.CONSUMER).start();
        try (Tracer.SpanInScope ignored = tracing.tracer.withSpan(span)) {
            listener.onMessage(message, mockChannel());
        } finally {
            span.end();
        }
        return tracing.named("smarttrip.booking.briefed receive");
    }

    private static Channel mockChannel() {
        return org.mockito.Mockito.mock(Channel.class);
    }

    private double consumed(String outcome) {
        var counter = meterRegistry.find("smarttrip.events.consumed")
                .tags("event", "booking.briefed", "outcome", outcome).counter();
        return counter == null ? 0 : counter.count();
    }

    private static String validJson(UUID bookingRef) {
        return """
                {"eventId":"11111111-1111-4111-8111-111111111111","bookingRef":"%s",
                 "briefing":"### Packing list\\n- Sunscreen"}""".formatted(bookingRef);
    }

    private static Message message(String body) {
        MessageProperties props = new MessageProperties();
        props.setDeliveryTag(TAG);
        props.setMessageId("11111111-1111-4111-8111-111111111111");
        return new Message(body.getBytes(StandardCharsets.UTF_8), props);
    }
}
