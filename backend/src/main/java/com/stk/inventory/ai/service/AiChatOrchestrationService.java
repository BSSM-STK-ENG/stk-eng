package com.stk.inventory.ai.service;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.stk.inventory.ai.dto.*;
import com.stk.inventory.ai.entity.ChatMessage;
import com.stk.inventory.ai.entity.ChatSession;
import com.stk.inventory.ai.model.AiPromptMessage;
import com.stk.inventory.ai.model.ChatRole;
import com.stk.inventory.ai.model.ProviderCompletion;
import com.stk.inventory.ai.repository.ChatMessageRepository;
import com.stk.inventory.ai.repository.ChatSessionRepository;
import com.stk.inventory.entity.User;
import com.stk.inventory.service.FinanceAccessService;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.time.YearMonth;
import java.time.ZoneId;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import static org.springframework.http.HttpStatus.BAD_GATEWAY;
import static org.springframework.http.HttpStatus.BAD_REQUEST;
import static org.springframework.http.HttpStatus.NOT_FOUND;

@Service
public class AiChatOrchestrationService {
    private static final int MAX_HISTORY_MESSAGES = 6;
    private static final int MAX_HISTORY_CONTENT_LENGTH = 800;
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Seoul");
    private static final Pattern SQL_DATE_LITERAL_PATTERN = Pattern.compile("(?:date\\s+)?'(\\d{4}-\\d{2}-\\d{2})'", Pattern.CASE_INSENSITIVE);
    private final AiCurrentUserService currentUserService;
    private final ProviderCredentialService providerCredentialService;
    private final ChatSessionRepository chatSessionRepository;
    private final ChatMessageRepository chatMessageRepository;
    private final ObjectMapper objectMapper;
    private final Map<com.stk.inventory.ai.model.ProviderType, LlmProviderClient> clients;
    private final InventoryToolRegistryService toolRegistryService;
    private final RelativeDateContextService relativeDateContextService;
    private final FinanceAccessService financeAccessService;

    public AiChatOrchestrationService(AiCurrentUserService currentUserService,
                                      ProviderCredentialService providerCredentialService,
                                      ChatSessionRepository chatSessionRepository,
                                      ChatMessageRepository chatMessageRepository,
                                      ObjectMapper objectMapper,
                                      List<LlmProviderClient> llmProviderClients,
                                      InventoryToolRegistryService toolRegistryService,
                                      RelativeDateContextService relativeDateContextService,
                                      FinanceAccessService financeAccessService) {
        this.currentUserService = currentUserService;
        this.providerCredentialService = providerCredentialService;
        this.chatSessionRepository = chatSessionRepository;
        this.chatMessageRepository = chatMessageRepository;
        this.objectMapper = objectMapper;
        this.toolRegistryService = toolRegistryService;
        this.relativeDateContextService = relativeDateContextService;
        this.financeAccessService = financeAccessService;
        this.clients = llmProviderClients.stream().collect(HashMap::new, (map, client) -> map.put(client.providerType(), client), HashMap::putAll);
    }

    public List<ChatSessionResponse> getSessions() {
        User user = currentUserService.requireCurrentUser();
        return chatSessionRepository.findAllByUserOrderByUpdatedAtDesc(user).stream()
                .map(this::toSessionResponse)
                .toList();
    }

    @Transactional
    public ChatSessionResponse createSession(CreateSessionRequest request) {
        User user = currentUserService.requireCurrentUser();
        ChatSession session = ChatSession.builder()
                .user(user)
                .provider(request.provider())
                .model(request.model())
                .contextMode(request.contextMode())
                .title(buildTitle(request.title(), request.model()))
                .build();
        return toSessionResponse(chatSessionRepository.save(session));
    }

    public List<ChatMessageResponse> getMessages(UUID sessionId) {
        User user = currentUserService.requireCurrentUser();
        ChatSession session = chatSessionRepository.findByIdAndUser(sessionId, user)
                .orElseThrow(() -> new ResponseStatusException(NOT_FOUND, "Chat session not found"));

        return chatMessageRepository.findAllBySessionOrderByCreatedAtAsc(session).stream()
                .map(this::toMessageResponse)
                .toList();
    }

