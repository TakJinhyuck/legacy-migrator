package com.legacy.common.util;

import java.math.BigDecimal;

public class MoneyUtil {
    public static BigDecimal won(BigDecimal amount) {
        return amount.setScale(0, BigDecimal.ROUND_HALF_UP);
    }
    public static BigDecimal wonBank(BigDecimal amount) {
        return amount.setScale(0, BigDecimal.ROUND_HALF_EVEN);
    }
}
