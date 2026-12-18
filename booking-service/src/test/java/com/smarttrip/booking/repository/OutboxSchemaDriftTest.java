package com.smarttrip.booking.repository;

import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Collectors;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * outbox_events DDL lives in two places: db/init.sql (fresh volumes, Testcontainers) and
 * classpath:db/outbox-schema.sql (applied at startup to upgrade existing databases). They must not drift.
 */
class OutboxSchemaDriftTest {

    @Test
    void initSqlContainsTheStartupOutboxDdlVerbatim() throws Exception {
        String startupDdl = sqlWithoutComments(new ClassPathResource("db/outbox-schema.sql")
                .getContentAsString(StandardCharsets.UTF_8));
        String initSql = sqlWithoutComments(Files.readString(initSql(), StandardCharsets.UTF_8));

        assertThat(startupDdl).contains("CREATE TABLE IF NOT EXISTS outbox_events");
        assertThat(initSql).contains(startupDdl);
    }

    /** Drops "--" comment lines and collapses whitespace, so only the statements are compared. */
    private static String sqlWithoutComments(String sql) {
        return sql.lines()
                .filter(line -> !line.strip().startsWith("--"))
                .collect(Collectors.joining(" "))
                .replaceAll("\\s+", " ")
                .strip();
    }

    private static Path initSql() {
        return List.of(Path.of("../db/init.sql"), Path.of("db/init.sql")).stream()
                .filter(Files::exists)
                .findFirst()
                .orElseThrow(() -> new IllegalStateException("db/init.sql not found from " + Path.of("").toAbsolutePath()));
    }
}