    @Transactional
    public ChatResponse chat(ChatRequest request) {
        User user = currentUserService.requireCurrentUser();
        ChatSession session = resolveSession(user, request);
        session.setProvider(request.provider());
        session.setModel(request.model());
        session.setContextMode(request.contextMode());
        if (session.getTitle() == null || session.getTitle().isBlank()) {
            session.setTitle(buildTitle(request.message(), request.model()));
        }
        chatSessionRepository.save(session);

        chatMessageRepository.save(ChatMessage.builder()
                .session(session)
                .role(ChatRole.USER)
                .content(request.message().trim())
                .build());

        String apiKey = providerCredentialService.requireApiKey(user, request.provider());
        LlmProviderClient providerClient = clients.get(request.provider());
        if (providerClient == null) {
            throw new ResponseStatusException(BAD_REQUEST, "Unsupported provider");
        }

        if (!looksLikeInventoryQuestion(request.message())) {
            ProviderCompletion completion = providerClient.complete(
                    apiKey,
                    request.model(),
                    buildGeneralMessages(session, request.message())
            );
            return persistAssistantAnswer(session, completion.text(), List.of());
        }

        EvidenceQuery evidenceQuery = resolveEvidenceQuery(session, request.message());
        if (evidenceQuery != null) {
            return answerFromEvidenceQuery(session, request, providerClient, apiKey, evidenceQuery);
        }

        List<ToolExecutionTrace> traces = new ArrayList<>();
        ToolExecutionTrace schemaTrace = toolRegistryService.describeSchema();
        traces.add(schemaTrace);

        String plannerResponseText = providerClient.complete(
                apiKey,
                request.model(),
                buildPlannerMessages(session, request.message(), schemaTrace)
        ).text();

        SqlPlanResponse sqlPlan = parseSqlPlan(plannerResponseText);
        ToolExecutionTrace queryTrace;
        try {
            queryTrace = toolRegistryService.runSqlQuery(sqlPlan.sql());
            traces.add(queryTrace);
        } catch (ResponseStatusException ex) {
            ToolExecutionTrace errorTrace = new ToolExecutionTrace(
                    "inventory_sql_query",
                    "error",
                    "Inventory DB query failed",
                    Map.of("sql", sqlPlan.sql()),
                    Map.of("error", ex.getReason())
            );
            traces.add(errorTrace);
            return persistAssistantFailure(session, "재고 DB 조회 실패: " + ex.getReason(), traces);
        }

        ToolExecutionTrace formatterTrace = toolRegistryService.formatAnswer(request.message(), queryTrace);
        traces.add(formatterTrace);

        ProviderCompletion answerCompletion = providerClient.complete(
                apiKey,
                request.model(),
                buildAnswerMessages(session, request.message(), formatterTrace)
        );

        ChatMessage assistantMessage = chatMessageRepository.save(ChatMessage.builder()
                .session(session)
                .role(ChatRole.ASSISTANT)
                .content(answerCompletion.text())
                .toolMetadata(toJson(traces))
                .build());

        ChatMessageResponse assistantResponse = toMessageResponse(assistantMessage);
        return new ChatResponse(
                session.getId(),
                assistantMessage.getId(),
                assistantResponse,
                traces.stream().map(this::toToolTraceResponse).toList(),
                session.getProvider().value(),
                session.getModel(),
                session.getTitle(),
                session.getContextMode()
        );
    }

    private boolean looksLikeInventoryQuestion(String question) {
        String normalized = normalizeQuestion(question);
        return containsAny(
                normalized,
                "재고",
                "자재",
                "품목",
                "항목",
                "입고",
                "출고",
                "수불",
                "마감",
                "안전재고",
                "창고",
                "거래",
                "매출",
                "매입",
                "마진",
                "이익",
                "손익",
                "사업장",
                "inventory",
                "stock",
                "material",
                "inbound",
                "outbound",
                "revenue",
                "purchase",
                "margin"
        );
    }

