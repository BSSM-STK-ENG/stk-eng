package com.stk.inventory.config;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.List;

@Component
@Order(1)
public class ProviderTypeConstraintMigration implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(ProviderTypeConstraintMigration.class);
    private static final String SUPPORTED_PROVIDERS = "'OPENROUTER', 'OPENAI', 'ANTHROPIC', 'GOOGLE'";

    private final JdbcTemplate jdbcTemplate;

    public ProviderTypeConstraintMigration(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    @Override
    public void run(ApplicationArguments args) {
        ensureProviderConstraint("provider_credentials", "provider_credentials_provider_check");
        ensureProviderConstraint("chat_sessions", "chat_sessions_provider_check");
    }

    private void ensureProviderConstraint(String tableName, String constraintName) {
        if (!tableExists(tableName)) {
            return;
        }

        List<String> staleConstraints = jdbcTemplate.query(
                """
                SELECT con.conname
                FROM pg_constraint con
                JOIN pg_class rel ON rel.oid = con.conrelid
                JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
                WHERE rel.relname = ?
                  AND nsp.nspname = current_schema()
                  AND con.contype = 'c'
                  AND pg_get_constraintdef(con.oid) ILIKE '%provider%'
                  AND pg_get_constraintdef(con.oid) NOT ILIKE '%OPENROUTER%'
                """,
                (rs, rowNum) -> rs.getString("conname"),
                tableName
        );

        staleConstraints.forEach(name -> dropConstraint(tableName, name));

        if (!hasOpenRouterProviderConstraint(tableName)) {
            jdbcTemplate.execute("""
                    ALTER TABLE %s
                    ADD CONSTRAINT %s
                    CHECK (provider IN (%s))
                    """.formatted(tableName, constraintName, SUPPORTED_PROVIDERS));
            log.info("Ensured {}.provider check constraint supports OPENROUTER", tableName);
        }
    }

    private boolean tableExists(String tableName) {
        Boolean exists = jdbcTemplate.queryForObject(
                """
                SELECT EXISTS (
                    SELECT 1
                    FROM information_schema.tables
                    WHERE table_schema = current_schema()
                      AND table_name = ?
                )
                """,
                Boolean.class,
                tableName
        );
        return Boolean.TRUE.equals(exists);
    }

    private boolean hasOpenRouterProviderConstraint(String tableName) {
        Boolean exists = jdbcTemplate.queryForObject(
                """
                SELECT EXISTS (
                    SELECT 1
                    FROM pg_constraint con
                    JOIN pg_class rel ON rel.oid = con.conrelid
                    JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
                    WHERE rel.relname = ?
                      AND nsp.nspname = current_schema()
                      AND con.contype = 'c'
                      AND pg_get_constraintdef(con.oid) ILIKE '%provider%'
                      AND pg_get_constraintdef(con.oid) ILIKE '%OPENROUTER%'
                )
                """,
                Boolean.class,
                tableName
        );
        return Boolean.TRUE.equals(exists);
    }

    private void dropConstraint(String tableName, String name) {
        jdbcTemplate.execute("ALTER TABLE %s DROP CONSTRAINT IF EXISTS %s".formatted(escapeIdentifier(tableName), escapeIdentifier(name)));
        log.info("Dropped stale {} provider constraint: {}", tableName, name);
    }

    private String escapeIdentifier(String value) {
        return "\"" + value.replace("\"", "\"\"") + "\"";
    }
}
