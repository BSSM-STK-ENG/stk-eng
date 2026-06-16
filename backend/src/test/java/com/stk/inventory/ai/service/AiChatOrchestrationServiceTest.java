package com.stk.inventory.ai.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.stk.inventory.ai.dto.ChatRequest;
import com.stk.inventory.ai.dto.ChatResponse;
import com.stk.inventory.ai.dto.ToolExecutionTrace;
import com.stk.inventory.ai.entity.ChatMessage;
import com.stk.inventory.ai.entity.ChatSession;
import com.stk.inventory.ai.model.AiPromptMessage;
import com.stk.inventory.ai.model.ChatRole;
import com.stk.inventory.ai.model.ProviderCompletion;
import com.stk.inventory.ai.model.ProviderType;
import com.stk.inventory.ai.repository.ChatMessageRepository;
import com.stk.inventory.ai.repository.ChatSessionRepository;
import com.stk.inventory.entity.Role;
import com.stk.inventory.entity.User;
import com.stk.inventory.service.FinanceAccessService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.math.BigDecimal;
import java.util.*;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
class AiChatOrchestrationServiceTest {

    @Mock
    private AiCurrentUserService currentUserService;

    @Mock
    private ProviderCredentialService providerCredentialService;

    @Mock
    private ChatSessionRepository chatSessionRepository;

    @Mock
    private ChatMessageRepository chatMessageRepository;

    @Mock
    private InventoryToolRegistryService toolRegistryService;

    @Mock
    private RelativeDateContextService relativeDateContextService;

    @Mock
    private FinanceAccessService financeAccessService;

    @Mock
    private LlmProviderClient providerClient;

    private final List<ChatMessage> storedMessages = new ArrayList<>();
    private User user;
    private AiChatOrchestrationService service;