    private ChatResponse answerFromEvidenceQuery(ChatSession session,
                                               ChatRequest request,
                                               LlmProviderClient providerClient,
                                               String apiKey,
                                               EvidenceQuery evidenceQuery) {
        List<ToolExecutionTrace> traces = new ArrayList<>();
        if (evidenceQuery.type() == EvidenceQueryType.MONTHLY_FINANCE && !financeAccessService.canViewFinancialSummaries()) {
            ToolExecutionTrace trace = new ToolExecutionTrace(
                    "inventory_answer_formatter",
                    "success",
                    "Financial summary permission checked",
                    Map.of("question", request.message()),
                    Map.of(
                            "question", request.message(),
                            "authorized", false,
                            "instruction", "The user is not allowed to view sales, purchase, or margin figures. Answer in Korean without exposing any financial numbers."
                    )
            );
            traces.add(trace);
            ProviderCompletion completion = providerClient.complete(
                    apiKey,
                    request.model(),
                    buildAnswerMessages(session, request.message(), trace)
            );
            return persistAssistantAnswer(session, completion.text(), traces);
        }

        ToolExecutionTrace queryTrace;
        try {
            queryTrace = toolRegistryService.runSqlQuery(evidenceQuery.sql());
            traces.add(queryTrace);
        } catch (ResponseStatusException ex) {
            ToolExecutionTrace errorTrace = new ToolExecutionTrace(
                    "inventory_sql_query",
                    "error",
                    "Inventory DB query failed",
                    Map.of("sql", evidenceQuery.sql()),
                    Map.of("error", ex.getReason())
            );
            traces.add(errorTrace);
            return persistAssistantFailure(session, "재고 DB 조회 실패: " + ex.getReason(), traces);
        }

        ToolExecutionTrace formatterTrace = toolRegistryService.formatAnswer(request.message(), queryTrace);
        traces.add(formatterTrace);

        ProviderCompletion completion = providerClient.complete(
                apiKey,
                request.model(),
                buildAnswerMessages(session, request.message(), formatterTrace)
        );
        return persistAssistantAnswer(session, completion.text(), traces);
    }

    private EvidenceQuery resolveEvidenceQuery(ChatSession session, String question) {
        EvidenceQuery evidenceQuery = resolveEvidenceQuery(question);
        if (evidenceQuery != null) {
            return evidenceQuery;
        }
        if (isLowStockFollowUp(session, question)) {
            return lowStockQuery();
        }
        return null;
    }

    private EvidenceQuery resolveEvidenceQuery(String question) {
        String normalized = normalizeQuestion(question);
        if (normalized.isBlank()) {
            return null;
        }

        if (isMonthlyQuestion(normalized) && containsAny(normalized, "매출", "매입", "마진", "이익", "손익")) {
            YearMonth month = YearMonth.now(BUSINESS_ZONE);
            String monthStart = month.atDay(1).toString();
            String nextMonthStart = month.plusMonths(1).atDay(1).toString();
            return monthlyFinanceQuery(monthStart, nextMonthStart);
        }

        if (isZeroStockQuestion(normalized)) {
            return zeroStockQuery();
        }

        if (containsAny(normalized, "안전재고", "부족재고", "부족품목", "재고부족", "lowstock", "위험재고")) {
            return lowStockQuery();
        }

        if (isMonthlyQuestion(normalized) && isMovementQuestion(normalized)) {
            YearMonth month = YearMonth.now(BUSINESS_ZONE);
            String monthStart = month.atDay(1).toString();
            String nextMonthStart = month.plusMonths(1).atDay(1).toString();
            return new EvidenceQuery(EvidenceQueryType.MONTHLY_MOVEMENT, """
                    SELECT
                        COALESCE(SUM(CASE WHEN transaction_type IN ('IN', 'RETURN') THEN quantity ELSE 0 END), 0) AS current_month_inbound_qty,
                        COALESCE(SUM(CASE WHEN transaction_type NOT IN ('IN', 'RETURN') THEN quantity ELSE 0 END), 0) AS current_month_outbound_qty
                    FROM inventory_transactions
                    WHERE transaction_date >= TIMESTAMP '%s 00:00:00'
                      AND transaction_date < TIMESTAMP '%s 00:00:00'
                      AND reverted = false
                      AND system_generated = false
                    """.formatted(monthStart, nextMonthStart));
        }

        if (containsAny(normalized, "오늘", "어제", "내일") && isMovementQuestion(normalized)) {
            String resolvedDate = resolveRelativeDate(normalized);
            boolean asksInbound = asksInbound(normalized);
            boolean asksOutbound = asksOutbound(normalized);
            if (asksInbound && !asksOutbound) {
                return new EvidenceQuery(EvidenceQueryType.DAILY_MOVEMENT, """
                        SELECT COALESCE(SUM(quantity), 0) AS inbound_qty
                        FROM inventory_transaction_facts
                        WHERE transaction_type IN ('IN', 'RETURN')
                          AND transaction_day = DATE '%s'
                        """.formatted(resolvedDate));
            }
            if (asksOutbound && !asksInbound) {
                return new EvidenceQuery(EvidenceQueryType.DAILY_MOVEMENT, """
                        SELECT COALESCE(SUM(quantity), 0) AS outbound_qty
                        FROM inventory_transaction_facts
                        WHERE transaction_type NOT IN ('IN', 'RETURN')
                          AND transaction_day = DATE '%s'
                        """.formatted(resolvedDate));
            }
            return new EvidenceQuery(EvidenceQueryType.DAILY_MOVEMENT, """
                    SELECT
                        COALESCE(SUM(CASE WHEN transaction_type IN ('IN', 'RETURN') THEN quantity ELSE 0 END), 0) AS inbound_qty,
                        COALESCE(SUM(CASE WHEN transaction_type NOT IN ('IN', 'RETURN') THEN quantity ELSE 0 END), 0) AS outbound_qty
                    FROM inventory_transaction_facts
                    WHERE transaction_day = DATE '%s'
                    """.formatted(resolvedDate));
        }

        if (isTotalStockQuestion(normalized)) {
            return new EvidenceQuery(EvidenceQueryType.TOTAL_STOCK, """
                    SELECT COALESCE(SUM(current_stock_qty), 0) AS total_stock
                    FROM material_stock_snapshot
                    """);
        }

        return null;
    }

