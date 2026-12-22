package com.legacy.common.util;

import java.text.SimpleDateFormat;
import java.util.Date;

public class DateUtil2 {
    public static Date parseStrict(String ymd) throws Exception {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd");
        f.setLenient(false);
        return f.parse(ymd);
    }
}
