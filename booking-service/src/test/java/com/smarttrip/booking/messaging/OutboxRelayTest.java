package com.smarttrip.booking.messaging;

import com.smarttrip.booking.observability.OutboxTracing;
import com.smarttrip.booking.config.MessagingProperties;
import com.smarttrip.booking.config.OutboxProperties;
import com.smarttrip.booking.entity.OutboxEvent;
import com.smarttrip.booking.repository.OutboxEventRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.amqp.AmqpConnectException;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.core.ReturnedMessage;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.net.ConnectException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** OutboxRelay against a mocked broker: what each publisher-confirm outcome does to the outbox row. */
class OutboxRelayTest {

    private static final MessagingProperties MESSAGING = new MessagingProperties("smarttrip.events",
            "smarttrip.booking.confirmed", "booking.confirmed", "smarttrip.dlx", "smarttrip.dlq",
            "booking.confirmed.dead", "smarttrip.booking.briefed", "booking.briefed", "booking.briefed.dead", 10);

    private static final OutboxProperties PROPS = new OutboxProperties(10, Duration.ofSeconds(1),
            Duration.ofMillis(200), Duration.ofSeconds(2), Duration.ofSeconds(30), Duration.ofDays(7), Duration.ofHours(1));

    private OutboxEventRepository repository;
    private RabbitTemplate rabbit;
    private OutboxRelay relay;
    private SimpleMeterRegistry meterRegistry;

    @BeforeEach
    void setUp() {
        repository = mock(OutboxEventRepository.class);
        rabbit = mock(RabbitTemplate.class);
        meterRegistry = new SimpleMeterRegistry();
        relay = new OutboxRelay(repository, rabbit, MESSAGING, PROPS, JsonMapper.builder().build(), meterRegistry, OutboxTracing.noop());
    }

    @Test
    void ackedMessageIsMarkedPublishedWithTheContractHeaders() {
        OutboxEvent row = pendingRow("{\"x-request-id\":\"req-7\"}");
        when(repository.lockNextBatch(any(), eq(10))).thenReturn(List.of(row));
        brokerAnswers(cd -> cd.getFuture().complete(new CorrelationData.Confirm(true, null)));

        assertThat(relay.relayBatch()).isEqualTo(1);

        assertThat(row.isPublished()).isTrue();
        assertThat(row.getPublishedAt()).isCloseTo(Instant.now(), within(5, ChronoUnit.SECONDS));
        assertThat(row.getAttempts()).isZero();
        assertThat(row.getLastError()).isNull();

        ArgumentCaptor<Message> sent = ArgumentCaptor.forClass(Message.class);
        ArgumentCaptor<CorrelationData> correlation = ArgumentCaptor.forClass(CorrelationData.class);
        verify(rabbit).send(eq("smarttrip.events"), eq("booking.confirmed"), sent.capture(), correlation.capture());
        assertThat(correlation.getValue().getId()).isEqualTo(row.getEventId().toString());

        MessageProperties props = sent.getValue().getMessageProperties();
        assertThat(props.getMessageId()).isEqualTo(row.getEventId().toString());
        assertThat(props.getDeliveryMode()).isEqualTo(MessageDeliveryMode.PERSISTENT);
        assertThat(props.getContentType()).isEqualTo(MessageProperties.CONTENT_TYPE_JSON);
        assertThat(props.getHeaders())
                .containsEntry("eventType", "BookingConfirmed")
                .containsEntry("x-request-id", "req-7")
                .doesNotContainKey("__TypeId__");
        assertThat(new String(sent.getValue().getBody(), StandardCharsets.UTF_8)).isEqualTo(row.getPayload());
        assertThat(meterRegistry.get("smarttrip.outbox.published").counter().count()).isEqualTo(1.0);
        assertThat(meterRegistry.get("smarttrip.outbox.publish.failures").counter().count()).isZero();
    }

    @Test
    void nackedMessageStaysPendingAndIsRetriedLater() {
        OutboxEvent row = pendingRow("{}");
        when(repository.lockNextBatch(any(), anyInt())).thenReturn(List.of(row));
        brokerAnswers(cd -> cd.getFuture().complete(new CorrelationData.Confirm(false, "queue full")));

        assertThat(relay.relayBatch()).isZero();

        assertFailedOnce(row, "nack: queue full");
        assertThat(meterRegistry.get("smarttrip.outbox.publish.failures").counter().count()).isEqualTo(1.0);
        assertThat(meterRegistry.get("smarttrip.outbox.published").counter().count()).isZero();
    }

    @Test
    void missingConfirmTimesOutAndCountsAsAFailedAttempt() {
        OutboxEvent row = pendingRow("{}");
        when(repository.lockNextBatch(any(), anyInt())).thenReturn(List.of(row));
        brokerAnswers(cd -> { /* the confirm never arrives */ });

        long start = System.nanoTime();
        assertThat(relay.relayBatch()).isZero();

        assertThat(Duration.ofNanos(System.nanoTime() - start)).isGreaterThanOrEqualTo(Duration.ofMillis(150));
        assertFailedOnce(row, "no publisher confirm within PT0.2S");
    }