    private EvidenceQuery monthlyFinanceQuery(String monthStart, String nextMonthStart) {
        return new EvidenceQuery(EvidenceQueryType.MONTHLY_FINANCE, """
                SELECT
                    COALESCE(SUM(CASE WHEN transaction_type NOT IN ('IN', 'RETURN') THEN unit_price * quantity ELSE 0 END), 0) AS current_month_revenue,
                    COALESCE(SUM(CASE WHEN transaction_type IN ('IN', 'RETURN') THEN unit_price * quantity ELSE 0 END), 0) AS current_month_purchase,
                    COALESCE(SUM(CASE WHEN transaction_type NOT IN ('IN', 'RETURN') THEN unit_price * quantity ELSE 0 END), 0)
                      - COALESCE(SUM(CASE WHEN transaction_type IN ('IN', 'RETURN') THEN unit_price * quantity ELSE 0 END), 0) AS current_month_margin,
                    COALESCE(SUM(CASE WHEN transaction_type IN ('IN', 'RETURN') THEN quantity ELSE 0 END), 0) AS current_month_inbound_qty,
                    COALESCE(SUM(CASE WHEN transaction_type NOT IN ('IN', 'RETURN') THEN quantity ELSE 0 END), 0) AS current_month_outbound_qty
                FROM inventory_transactions
                WHERE transaction_date >= TIMESTAMP '%s 00:00:00'
                  AND transaction_date < TIMESTAMP '%s 00:00:00'
                  AND reverted = false
                  AND system_generated = false
                """.formatted(monthStart, nextMonthStart));
    }

    private EvidenceQuery lowStockQuery() {
        return new EvidenceQuery(EvidenceQueryType.LOW_STOCK, """
                SELECT
                    material_code,
                    material_name,
                    current_stock_qty,
                    safe_stock_qty,
                    GREATEST(COALESCE(safe_stock_qty, 0) - COALESCE(current_stock_qty, 0), 0) AS shortage_qty,
                    COUNT(*) OVER() AS total_low_stock
                FROM material_stock_snapshot
                WHERE COALESCE(safe_stock_qty, 0) > 0
                  AND COALESCE(current_stock_qty, 0) <= COALESCE(safe_stock_qty, 0)
                ORDER BY shortage_qty DESC, material_code ASC
                LIMIT 8
                """);
    }

    private EvidenceQuery zeroStockQuery() {
        return new EvidenceQuery(EvidenceQueryType.ZERO_STOCK, """
                SELECT
                    material_code,
                    material_name,
                    current_stock_qty,
                    safe_stock_qty,
                    location,
                    COUNT(*) OVER() AS total_zero_stock
                FROM material_stock_snapshot
                WHERE COALESCE(current_stock_qty, 0) <= 0
                ORDER BY material_code ASC
                LIMIT 8
                """);
    }

    private boolean isLowStockFollowUp(ChatSession session, String question) {
        String normalized = normalizeQuestion(question);
        if (!containsAny(normalized, "어떤항목", "어느항목", "무슨항목", "어떤품목", "어느품목", "무슨품목", "뭐가", "목록", "리스트", "자세히")) {
            return false;
        }
        String recentText = recentConversationText(session);
        return recentText.contains("안전재고")
                || recentText.contains("부족재고")
                || recentText.contains("부족품목");
    }

    private String recentConversationText(ChatSession session) {
        List<ChatMessage> messages = chatMessageRepository.findAllBySessionOrderByCreatedAtAsc(session);
        int endIndex = messages.size();
        if (endIndex > 0 && messages.get(endIndex - 1).getRole() == ChatRole.USER) {
            endIndex--;
        }
        int startIndex = Math.max(0, endIndex - MAX_HISTORY_MESSAGES);
        StringBuilder builder = new StringBuilder();
        for (ChatMessage message : messages.subList(startIndex, endIndex)) {
            builder.append(normalizeQuestion(message.getContent())).append("\n");
        }
        return builder.toString();
    }

