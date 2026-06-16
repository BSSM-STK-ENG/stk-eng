package com.stk.inventory.config;

import org.junit.jupiter.api.Test;
import org.springframework.boot.DefaultApplicationArguments;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

import java.util.List;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class ProviderTypeConstraintMigrationTest {

    @Test
    void replacesLegacyProviderConstraintsWhenOpenRouterIsMissing() throws Exception {
        JdbcTemplate jdbcTemplate = mock(JdbcTemplate.class);
        when(jdbcTemplate.queryForObject(anyString(), eq(Boolean.class), anyString()))
                .thenReturn(true)
                .thenReturn(false)
                .thenReturn(true)
                .thenReturn(false);
        when(jdbcTemplate.query(anyString(), any(RowMapper.class), anyString()))
                .thenReturn(List.of("provider_credentials_provider_check"))
                .thenReturn(List.of("chat_sessions_provider_check"));

        ProviderTypeConstraintMigration migration = new ProviderTypeConstraintMigration(jdbcTemplate);

        migration.run(new DefaultApplicationArguments(new String[]{}));

        verify(jdbcTemplate).execute("ALTER TABLE \"provider_credentials\" DROP CONSTRAINT IF EXISTS \"provider_credentials_provider_check\"");
        verify(jdbcTemplate).execute("""
                ALTER TABLE provider_credentials
                ADD CONSTRAINT provider_credentials_provider_check
                CHECK (provider IN ('OPENROUTER', 'OPENAI', 'ANTHROPIC', 'GOOGLE'))
                """);
        verify(jdbcTemplate).execute("ALTER TABLE \"chat_sessions\" DROP CONSTRAINT IF EXISTS \"chat_sessions_provider_check\"");
        verify(jdbcTemplate).execute("""
                ALTER TABLE chat_sessions
                ADD CONSTRAINT chat_sessions_provider_check
                CHECK (provider IN ('OPENROUTER', 'OPENAI', 'ANTHROPIC', 'GOOGLE'))
                """);
    }

    @Test
    void skipsMissingProviderTables() throws Exception {
        JdbcTemplate jdbcTemplate = mock(JdbcTemplate.class);
        when(jdbcTemplate.queryForObject(anyString(), eq(Boolean.class), anyString())).thenReturn(false);

        ProviderTypeConstraintMigration migration = new ProviderTypeConstraintMigration(jdbcTemplate);

        migration.run(new DefaultApplicationArguments(new String[]{}));

        verify(jdbcTemplate, never()).query(anyString(), any(RowMapper.class), anyString());
        verify(jdbcTemplate, never()).execute(anyString());
    }
}
