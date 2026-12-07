package com.acme.shop.dao;

import java.util.List;
import java.util.Map;

import org.mybatis.spring.support.SqlSessionDaoSupport;
import org.springframework.stereotype.Repository;

import com.acme.shop.vo.CodeVO;

/** 네임스페이스 상수 + 문자열 연결 패턴, SqlSessionDaoSupport 상속 */
@Repository("codeDAO")
public class CodeDAO extends SqlSessionDaoSupport {

    private static final String NS = "common.code.";

    public List selectCodeList(String groupCd) {
        return getSqlSession().selectList(NS + "selectCodeList", groupCd);
    }

    public CodeVO selectCode(Map param) {
        return (CodeVO) getSqlSession().selectOne(NS + "selectCode", param);
    }
}