    private boolean isMovementQuestion(String normalizedQuestion) {
        return asksInbound(normalizedQuestion)
                || asksOutbound(normalizedQuestion)
                || containsAny(normalizedQuestion, "수불", "movement");
    }

    private boolean asksInbound(String normalizedQuestion) {
        return containsAny(normalizedQuestion, "입고", "들어온", "들어왔", "반입", "inbound", "received");
    }

    private boolean asksOutbound(String normalizedQuestion) {
        return containsAny(normalizedQuestion, "출고", "나간", "나갔", "반출", "출하", "outbound", "shipped");
    }

    private String resolveRelativeDate(String normalizedQuestion) {
        if (normalizedQuestion.contains("어제")) {
            return relativeDateContextService.yesterday().toString();
        }
        if (normalizedQuestion.contains("내일")) {
            return relativeDateContextService.tomorrow().toString();
        }
        return relativeDateContextService.today().toString();
    }

    private boolean isMonthlyQuestion(String normalizedQuestion) {
        return containsAny(normalizedQuestion, "이번달", "이달", "이번월", "현재월", "당월");
    }

    private boolean isTotalStockQuestion(String normalizedQuestion) {
        if (!containsAny(normalizedQuestion, "재고", "stock", "inventory")) {
            return false;
        }
        return containsAny(
                normalizedQuestion,
                "전체재고",
                "총재고",
                "재고수량",
                "재고몇개",
                "재고얼마",
                "totalstock",
                "stocktotal",
                "stockcount",
                "currentstock",
                "howmanystock",
                "howmuchstock"
        );
    }

    private boolean isZeroStockQuestion(String normalizedQuestion) {
        if (containsAny(normalizedQuestion, "재고없", "재고없는", "재고가없는", "품절", "무재고", "zerostock", "outofstock")) {
            return true;
        }
        return containsAny(normalizedQuestion, "0개", "0건", "zero")
                && containsAny(normalizedQuestion, "재고", "자재", "품목", "항목", "stock", "material");
    }

    private boolean containsAny(String text, String... tokens) {
        for (String token : tokens) {
            if (text.contains(token)) {
                return true;
            }
        }
        return false;
    }

    private String normalizeQuestion(String question) {
        if (question == null) {
            return "";
        }
        return question.toLowerCase(Locale.ROOT).replaceAll("\\s+", "");
    }

    private ChatResponse persistAssistantAnswer(ChatSession session, String content, List<ToolExecutionTrace> traces) {
        String displayContent = normalizeAssistantDisplayText(content);
        ChatMessage assistantMessage = chatMessageRepository.save(ChatMessage.builder()
                .session(session)
                .role(ChatRole.ASSISTANT)
                .content(displayContent)
                .toolMetadata(toJson(traces))
                .build());

        ChatMessageResponse assistantResponse = toMessageResponse(assistantMessage);
        return new ChatResponse(
                session.getId(),
                assistantMessage.getId(),
                assistantResponse,
                traces.stream().map(this::toToolTraceResponse).toList(),
                session.getProvider().value(),
                session.getModel(),
                session.getTitle(),
                session.getContextMode()
        );
    }

    private String normalizeAssistantDisplayText(String content) {
        if (content == null || content.isBlank()) {
            return "";
        }
        return content
                .replace("**", "")
                .replace("__", "")
                .replace('\u202f', ' ')
                .replace('\u00a0', ' ')
                .trim();
    }

    private ChatResponse persistAssistantFailure(ChatSession session, String content, List<ToolExecutionTrace> traces) {
        ChatMessage assistantMessage = chatMessageRepository.save(ChatMessage.builder()
                .session(session)
                .role(ChatRole.ASSISTANT)
                .content(content)
                .toolMetadata(toJson(traces))
                .build());

        ChatMessageResponse assistantResponse = toMessageResponse(assistantMessage);
        return new ChatResponse(
                session.getId(),
                assistantMessage.getId(),
                assistantResponse,
                traces.stream().map(this::toToolTraceResponse).toList(),
                session.getProvider().value(),
                session.getModel(),
                session.getTitle(),
                session.getContextMode()
        );
    }

