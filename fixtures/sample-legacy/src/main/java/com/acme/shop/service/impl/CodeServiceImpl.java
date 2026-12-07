package com.acme.shop.service.impl;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import javax.annotation.Resource;

import org.springframework.stereotype.Service;

import com.acme.shop.dao.CodeDAO;
import com.acme.shop.service.CodeService;
import com.acme.shop.vo.CodeVO;

@Service("codeService")
public class CodeServiceImpl implements CodeService {

    @Resource(name = "codeDAO")
    private CodeDAO codeDAO;

    public List getCodeList(String groupCd) {
        return codeDAO.selectCodeList(groupCd);
    }

    public CodeVO getCode(String groupCd, String codeCd) {
        Map param = new HashMap();
        param.put("groupCd", groupCd);
        param.put("codeCd", codeCd);
        return codeDAO.selectCode(param);
    }
}
