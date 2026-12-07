package com.acme.shop.web;

import java.util.List;

import javax.annotation.Resource;
import javax.servlet.http.HttpServletRequest;

import org.springframework.stereotype.Controller;
import org.springframework.ui.ModelMap;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;

import com.acme.shop.service.CodeService;
import com.acme.shop.vo.CodeVO;

@Controller
@RequestMapping(value = "/code")
public class CodeController {

    @Resource(name = "codeService")
    private CodeService codeService;

    @RequestMapping(value = {"/list.do", "/list.json"}, method = RequestMethod.GET)
    public String codeList(HttpServletRequest request, ModelMap model) {
        List list = codeService.getCodeList(request.getParameter("groupCd"));
        model.addAttribute("list", list);
        return "code/list";
    }

    @RequestMapping(value = "/detail.do")
    public String codeDetail(HttpServletRequest request, ModelMap model) {
        CodeVO vo = codeService.getCode(request.getParameter("groupCd"), request.getParameter("codeCd"));
        model.addAttribute("code", vo);
        return "code/detail";
    }
}