    private ChatSession resolveSession(User user, ChatRequest request) {
        if (request.sessionId() == null) {
            return chatSessionRepository.save(ChatSession.builder()
                    .user(user)
                    .provider(request.provider())
                    .model(request.model())
                    .contextMode(request.contextMode())
                    .title(buildTitle(request.message(), request.model()))
                    .build());
        }

        return chatSessionRepository.findByIdAndUser(request.sessionId(), user)
                .orElseThrow(() -> new ResponseStatusException(NOT_FOUND, "Chat session not found"));
    }

    private List<AiPromptMessage> buildGeneralMessages(ChatSession session, String latestQuestion) {
        String history = buildConversationHistory(session);
        String systemPrompt = """
                You are the AI assistant inside the STK-ENG inventory app.
                Answer in Korean, naturally and concisely.
                Do not claim to have queried inventory data unless SQL evidence is provided.
                If the user asks for live inventory facts without a clear inventory request, ask a short follow-up.
                For how-to questions, answer as: what to do -> where to go/click -> what result or screen they will get.
                Only mention app pages and actions that are supported by the product context; do not invent hidden workflows.
                Do not mention conversation history unless the user explicitly asks about it.
                Do not return JSON, SQL, markdown fences, or tool plans for ordinary conversation.
                """;

        return List.of(
                new AiPromptMessage("system", systemPrompt),
                new AiPromptMessage("user", """
                        Conversation history:
                        %s

                        Latest user request:
                        %s
                        """.formatted(history, latestQuestion))
        );
    }

    private List<AiPromptMessage> buildPlannerMessages(ChatSession session, String latestQuestion, ToolExecutionTrace schemaTrace) {
        String history = buildConversationHistory(session);
        String systemPrompt = """
                You are planning a safe read-only inventory SQL query.
                Return ONLY a JSON object with fields: sql, intent, title.
                The sql must use only the listed inventory tables and views.
                Do not include SQL comments or markdown fences.
                Do not terminate the SQL with a semicolon.
                Prefer a direct SELECT over unnecessary CTEs.
                Use exact column names from the schema.
                You may join the listed inventory tables and views when needed.
                Common examples:
                - For "총 재고가 몇 개야?" use:
                  SELECT COALESCE(SUM(current_stock_qty), 0) AS total_stock FROM material_stock_snapshot
                - For "재고 없는 항목" or "0개 품목" use:
                  SELECT material_code, material_name, current_stock_qty, safe_stock_qty, location, COUNT(*) OVER() AS total_zero_stock FROM material_stock_snapshot WHERE COALESCE(current_stock_qty, 0) <= 0 ORDER BY material_code ASC LIMIT 8
                - For "안전재고 이하" or "부족 재고" use current_stock_qty <= safe_stock_qty, not current_stock_qty <= 0.
                - For "어제 들어온 물자가 얼마나 있어?" use:
                  SELECT COALESCE(SUM(quantity), 0) AS inbound_qty FROM inventory_transaction_facts WHERE transaction_type = 'IN' AND transaction_day = <resolved date>
                %s

                Schema:
                %s
                """.formatted(relativeDateContextService.buildContextBlock(), schemaTrace.output().get("schema"));

        return List.of(
                new AiPromptMessage("system", systemPrompt),
                new AiPromptMessage("user", """
                        Conversation history:
                        %s

                        Latest user request:
                        %s
                        """.formatted(history, latestQuestion))
        );
    }

    private List<AiPromptMessage> buildAnswerMessages(ChatSession session, String latestQuestion, ToolExecutionTrace formatterTrace) {
        String history = buildConversationHistory(session);
        String dateContext = asksRelativeDate(latestQuestion) ? relativeDateContextService.buildContextBlock() : "";
        String answerFacts = answerFacts(formatterTrace);
        String systemPrompt = """
                You are an inventory assistant for a warehouse management app.
                Answer in Korean.
                Use only the SQL evidence provided.
                Write for a non-technical inventory operator.
                You must include the exact relevant numbers and item names from "Facts to use".
                For sales, purchase, or margin questions, include all three financial facts when they are present: revenue, purchase, and margin.
                Do not expose raw SQL in the main answer; the UI already shows technical evidence separately.
                Do not use markdown emphasis, tables, code fences, or decorative formatting.
                Do not invent dates, deadlines, risks, recommendations, or next actions that are not in the evidence or supported app pages.
                Do not use a fixed template. Generate the final wording yourself from the evidence.
                Treat zero-stock questions separately from low-stock questions: zero-stock means current_stock_qty is 0 or below.
                If "Facts to use" says "재고 없음", call it 재고 없음 or 현재 0개. Do not call it 안전재고 unless the question is about low stock.
                If the evidence maps to a known app page or action, add one short line explaining what to click/open and what they will see.
                Phrase operator guidance as: what to do -> where to go/click -> what result or screen they will get.
                If no supported app action is available, do not add operational advice.
                If the user asked a relative date, mention the absolute date you resolved.
                Keep answers concise and concrete.
                Use short bullets only when there are multiple numbers to compare.
                %s
                """.formatted(dateContext);

        return List.of(
                new AiPromptMessage("system", systemPrompt),
                new AiPromptMessage("user", """
                        Conversation history:
                        %s

                        Latest user question:
                        %s

                        Facts to use:
                        %s

                        Raw evidence:
                        %s
                        """.formatted(history, latestQuestion, answerFacts, formatterTrace.output()))
        );
    }

