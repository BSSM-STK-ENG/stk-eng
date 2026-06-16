package com.stk.inventory.ai.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.stk.inventory.ai.model.AiPromptMessage;
import com.stk.inventory.ai.model.ProviderCompletion;
import com.stk.inventory.ai.model.ProviderType;
import org.springframework.http.HttpHeaders;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

import java.net.URI;
import java.net.http.HttpRequest;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.springframework.http.HttpStatus.BAD_GATEWAY;

@Service
public class OpenRouterClient extends AbstractJsonHttpProviderClient {
    private static final int MAX_TRANSIENT_ATTEMPTS = 2;
    private static final String FREE_ROUTER_MODEL = "openrouter/free";
    private static final List<String> FREE_MODEL_FALLBACKS = List.of(
            "deepseek/deepseek-chat-v4-flash:free",
            "openai/gpt-oss-20b:free",
            "google/gemma-4-26b-a4b-it:free",
            "liquid/lfm-2.5-1.2b-instruct:free",
            FREE_ROUTER_MODEL
    );

    public OpenRouterClient(ObjectMapper objectMapper) {
        super(objectMapper);
    }

    @Override
    public ProviderType providerType() {
        return ProviderType.OPENROUTER;
    }

    @Override
    public ProviderCompletion complete(String apiKey, String model, List<AiPromptMessage> messages) {
        List<Map<String, Object>> chatMessages = messages.stream()
                .map(message -> {
                    Map<String, Object> chatMessage = new java.util.LinkedHashMap<>();
                    chatMessage.put("role", normalizeRole(message.role()));
                    chatMessage.put("content", message.content());
                    return chatMessage;
                })
                .toList();

        ResponseStatusException lastFailure = null;
        for (String candidateModel : candidateModels(model)) {
            String body = toJson(Map.of(
                    "model", candidateModel,
                    "messages", chatMessages,
                    "temperature", 0.2,
                    "max_completion_tokens", 500,
                    "reasoning", reasoningOptions(candidateModel)
            ));

            for (int attempt = 1; attempt <= MAX_TRANSIENT_ATTEMPTS; attempt++) {
                try {
                    ProviderCompletion completion = postJson(
                            URI.create("https://openrouter.ai/api/v1/chat/completions"),
                            body,
                            HttpRequest.newBuilder()
                                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                                    .header("HTTP-Referer", "http://127.0.0.1")
                                    .header("X-Title", "STK-ENG Inventory")
                    );
                    if (completion.text() == null || completion.text().isBlank()) {
                        throw new ResponseStatusException(BAD_GATEWAY, "OpenRouter returned no content");
                    }
                    return completion;
                } catch (ResponseStatusException ex) {
                    lastFailure = ex;
                    if (!isTransientOpenRouterFailure(ex.getReason())) {
                        throw ex;
                    }
                    if (attempt < MAX_TRANSIENT_ATTEMPTS) {
                        pauseBeforeRetry();
                    }
                }
            }
        }
        if (lastFailure != null) {
            throw lastFailure;
        }
        throw new ResponseStatusException(BAD_GATEWAY, "OpenRouter request failed");
    }

    private List<String> candidateModels(String requestedModel) {
        String normalizedModel = requestedModel == null || requestedModel.isBlank() ? FREE_ROUTER_MODEL : requestedModel.trim();
        Set<String> candidates = new LinkedHashSet<>();
        if (FREE_ROUTER_MODEL.equals(normalizedModel) || normalizedModel.endsWith(":free")) {
            candidates.addAll(FREE_MODEL_FALLBACKS);
        } else {
            candidates.add(normalizedModel);
            candidates.addAll(FREE_MODEL_FALLBACKS);
        }
        return new ArrayList<>(candidates);
    }

    private String normalizeRole(String role) {
        if ("assistant".equals(role) || "system".equals(role)) {
            return role;
        }
        return "user";
    }

    private Map<String, Object> reasoningOptions(String model) {
        if (model != null && model.contains("gpt-oss")) {
            return Map.of(
                    "effort", "low",
                    "exclude", true
            );
        }
        return Map.of(
                "effort", "none",
                "exclude", true
        );
    }

    @Override
    protected String extractText(JsonNode responseBody) {
        JsonNode topLevelError = responseBody.path("error");
        if (topLevelError.isObject()) {
            JsonNode message = topLevelError.path("message");
            if (message.isTextual()) {
                throw new ResponseStatusException(BAD_GATEWAY, message.asText());
            }
            JsonNode code = topLevelError.path("code");
            if (code.isTextual() || code.isNumber()) {
                throw new ResponseStatusException(BAD_GATEWAY, "OpenRouter error: " + code.asText());
            }
        }

        JsonNode choices = responseBody.path("choices");
        if (!choices.isArray() || choices.isEmpty()) {
            return "";
        }

        JsonNode firstChoice = choices.get(0);
        JsonNode choiceError = firstChoice.path("error");
        if (choiceError.isObject()) {
            JsonNode message = choiceError.path("message");
            if (message.isTextual()) {
                throw new ResponseStatusException(BAD_GATEWAY, message.asText());
            }
        }

        JsonNode finishReason = firstChoice.path("finish_reason");
        if (finishReason.isTextual() && "error".equalsIgnoreCase(finishReason.asText())) {
            throw new ResponseStatusException(BAD_GATEWAY, "OpenRouter provider failed while generating a response");
        }

        JsonNode content = firstChoice.path("message").path("content");
        if (content.isTextual()) {
            return content.asText().trim();
        }

        if (!content.isArray()) {
            return "";
        }

        StringBuilder builder = new StringBuilder();
        for (JsonNode part : content) {
            if (part.isTextual()) {
                builder.append(part.asText());
                continue;
            }

            JsonNode text = part.get("text");
            if (text != null && text.isTextual()) {
                builder.append(text.asText());
            }
        }
        return builder.toString().trim();
    }

    private boolean isTransientOpenRouterFailure(String reason) {
        if (reason == null || reason.isBlank()) {
            return false;
        }
        String normalized = reason.toLowerCase();
        return normalized.contains("empty")
                || normalized.contains("no content")
                || normalized.contains("invalid response")
                || normalized.contains("rate-limited")
                || normalized.contains("rate limited")
                || normalized.contains("rate limit")
                || normalized.contains("down")
                || normalized.contains("timeout")
                || normalized.contains("temporar")
                || normalized.contains("overloaded")
                || normalized.contains("provider returned error")
                || normalized.contains("provider failed")
                || normalized.contains("service unavailable")
                || normalized.contains("server error")
                || normalized.contains("bad gateway")
                || normalized.contains("429")
                || normalized.contains("502")
                || normalized.contains("503")
                || normalized.contains("504")
                || normalized.contains("529");
    }

    private void pauseBeforeRetry() {
        try {
            Thread.sleep(300L);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            throw new ResponseStatusException(BAD_GATEWAY, "OpenRouter request interrupted", ex);
        }
    }
}
