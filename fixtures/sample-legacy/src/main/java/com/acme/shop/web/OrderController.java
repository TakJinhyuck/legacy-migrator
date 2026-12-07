package com.acme.shop.web;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

import javax.servlet.http.HttpServletRequest;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Controller;
import org.springframework.ui.ModelMap;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestMethod;

import com.acme.shop.service.OrderService;
import com.acme.shop.vo.OrderVO;

/**
 * 주문 컨트롤러 (가상 샘플)
 * 주석 안의 FC_COMMENTED_OUT(1) 은 탐지되면 안 된다.
 */
@Controller
@RequestMapping("/order")
public class OrderController {

    @Autowired
    private OrderService orderService;

    /** 주문 목록 조회 */
    @RequestMapping(value = "/list.do", method = RequestMethod.GET)
    public String orderList(HttpServletRequest request, ModelMap model) {
        Map paramMap = new HashMap();
        paramMap.put("custId", request.getParameter("custId"));
        paramMap.put("startDate", request.getParameter("startDate"));
        paramMap.put("statusList", request.getParameterValues("status"));
        paramMap.put("sortColumn", request.getParameter("sort"));
        paramMap.put("pageNo", request.getParameter("pageNo"));

        List list = orderService.getOrderList(paramMap);
        model.addAttribute("list", list);
        return "order/list";
    }

    /** 주문 상세 조회 */
    @RequestMapping(value = "/detail.do", method = RequestMethod.GET)
    public String orderDetail(HttpServletRequest request, ModelMap model) {
        String orderNo = request.getParameter("orderNo");
        OrderVO order = orderService.getOrderDetail(orderNo);
        model.addAttribute("order", order);
        return "order/detail";
    }

    /** 주문 저장 */
    @RequestMapping(value = "/save.do", method = RequestMethod.POST)
    public String saveOrder(OrderVO orderVO, ModelMap model) {
        orderService.saveOrder(orderVO);
        model.addAttribute("msg", "FC_NOT_A_FUNCTION(1) 저장되었습니다.");
        return "redirect:/order/list.do";
    }

    /** 월 정산 (프로시저 호출) */
    @RequestMapping(value = "/settle.do", method = {RequestMethod.POST})
    public String settle(HttpServletRequest request, ModelMap model) {
        Map param = new HashMap();
        param.put("settleMonth", request.getParameter("settleMonth"));
        Map result = orderService.settleMonthly(param);
        model.addAttribute("resultCode", result.get("resultCode"));
        return "order/settle";
    }
}