    private String answerFacts(ToolExecutionTrace formatterTrace) {
        if (formatterTrace.output() == null) {
            return "(no facts)";
        }
        Object facts = formatterTrace.output().get("answerFacts");
        return facts == null ? "(no facts)" : String.valueOf(facts);
    }

    private boolean asksRelativeDate(String question) {
        String normalized = normalizeQuestion(question);
        return containsAny(normalized, "오늘", "어제", "내일", "today", "yesterday", "tomorrow");
    }

    private String buildConversationHistory(ChatSession session) {
        List<ChatMessage> messages = chatMessageRepository.findAllBySessionOrderByCreatedAtAsc(session);
        int endIndex = messages.size();
        if (endIndex > 0 && messages.get(endIndex - 1).getRole() == ChatRole.USER) {
            endIndex--;
        }
        if (endIndex == 0) {
            return "(no prior messages)";
        }

        StringBuilder builder = new StringBuilder();
        int startIndex = Math.max(0, endIndex - MAX_HISTORY_MESSAGES);
        for (ChatMessage message : messages.subList(startIndex, endIndex)) {
            builder.append(message.getRole().name()).append(": ").append(compactHistoryContent(message.getContent())).append("\n");
        }
        return builder.toString().trim();
    }

    private String compactHistoryContent(String content) {
        if (content == null || content.isBlank()) {
            return "";
        }
        String normalized = content.replaceAll("\\s+", " ").trim();
        if (normalized.length() <= MAX_HISTORY_CONTENT_LENGTH) {
            return normalized;
        }
        return normalized.substring(0, MAX_HISTORY_CONTENT_LENGTH) + "...";
    }

    private SqlPlanResponse parseSqlPlan(String rawText) {
        String json = extractJson(rawText);
        try {
            SqlPlanResponse response = objectMapper.readValue(json, SqlPlanResponse.class);
            if (response.sql() == null || response.sql().isBlank()) {
                throw new ResponseStatusException(BAD_GATEWAY, "Provider did not return SQL");
            }
            return response;
        } catch (ResponseStatusException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new ResponseStatusException(BAD_GATEWAY, "Failed to parse provider SQL plan", ex);
        }
    }

    private String extractJson(String rawText) {
        String trimmed = rawText == null ? "" : rawText.trim();
        int start = trimmed.indexOf('{');
        int end = trimmed.lastIndexOf('}');
        if (start == -1 || end == -1 || start >= end) {
            throw new ResponseStatusException(BAD_GATEWAY, "Provider response did not contain JSON");
        }
        return trimmed.substring(start, end + 1);
    }

    private String buildTitle(String source, String fallbackModel) {
        String basis = (source == null || source.isBlank()) ? fallbackModel : source;
        String trimmed = basis.trim();
        return trimmed.length() > 32 ? trimmed.substring(0, 32) + "..." : trimmed;
    }

    private ChatSessionResponse toSessionResponse(ChatSession session) {
        return new ChatSessionResponse(
                session.getId(),
                session.getProvider().value(),
                session.getModel(),
                session.getContextMode(),
                session.getTitle(),
                session.getCreatedAt(),
                session.getUpdatedAt()
        );
    }

    private ChatMessageResponse toMessageResponse(ChatMessage message) {
        return new ChatMessageResponse(
                message.getId(),
                message.getSession().getId(),
                message.getRole().value(),
                message.getContent(),
                parseToolTrace(message.getToolMetadata()),
                message.getCreatedAt()
        );
    }

    private List<ToolTraceResponse> parseToolTrace(String rawToolMetadata) {
        if (rawToolMetadata == null || rawToolMetadata.isBlank()) {
            return List.of();
        }

        try {
            List<ToolExecutionTrace> traces = objectMapper.readValue(rawToolMetadata, new TypeReference<>() {
            });
            return traces.stream().map(this::toToolTraceResponse).toList();
        } catch (Exception ex) {
            return List.of();
        }
    }

