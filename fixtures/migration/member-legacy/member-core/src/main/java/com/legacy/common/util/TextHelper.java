package com.legacy.common.util;

public class TextHelper {
    public static boolean isBlankText(String value) {
        // 같은 규칙 — 표기만 다름
        return value == null || value.trim().isEmpty();
    }
}
