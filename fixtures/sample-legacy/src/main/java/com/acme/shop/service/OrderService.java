package com.acme.shop.service;

import java.util.List;
import java.util.Map;

import com.acme.shop.vo.OrderVO;

public interface OrderService {

    List getOrderList(Map paramMap);

    OrderVO getOrderDetail(String orderNo);

    void saveOrder(OrderVO orderVO);

    Map settleMonthly(Map param);
}