    private ToolTraceResponse toToolTraceResponse(ToolExecutionTrace trace) {
        String sql = null;
        Integer rowCount = null;
        if (trace.output() != null) {
            Object executedSql = trace.output().get("executedSql");
            if (executedSql instanceof String executed) {
                sql = executed;
            }
            Object rowCountValue = trace.output().get("rowCount");
            if (rowCountValue instanceof Number number) {
                rowCount = number.intValue();
            }
        }
        if (sql == null && trace.input() != null) {
            Object rawSql = trace.input().get("sql");
            if (rawSql instanceof String text) {
                sql = text;
            }
        }
        List<String> sourceViews = buildSourceViews(sql, trace);

        String kind = switch (trace.toolName()) {
            case "inventory_sql_query" -> "sql";
            case "inventory_schema_describe", "inventory_answer_formatter" -> "inventory";
            default -> "other";
        };
        String title = switch (trace.toolName()) {
            case "inventory_sql_query" -> "SQL Query";
            case "inventory_schema_describe" -> "Schema Context";
            case "inventory_answer_formatter" -> "Inventory Evidence";
            default -> trace.toolName();
        };

        return new ToolTraceResponse(
                kind,
                title,
                trace.summary(),
                sql,
                sourceViews,
                rowCount,
                trace.input(),
                trace.output()
        );
    }

    private List<String> buildSourceViews(String sql, ToolExecutionTrace trace) {
        if (sql == null || sql.isBlank()) {
            if (trace.output() != null && Boolean.FALSE.equals(trace.output().get("authorized"))) {
                return List.of("GET /dashboard/summary");
            }
            return List.of();
        }

        String lowered = sql.toLowerCase(Locale.ROOT);
        List<String> sourceViews = new ArrayList<>();
        if (lowered.contains("material_stock_snapshot")) {
            if (isZeroStockSql(lowered)) {
                sourceViews.add("GET /materials?scope=ZERO");
            } else if (lowered.contains("safe_stock_qty") && lowered.contains("current_stock_qty")) {
                sourceViews.add("GET /materials?scope=LOW");
            } else {
                sourceViews.add("GET /materials");
            }
        }
        if (lowered.contains("inventory_transaction_facts") || lowered.contains("inventory_transactions")) {
            boolean financialSummary = lowered.contains("unit_price")
                    || lowered.contains("current_month_revenue")
                    || lowered.contains("current_month_purchase");
            if (financialSummary) {
                sourceViews.add("GET /dashboard/summary");
            } else {
                sourceViews.add(buildLedgerSourceView(lowered));
            }
        }
        if (lowered.contains("monthly_closing") || lowered.contains("monthly_closing_status")) {
            sourceViews.add("GET /closing");
        }
        return sourceViews.stream().distinct().toList();
    }

    private boolean isZeroStockSql(String loweredSql) {
        return loweredSql.contains("current_stock_qty")
                && (loweredSql.contains("<= 0")
                || loweredSql.contains("= 0")
                || loweredSql.contains("< 1")
                || loweredSql.contains("total_zero_stock"));
    }

    private String buildLedgerSourceView(String loweredSql) {
        Matcher matcher = SQL_DATE_LITERAL_PATTERN.matcher(loweredSql);
        String date = matcher.find() ? matcher.group(1) : null;
        StringBuilder builder = new StringBuilder("GET /inventory/ledger");
        List<String> params = new ArrayList<>();
        if (date != null) {
            params.add("from=" + date);
            params.add("to=" + date);
        }
        if (loweredSql.contains("transaction_type in ('in', 'return')")
                || loweredSql.contains("transaction_type = 'in'")) {
            params.add("type=IN");
        } else if (loweredSql.contains("transaction_type not in ('in', 'return')")
                || loweredSql.contains("transaction_type = 'out'")) {
            params.add("type=OUT");
        }
        if (!params.isEmpty()) {
            builder.append("?").append(String.join("&", params));
        }
        return builder.toString();
    }

    private String toJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to serialize tool metadata", ex);
        }
    }

    private enum EvidenceQueryType {
        MONTHLY_FINANCE,
        MONTHLY_MOVEMENT,
        LOW_STOCK,
        ZERO_STOCK,
        DAILY_MOVEMENT,
        TOTAL_STOCK
    }

    private record EvidenceQuery(EvidenceQueryType type, String sql) {
    }

}