    @BeforeEach
    void setUp() {
        user = User.builder()
                .id(UUID.fromString("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
                .email("superadmin@stk.local")
                .password("encoded")
                .role(Role.SUPER_ADMIN)
                .build();
        when(currentUserService.requireCurrentUser()).thenReturn(user);
        when(chatSessionRepository.save(any(ChatSession.class))).thenAnswer(invocation -> {
            ChatSession session = invocation.getArgument(0);
            if (session.getId() == null) {
                session.setId(UUID.fromString("11111111-1111-4111-8111-111111111111"));
            }
            return session;
        });
        when(chatMessageRepository.save(any(ChatMessage.class))).thenAnswer(invocation -> {
            ChatMessage message = invocation.getArgument(0);
            if (message.getId() == null) {
                message.setId(UUID.randomUUID());
            }
            storedMessages.add(message);
            return message;
        });
        lenient().when(chatMessageRepository.findAllBySessionOrderByCreatedAtAsc(any(ChatSession.class)))
                .thenReturn(storedMessages);
        lenient().when(providerCredentialService.requireApiKey(user, ProviderType.OPENROUTER)).thenReturn("sk-test");
        lenient().when(providerClient.providerType()).thenReturn(ProviderType.OPENROUTER);
        when(toolRegistryService.formatAnswer(anyString(), any(ToolExecutionTrace.class))).thenAnswer(invocation -> {
            String question = invocation.getArgument(0);
            ToolExecutionTrace trace = invocation.getArgument(1);
            return new ToolExecutionTrace(
                    "inventory_answer_formatter",
                    "success",
                    "Prepared structured evidence for the final answer",
                    Map.of("question", question),
                    Map.of("question", question, "sqlSummary", trace.output())
            );
        });

        service = new AiChatOrchestrationService(
                currentUserService,
                providerCredentialService,
                chatSessionRepository,
                chatMessageRepository,
                new ObjectMapper(),
                List.of(providerClient),
                toolRegistryService,
                relativeDateContextService,
                financeAccessService
        );
    }

    @Test
    void answersMonthlyMarginWithProviderUsingSqlEvidence() {
        when(financeAccessService.canViewFinancialSummaries()).thenReturn(true);
        when(toolRegistryService.runSqlQuery(anyString())).thenReturn(new ToolExecutionTrace(
                "inventory_sql_query",
                "success",
                "Executed inventory read-only query",
                Map.of("sql", "select finance"),
                Map.of(
                        "executedSql", "select finance",
                        "columns", List.of("current_month_revenue", "current_month_purchase", "current_month_margin"),
                        "rowCount", 1,
                        "rows", List.of(Map.of(
                                "current_month_revenue", BigDecimal.valueOf(13_854_750),
                                "current_month_purchase", BigDecimal.valueOf(17_183_000),
                                "current_month_margin", BigDecimal.valueOf(-3_328_250)
                        ))
                )
        ));
        when(providerClient.complete(anyString(), anyString(), any())).thenReturn(
                new ProviderCompletion("AI가 SQL 근거로 이번달 마진을 설명했습니다.", "{}")
        );

        ChatResponse response = service.chat(new ChatRequest(
                null,
                ProviderType.OPENROUTER,
                "openrouter/free",
                "이번달 마진이 얼마야?",
                "inventory"
        ));

        assertEquals("AI가 SQL 근거로 이번달 마진을 설명했습니다.", response.assistantMessage().content());
        assertEquals(2, response.toolTrace().size());
        verify(providerCredentialService).requireApiKey(user, ProviderType.OPENROUTER);
        verify(providerClient).complete(eq("sk-test"), eq("openrouter/free"), argThat(messages ->
                promptText(messages).contains("current_month_margin")
                        && promptText(messages).contains("13")
                        && promptText(messages).contains("17")
        ));
    }

    @Test
    void resolvesLowStockFollowUpThenAsksProviderToAnswer() {
        ChatSession session = ChatSession.builder()
                .id(UUID.fromString("22222222-2222-4222-8222-222222222222"))
                .user(user)
                .provider(ProviderType.OPENROUTER)
                .model("openrouter/free")
                .contextMode("inventory")
                .title("안전재고")
                .build();
        when(chatSessionRepository.findByIdAndUser(session.getId(), user)).thenReturn(Optional.of(session));
        storedMessages.add(ChatMessage.builder()
                .session(session)
                .role(ChatRole.USER)
                .content("안전재고 이하인건 뭐가있어?")
                .build());
        storedMessages.add(ChatMessage.builder()
                .session(session)
                .role(ChatRole.ASSISTANT)
                .content("안전재고 이하 항목은 3개입니다.")
                .build());
        when(toolRegistryService.runSqlQuery(anyString())).thenReturn(new ToolExecutionTrace(
                "inventory_sql_query",
                "success",
                "Executed inventory read-only query",
                Map.of("sql", "select low stock"),
                Map.of(
                        "executedSql", "select low stock",
                        "columns", List.of("material_code", "material_name", "current_stock_qty", "safe_stock_qty", "shortage_qty", "total_low_stock"),
                        "rowCount", 2,
                        "rows", List.of(
                                Map.of(
                                        "material_code", "STK-BLT-021",
                                        "material_name", "육각볼트",
                                        "current_stock_qty", 0,
                                        "safe_stock_qty", 20,
                                        "shortage_qty", 20,
                                        "total_low_stock", 3
                                ),
                                Map.of(
                                        "material_code", "STK-FAN-033",
                                        "material_name", "환풍팬",
                                        "current_stock_qty", 2,
                                        "safe_stock_qty", 5,
                                        "shortage_qty", 3,
                                        "total_low_stock", 3
                                )
                        )
                )
        ));
        when(providerClient.complete(anyString(), anyString(), any())).thenReturn(
                new ProviderCompletion("AI가 안전재고 이하 항목을 근거로 정리했습니다.", "{}")
        );

        ChatResponse response = service.chat(new ChatRequest(
                session.getId(),
                ProviderType.OPENROUTER,
                "openrouter/free",
                "어떤 항목이?",
                "inventory"
        ));

        assertEquals("AI가 안전재고 이하 항목을 근거로 정리했습니다.", response.assistantMessage().content());
        verify(providerCredentialService).requireApiKey(user, ProviderType.OPENROUTER);
        verify(providerClient).complete(eq("sk-test"), eq("openrouter/free"), argThat(messages ->
                promptText(messages).contains("STK-BLT-021")
                        && promptText(messages).contains("STK-FAN-033")
                        && promptText(messages).contains("safe_stock_qty")
        ));
    }

    @Test
    void resolvesZeroStockQuestionsSeparatelyFromLowStock() {
        when(toolRegistryService.runSqlQuery(anyString())).thenReturn(new ToolExecutionTrace(
                "inventory_sql_query",
                "success",
                "Executed inventory read-only query",
                Map.of("sql", "select zero stock"),
                Map.of(
                        "executedSql", "select zero stock",
                        "columns", List.of("material_code", "material_name", "current_stock_qty", "safe_stock_qty", "total_zero_stock"),
                        "rowCount", 1,
                        "rows", List.of(Map.of(
                                "material_code", "MAT-ZERO",
                                "material_name", "재고 없는 자재",
                                "current_stock_qty", 0,
                                "safe_stock_qty", 5,
                                "total_zero_stock", 1
                        ))
                )
        ));
        when(providerClient.complete(anyString(), anyString(), any())).thenReturn(
                new ProviderCompletion("AI가 재고 없음 항목만 따로 답했습니다.", "{}")
        );

        ChatResponse response = service.chat(new ChatRequest(
                null,
                ProviderType.OPENROUTER,
                "openrouter/free",
                "재고 없는건 어떤 항목이야?",
                "inventory"
        ));

        assertEquals("AI가 재고 없음 항목만 따로 답했습니다.", response.assistantMessage().content());
        verify(toolRegistryService).runSqlQuery(argThat(sql ->
                sql.contains("current_stock_qty")
                        && sql.contains("<= 0")
                        && sql.contains("total_zero_stock")
        ));
        verify(providerClient).complete(eq("sk-test"), eq("openrouter/free"), argThat(messages ->
                promptText(messages).contains("MAT-ZERO")
                        && promptText(messages).contains("total_zero_stock")
        ));
    }

    private String promptText(List<AiPromptMessage> messages) {
        return messages.stream()
                .map(AiPromptMessage::content)
                .reduce("", (left, right) -> left + "\n" + right);
    }
}
