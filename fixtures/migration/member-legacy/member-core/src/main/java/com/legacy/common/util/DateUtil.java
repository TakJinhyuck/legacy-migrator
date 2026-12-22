package com.legacy.common.util;

import java.text.SimpleDateFormat;
import java.util.Date;

public class DateUtil {
    public static Date parse(String ymd) throws Exception {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd");
        return f.parse(ymd);
    }
}