    @Test
    void unroutableMessageIsNotMarkedPublishedEvenThoughTheBrokerAcksIt() {
        OutboxEvent row = pendingRow("{}");
        when(repository.lockNextBatch(any(), anyInt())).thenReturn(List.of(row));
        // mandatory=true: basic.return (NO_ROUTE) arrives before the basic.ack.
        brokerAnswers(cd -> {
            cd.setReturned(new ReturnedMessage(new Message(new byte[0]), 312, "NO_ROUTE", "smarttrip.events", "booking.confirmed"));
            cd.getFuture().complete(new CorrelationData.Confirm(true, null));
        });

        assertThat(relay.relayBatch()).isZero();

        assertFailedOnce(row, "unroutable: 312 NO_ROUTE (exchange=smarttrip.events, routingKey=booking.confirmed)");
    }

    @Test
    void unreachableBrokerFailsTheWholeBatchWithoutTryingEachRow() {
        OutboxEvent first = pendingRow("{}");
        OutboxEvent second = pendingRow("{}");
        when(repository.lockNextBatch(any(), anyInt())).thenReturn(List.of(first, second));
        doThrow(new AmqpConnectException(new ConnectException("Connection refused")))
                .when(rabbit).send(anyString(), anyString(), any(Message.class), any(CorrelationData.class));

        assertThat(relay.relayBatch()).isZero();

        verify(rabbit, times(1)).send(anyString(), anyString(), any(Message.class), any(CorrelationData.class));
        assertFailedOnce(first, "broker unreachable: ConnectException: Connection refused");
        assertFailedOnce(second, "broker unreachable: ConnectException: Connection refused");
    }

    @Test
    void oneFailedRowDoesNotStopTheOthersInTheBatch() {
        OutboxEvent nacked = pendingRow("{}");
        OutboxEvent acked = pendingRow("{}");
        when(repository.lockNextBatch(any(), anyInt())).thenReturn(List.of(nacked, acked));
        brokerAnswers(cd -> cd.getFuture().complete(new CorrelationData.Confirm(
                !cd.getId().equals(nacked.getEventId().toString()), "nope")));

        assertThat(relay.relayBatch()).isEqualTo(1);

        assertThat(nacked.isPublished()).isFalse();
        assertThat(acked.isPublished()).isTrue();
    }

    @Test
    void retryDelayDoublesPerFailedAttemptUpToTheMaximum() {
        assertThat(PROPS.backoffFor(1)).isEqualTo(Duration.ofSeconds(2));
        assertThat(PROPS.backoffFor(2)).isEqualTo(Duration.ofSeconds(4));
        assertThat(PROPS.backoffFor(4)).isEqualTo(Duration.ofSeconds(16));
        assertThat(PROPS.backoffFor(5)).isEqualTo(Duration.ofSeconds(30));
        assertThat(PROPS.backoffFor(1_000)).isEqualTo(Duration.ofSeconds(30));

        OutboxEvent row = pendingRow("{}");
        when(repository.lockNextBatch(any(), anyInt())).thenReturn(List.of(row));
        brokerAnswers(cd -> cd.getFuture().complete(new CorrelationData.Confirm(false, "x")));
        relay.relayBatch();
        relay.relayBatch();
        relay.relayBatch();

        assertThat(row.getAttempts()).isEqualTo(3);
        assertThat(Duration.between(Instant.now(), row.getNextAttemptAt()))
                .isBetween(Duration.ofSeconds(7), Duration.ofSeconds(8)); // 3rd failure: 2s x 2^2
    }

    @Test
    void emptyBatchTouchesNoBroker() {
        when(repository.lockNextBatch(any(), anyInt())).thenReturn(List.of());

        assertThat(relay.relayBatch()).isZero();

        verify(rabbit, never()).send(anyString(), anyString(), any(Message.class), any(CorrelationData.class));
    }

    @Test
    void cleanupDeletesPublishedRowsOlderThanTheRetention() {
        when(repository.deletePublishedBefore(any())).thenReturn(3);

        assertThat(relay.purgePublished()).isEqualTo(3);

        ArgumentCaptor<Instant> cutoff = ArgumentCaptor.forClass(Instant.class);
        verify(repository).deletePublishedBefore(cutoff.capture());
        assertThat(cutoff.getValue()).isCloseTo(Instant.now().minus(Duration.ofDays(7)), within(5, ChronoUnit.SECONDS));
    }

    private void brokerAnswers(Consumer<CorrelationData> broker) {
        doAnswer(inv -> {
            broker.accept(inv.getArgument(3));
            return null;
        }).when(rabbit).send(anyString(), anyString(), any(Message.class), any(CorrelationData.class));
    }

    private static void assertFailedOnce(OutboxEvent row, String error) {
        assertThat(row.isPublished()).isFalse();
        assertThat(row.getAttempts()).isEqualTo(1);
        assertThat(row.getLastError()).isEqualTo(error);
        // first failure: retry after initial-backoff (2s)
        assertThat(Duration.between(Instant.now(), row.getNextAttemptAt()))
                .isBetween(Duration.ofMillis(1_500), Duration.ofSeconds(2));
    }

    private static OutboxEvent pendingRow(String headersJson) {
        UUID eventId = UUID.randomUUID();
        return OutboxEvent.pending(eventId, "BookingConfirmed", "booking.confirmed", UUID.randomUUID().toString(),
                "{\"eventId\":\"" + eventId + "\",\"totalCost\":480.00}", headersJson, Instant.now());
    }
}
