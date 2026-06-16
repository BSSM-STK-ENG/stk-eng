package com.stk.inventory.ai.service;

import com.stk.inventory.ai.dto.SqlQueryResult;
import com.stk.inventory.ai.dto.ToolExecutionTrace;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;

@Service
public class InventoryToolRegistryService {

    private final InventorySchemaService inventorySchemaService;
    private final InventoryQueryService inventoryQueryService;

    public InventoryToolRegistryService(InventorySchemaService inventorySchemaService,
                                        InventoryQueryService inventoryQueryService) {
        this.inventorySchemaService = inventorySchemaService;
        this.inventoryQueryService = inventoryQueryService;
    }

    public ToolExecutionTrace describeSchema() {
        String schema = inventorySchemaService.describeSchema();
        return new ToolExecutionTrace(
                "inventory_schema_describe",
                "success",
                "Queryable inventory schema described",
                Map.of(),
                Map.of("schema", schema)
        );
    }

    public ToolExecutionTrace runSqlQuery(String sql) {
        SqlQueryResult result = inventoryQueryService.runValidatedQuery(sql);
        return new ToolExecutionTrace(
                "inventory_sql_query",
                "success",
                "Executed inventory read-only query",
                Map.of("sql", sql),
                Map.of(
                        "executedSql", result.executedSql(),
                        "columns", result.columns(),
                        "rowCount", result.rowCount(),
                        "rows", result.rows()
                )
        );
    }

    public ToolExecutionTrace formatAnswer(String question, ToolExecutionTrace sqlTrace) {
        Map<String, Object> output = new LinkedHashMap<>();
        output.put("question", question);
        output.put("sqlSummary", sqlTrace.output());
        output.put("answerFacts", buildAnswerFacts(sqlTrace));
        output.put("instruction", "Use the SQL result as the only factual basis. Mention absolute dates only for relative-date questions. Do not add dates, deadlines, recommendations, or next actions that are not in the SQL result.");
        return new ToolExecutionTrace(
                "inventory_answer_formatter",
                "success",
                "Prepared structured evidence for the final answer",
                Map.of("question", question),
                output
        );
    }

    @SuppressWarnings("unchecked")
    private String buildAnswerFacts(ToolExecutionTrace sqlTrace) {
        if (sqlTrace.output() == null) {
            return "조회 결과가 없습니다.";
        }

        Object columnsObject = sqlTrace.output().get("columns");
        List<String> columns = columnsObject instanceof List<?> list
                ? list.stream().map(String::valueOf).toList()
                : List.of();
        Object rowsObject = sqlTrace.output().get("rows");
        List<Map<String, Object>> rows = rowsObject instanceof List<?> list
                ? list.stream()
                .filter(Map.class::isInstance)
                .map(row -> (Map<String, Object>) row)
                .toList()
                : List.of();

        Object rowCount = sqlTrace.output().get("rowCount");
        StringBuilder facts = new StringBuilder("조회 행 수: ").append(rowCount == null ? rows.size() : rowCount).append("건");

        if (rows.isEmpty()) {
            return facts.append("\n조회된 행이 없습니다.").toString();
        }

        Map<String, Object> first = rows.get(0);
        if (hasColumn(columns, "current_month_revenue") || hasColumn(columns, "current_month_purchase") || hasColumn(columns, "current_month_margin")) {
            facts.append("\n이번달 매출: ").append(first.getOrDefault("current_month_revenue", 0)).append("원");
            facts.append("\n이번달 매입: ").append(first.getOrDefault("current_month_purchase", 0)).append("원");
            facts.append("\n이번달 마진: ").append(first.getOrDefault("current_month_margin", 0)).append("원");
            return facts.toString();
        }

        if (hasColumn(columns, "total_low_stock")) {
            facts.append("\n안전재고 이하 총 항목 수: ").append(first.getOrDefault("total_low_stock", rows.size())).append("개");
            appendMaterialRows(facts, rows, true);
            return facts.toString();
        }

        if (hasColumn(columns, "total_zero_stock")) {
            facts.append("\n재고 없음 총 항목 수: ").append(first.getOrDefault("total_zero_stock", rows.size())).append("개");
            appendZeroStockRows(facts, rows);
            return facts.toString();
        }

        if (hasColumn(columns, "inbound_qty") || hasColumn(columns, "outbound_qty")
                || hasColumn(columns, "current_month_inbound_qty") || hasColumn(columns, "current_month_outbound_qty")) {
            appendIfPresent(facts, first, "inbound_qty", "입고 수량");
            appendIfPresent(facts, first, "outbound_qty", "출고 수량");
            appendIfPresent(facts, first, "current_month_inbound_qty", "이번달 입고 수량");
            appendIfPresent(facts, first, "current_month_outbound_qty", "이번달 출고 수량");
            return facts.toString();
        }

        if (hasColumn(columns, "total_stock")) {
            facts.append("\n현재 총 재고 수량: ").append(first.getOrDefault("total_stock", 0)).append("개");
            return facts.toString();
        }

        for (Map<String, Object> row : rows.stream().limit(8).toList()) {
            facts.append("\n- ");
            row.forEach((key, value) -> facts.append(key).append(": ").append(value).append("; "));
        }
        return facts.toString();
    }

    private boolean hasColumn(List<String> columns, String name) {
        return columns.stream().anyMatch(column -> column.equalsIgnoreCase(name));
    }

    private void appendIfPresent(StringBuilder facts, Map<String, Object> row, String key, String label) {
        if (row.containsKey(key)) {
            facts.append("\n").append(label).append(": ").append(row.get(key)).append("개");
        }
    }

    private void appendMaterialRows(StringBuilder facts, List<Map<String, Object>> rows, boolean includeShortage) {
        for (Map<String, Object> row : rows.stream().limit(8).toList()) {
            facts.append("\n- ")
                    .append(row.getOrDefault("material_code", "-"))
                    .append(" ")
                    .append(row.getOrDefault("material_name", "-"))
                    .append(": 현재 ")
                    .append(row.getOrDefault("current_stock_qty", 0))
                    .append("개 / 안전 ")
                    .append(row.getOrDefault("safe_stock_qty", 0))
                    .append("개");
            if (includeShortage && row.containsKey("shortage_qty")) {
                facts.append(" / 부족 ").append(row.get("shortage_qty")).append("개");
            }
            if (row.containsKey("location")) {
                facts.append(" / 위치 ").append(row.get("location"));
            }
        }
    }

    private void appendZeroStockRows(StringBuilder facts, List<Map<String, Object>> rows) {
        for (Map<String, Object> row : rows.stream().limit(8).toList()) {
            facts.append("\n- ")
                    .append(row.getOrDefault("material_code", "-"))
                    .append(" ")
                    .append(row.getOrDefault("material_name", "-"))
                    .append(": 현재 ")
                    .append(row.getOrDefault("current_stock_qty", 0))
                    .append("개");
            if (row.containsKey("location")) {
                facts.append(" / 위치 ").append(row.get("location"));
            }
        }
    }
}
