package com.acme.shop.service;

import java.util.List;

import com.acme.shop.vo.CodeVO;

public interface CodeService {

    List getCodeList(String groupCd);

    CodeVO getCode(String groupCd, String codeCd);
}
