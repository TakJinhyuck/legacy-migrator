package com.legacy.common.util;

public class StringUtil {
    /** 공백만 있어도 비어 있음 */
    public static boolean isEmpty(String s) {
        return s == null || s.trim().length() == 0;
    }
}
