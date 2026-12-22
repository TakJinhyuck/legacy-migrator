package com.legacy.member.dao;

import java.sql.Connection;
import javax.sql.DataSource;
import javax.naming.InitialContext;
import javax.crypto.Cipher;

public class LegacyJdbcDao {
    public DataSource lookup() throws Exception {
        return (DataSource) new InitialContext().lookup("java:comp/env/jdbc/memberDS");
    }
    public Object bean(org.springframework.context.ApplicationContext ctx, String name) {
        return ctx.getBean(name);
    }
}
